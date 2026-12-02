import { createHash, createHmac } from 'node:crypto';

export interface B2Config {
  keyId: string;
  appKey: string;
  bucket: string;
  region: string;
  endpoint: string;
}

export function b2Config(): B2Config | null {
  const keyId = process.env.B2_KEY_ID?.trim();
  const appKey = process.env.B2_APP_KEY?.trim();
  const bucket = process.env.B2_BUCKET?.trim();
  const region = process.env.B2_REGION?.trim();
  if (!keyId || !appKey || !bucket || !region) return null;
  const endpoint = (process.env.B2_ENDPOINT?.trim() || `https://s3.${region}.backblazeb2.com`).replace(/\/+$/, '');
  return { keyId, appKey, bucket, region, endpoint };
}

export function b2Configured() {
  return !!b2Config();
}

function hmac(key: Buffer | string, data: string) {
  return createHmac('sha256', key).update(data).digest();
}

function sha256(data: string) {
  return createHash('sha256').update(data).digest('hex');
}

function uriEncode(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(path: string) {
  return path
    .split('/')
    .map((part) => uriEncode(part))
    .join('/');
}

export interface PresignOptions {
  method?: 'GET' | 'PUT' | 'DELETE';
  key: string;
  expires?: number;
  now?: Date;
  config?: B2Config;
}

export function presign({ method = 'GET', key, expires = 900, now = new Date(), config }: PresignOptions): { url: string; expires: number } {
  const b2 = config ?? b2Config();
  if (!b2) throw new Error('Object storage is not configured on the server.');
  const host = new URL(b2.endpoint).host;
  const path = `/${b2.bucket}/${encodePath(key.replace(/^\/+/, ''))}`;
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = stamp.slice(0, 8);
  const scope = `${date}/${b2.region}/s3/aws4_request`;
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${b2.keyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  };
  const canonicalQuery = Object.keys(params)
    .sort()
    .map((name) => `${uriEncode(name)}=${uriEncode(params[name])}`)
    .join('&');
  const canonicalRequest = [method, path, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${b2.appKey}`, date);
  const kRegion = hmac(kDate, b2.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return { url: `${b2.endpoint}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`, expires };
}

export function designKey(designId: string, revision: number, token: string) {
  return `designs/${designId}/${revision}-${token}.enc`;
}

export function thumbKey(designId: string, revision: number, token: string) {
  return `thumbs/${designId}/${revision}-${token}.enc`;
}

export function keyFromInput(value: unknown, prefix: 'designs' | 'thumbs', designId?: string): string | null {
  if (typeof value !== 'string') return null;
  if (!value.startsWith(`${prefix}/`)) return null;
  if (value.includes('..') || value.startsWith('/')) return null;
  if (designId && !value.startsWith(`${prefix}/${designId}/`)) return null;
  return value;
}
