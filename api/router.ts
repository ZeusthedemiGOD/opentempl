import { authConfigured, clearFailures, clearSessionCookie, configuredEmail, handlePasswordLogin, isOwner, noteFailure, sessionFromCookies, tooManyAttempts } from './auth.ts';
import { b2Configured } from './b2.ts';
import { handleCloud } from './cloud.ts';
import { hasDatabase } from './db.ts';

export interface ApiRequest {
  method: string;
  pathname: string;
  query: Record<string, string | undefined>;
  body: Record<string, unknown>;
  cookie?: string;
  ip?: string;
}

export interface ApiResponse {
  status: number;
  body?: unknown;
  location?: string;
  cookies?: string[];
}

export async function routeApi(req: ApiRequest): Promise<ApiResponse> {
  const method = req.method.toUpperCase();
  const account = sessionFromCookies(req.cookie);
  const path = req.pathname.replace(/^\/api\/?/, '').replace(/^\/+/, '').replace(/\/+$/, '');

  if (path === 'session') {
    return {
      status: 200,
      body: {
        configured: authConfigured() && hasDatabase(),
        storage: b2Configured(),
        signedIn: !!account,
        email: account?.email ?? null,
        owner: account ? isOwner(account) : false,
        loginEmail: configuredEmail() || null,
      },
    };
  }

  if (path === 'auth/login') {
    if (method !== 'POST') return { status: 405, body: { error: { message: 'Use POST.' } } };
    const email = typeof req.body.email === 'string' ? req.body.email : undefined;
    const password = typeof req.body.password === 'string' ? req.body.password : undefined;
    const key = `${req.ip ?? 'unknown'}|${(email ?? '').trim().toLowerCase()}`;
    if (tooManyAttempts(key)) {
      return { status: 429, body: { error: { message: 'Too many attempts. Wait a few minutes and try again.' } } };
    }
    const out = handlePasswordLogin(email, password);
    if (out.status === 200) {
      clearFailures(key);
      return { status: 200, body: { ok: true, email: out.account?.email ?? null }, cookies: out.cookies };
    }
    if (out.status === 401) noteFailure(key);
    return { status: out.status, body: { error: { message: out.message ?? 'That sign-in did not work.' } } };
  }

  if (path === 'auth/logout') {
    if (method !== 'POST') return { status: 405, body: { error: { message: 'Use POST.' } } };
    return { status: 200, body: { ok: true }, cookies: [clearSessionCookie()] };
  }

  if (path === 'cloud' || path.startsWith('cloud/')) {
    const segments = path === 'cloud' ? [] : path.slice('cloud/'.length).split('/');
    if (!account || !isOwner(account)) return { status: 401, body: { error: { message: 'Sign in first.' } } };
    if (!hasDatabase()) return { status: 503, body: { error: { message: 'The backend has no database yet.' } } };
    const out = await handleCloud(method, segments, req.query, req.body, account);
    return { status: out.status, body: out.body };
  }

  return { status: 404, body: { error: { message: 'Unknown route.' } } };
}

export function requireOwner(cookie: string | undefined): { ok: true } | { ok: false; status: number; body: unknown } {
  if (!authConfigured() || !hasDatabase()) return { ok: true };
  const account = sessionFromCookies(cookie);
  if (!account || !isOwner(account)) return { ok: false, status: 401, body: { error: { message: 'Sign in first.' } } };
  return { ok: true };
}
