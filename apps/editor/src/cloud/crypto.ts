const ITERATIONS = 310000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export interface Envelope {
  v: 1;
  alg: 'AES-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ct: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function unbase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export function newSalt(): string {
  return base64(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
}

const keys = new Map<string, Promise<CryptoKey>>();

export function deriveKey(passphrase: string, salt: string): Promise<CryptoKey> {
  const cacheKey = `${salt}\u0000${passphrase}`;
  let pending = keys.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: unbase64(salt) as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
    })();
    keys.set(cacheKey, pending);
  }
  return pending;
}

function bytesOf(data: Uint8Array | string): Uint8Array {
  return typeof data === 'string' ? encoder.encode(data) : data;
}

export async function seal(key: CryptoKey, salt: string, data: Uint8Array | string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytesOf(data) as BufferSource);
  const envelope: Envelope = { v: 1, alg: 'AES-GCM', kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, salt, iv: base64(iv), ct: base64(new Uint8Array(ct)) };
  return JSON.stringify(envelope);
}

export function envelopeSalt(text: string): string | null {
  try {
    const envelope = JSON.parse(text) as Envelope;
    return envelope.v === 1 ? envelope.salt : null;
  } catch {
    return null;
  }
}

export async function open(key: CryptoKey, text: string): Promise<Uint8Array> {
  const envelope = JSON.parse(text) as Envelope;
  if (envelope.v !== 1 || envelope.alg !== 'AES-GCM') throw new Error('This is not an OpenTempl cloud file.');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unbase64(envelope.iv) as BufferSource },
    key,
    unbase64(envelope.ct) as BufferSource,
  );
  return new Uint8Array(plain);
}

export async function sealText(key: CryptoKey, salt: string, text: string): Promise<string> {
  return seal(key, salt, text);
}

export async function openText(key: CryptoKey, text: string): Promise<string> {
  return decoder.decode(await open(key, text));
}
