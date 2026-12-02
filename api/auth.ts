import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Account {
  id: string;
  email: string;
}

const COOKIE = 'ot_session';
const MAX_AGE = 90 * 24 * 60 * 60;
const MAX_FAILURES = 8;
const LOCK_MS = 10 * 60 * 1000;

function secret() {
  return process.env.AUTH_SECRET?.trim() ?? '';
}

function ownerEmail() {
  return (process.env.CLOUD_EMAIL ?? '').trim().toLowerCase();
}

function ownerPassword() {
  return process.env.CLOUD_PASSWORD ?? '';
}

/** Sign-in is on when the server holds the owner address, its password and a signing secret. */
export function authConfigured() {
  return !!secret() && !!ownerEmail() && !!ownerPassword();
}

/** The address the form can offer as a suggestion. It is not a secret. */
export function configuredEmail() {
  return ownerEmail();
}

export function appUrl() {
  return (process.env.APP_URL ?? 'http://localhost:5181').replace(/\/+$/, '');
}

function b64(data: string | Buffer) {
  return Buffer.from(data).toString('base64url');
}

function sign(payload: string) {
  return createHmac('sha256', secret()).update(payload).digest('base64url');
}

export function signSession(account: Account, now = Date.now()): string {
  const payload = b64(JSON.stringify({ id: account.id, email: account.email, exp: Math.floor(now / 1000) + MAX_AGE }));
  return `${payload}.${sign(payload)}`;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

export function verifySession(token: string | null, now = Date.now()): Account | null {
  if (!token || !secret()) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { id?: string; email?: string; exp?: number };
    if (!data.id || !data.email || !data.exp || data.exp * 1000 < now) return null;
    return { id: data.id, email: data.email };
  } catch {
    return null;
  }
}

export function sessionFromCookies(cookie: string | undefined): Account | null {
  return verifySession(readCookie(cookie, COOKIE));
}

export function sessionCookie(token: string, secure = appUrl().startsWith('https://')) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure = appUrl().startsWith('https://')) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function isOwner(account: Account) {
  const owner = ownerEmail();
  if (!owner) return false;
  return owner === account.email.toLowerCase();
}

/** Compares two secrets without leaking how much of them matched. */
function sameSecret(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export interface PasswordLogin {
  status: number;
  cookies: string[];
  account?: Account;
  message?: string;
}

/**
 * One owner, one email, one password. The password lives in the server
 * environment and is never written into the app bundle.
 */
export function handlePasswordLogin(email: string | undefined, password: string | undefined, now = Date.now()): PasswordLogin {
  if (!authConfigured()) return { status: 503, cookies: [], message: 'Sign-in is not configured on the server.' };
  const address = (email ?? '').trim().toLowerCase();
  const secretValue = password ?? '';
  if (!address || !secretValue) return { status: 400, cookies: [], message: 'Enter your email and password.' };
  if (!sameSecret(address, ownerEmail()) || !sameSecret(secretValue, ownerPassword())) {
    return { status: 401, cookies: [], message: 'That email and password do not match.' };
  }
  const account: Account = { id: 'owner', email: address };
  return { status: 200, cookies: [sessionCookie(signSession(account, now))], account };
}

// A shared password can be guessed, so bad attempts are counted per address
// and per caller. The counter lives in the memory of one server process.
const failures = new Map<string, { count: number; until: number }>();

export function tooManyAttempts(key: string) {
  const entry = failures.get(key);
  if (!entry) return false;
  if (entry.until > Date.now()) return true;
  failures.delete(key);
  return false;
}

export function noteFailure(key: string) {
  const now = Date.now();
  const entry = failures.get(key);
  if (!entry || entry.until <= now) failures.set(key, { count: 1, until: now + LOCK_MS });
  else entry.count += 1;
}

export function clearFailures(key: string) {
  failures.delete(key);
}

export function randomToken() {
  return randomBytes(16).toString('base64url');
}
