import { describe, expect, it } from 'vitest';
import { b2Config, keyFromInput, presign } from '../../api/b2.ts';
import { handlePasswordLogin, isOwner, sessionCookie, sessionFromCookies, signSession, verifySession } from '../../api/auth.ts';
import { routeApi } from '../../api/router.ts';

const config = { keyId: 'key-id', appKey: 'app-key', bucket: 'opentempl', region: 'us-west-004', endpoint: 'https://s3.us-west-004.backblazeb2.com' };

describe('backblaze presigning', () => {
  it('builds a signed url with the expected parts', () => {
    const out = presign({ method: 'PUT', key: 'designs/abc/123.enc', config, now: new Date('2026-01-02T03:04:05Z') });
    expect(out.url.startsWith('https://s3.us-west-004.backblazeb2.com/opentempl/designs/abc/123.enc?')).toBe(true);
    expect(out.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(out.url).toContain('X-Amz-Credential=key-id%2F20260102%2Fus-west-004%2Fs3%2Faws4_request');
    expect(out.url).toContain('X-Amz-SignedHeaders=host');
    expect(out.url).toMatch(/X-Amz-Signature=[0-9a-f]{64}$/);
  });

  it('signs the same key the same way and different keys differently', () => {
    const now = new Date('2026-01-02T03:04:05Z');
    const a = presign({ key: 'designs/a/1.enc', config, now }).url;
    const b = presign({ key: 'designs/a/1.enc', config, now }).url;
    const c = presign({ key: 'designs/b/1.enc', config, now }).url;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('encodes keys with spaces and keeps the path safe', () => {
    const out = presign({ key: 'designs/a b/1.enc', config, now: new Date('2026-01-02T03:04:05Z') });
    expect(out.url).toContain('/opentempl/designs/a%20b/1.enc');
    expect(out.url).not.toContain('..');
  });

  it('reads the bucket details from the environment', () => {
    const saved = { keyId: process.env.B2_KEY_ID, appKey: process.env.B2_APP_KEY, bucket: process.env.B2_BUCKET, region: process.env.B2_REGION, endpoint: process.env.B2_ENDPOINT };
    delete process.env.B2_KEY_ID;
    delete process.env.B2_APP_KEY;
    delete process.env.B2_BUCKET;
    delete process.env.B2_REGION;
    delete process.env.B2_ENDPOINT;
    expect(b2Config()).toBeNull();
    process.env.B2_KEY_ID = 'id';
    process.env.B2_APP_KEY = 'secret';
    process.env.B2_BUCKET = 'opentempl';
    process.env.B2_REGION = 'eu-central-003';
    const read = b2Config();
    expect(read?.endpoint).toBe('https://s3.eu-central-003.backblazeb2.com');
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('only accepts keys that belong to the bucket folders', () => {
    expect(keyFromInput('designs/abc/1.enc', 'designs')).toBe('designs/abc/1.enc');
    expect(keyFromInput('thumbs/abc.enc', 'designs')).toBeNull();
    expect(keyFromInput('designs/../secret', 'designs')).toBeNull();
    expect(keyFromInput('/designs/abc', 'designs')).toBeNull();
  });
});

describe('owner sessions', () => {
  it('signs a session and reads it back from the cookie', () => {
    process.env.AUTH_SECRET = 'secret-for-tests';
    process.env.CLOUD_EMAIL = 'owner@example.com';
    process.env.CLOUD_PASSWORD = 'correct horse battery staple';
    const token = signSession({ id: 'owner', email: 'owner@example.com' });
    const cookie = sessionCookie(token, false);
    const account = sessionFromCookies(cookie);
    expect(account?.email).toBe('owner@example.com');
    expect(isOwner({ id: 'owner', email: 'owner@example.com' })).toBe(true);
    expect(isOwner({ id: 'owner', email: 'someoneelse@example.com' })).toBe(false);
  });

  it('refuses a tampered or expired session', () => {
    process.env.AUTH_SECRET = 'secret-for-tests';
    const token = signSession({ id: 'owner', email: 'owner@example.com' });
    expect(verifySession(`${token}x`)).toBeNull();
    const expired = signSession({ id: 'owner', email: 'owner@example.com' }, Date.now() - 200 * 24 * 60 * 60 * 1000);
    expect(verifySession(expired)).toBeNull();
  });

  it('takes the owner email and password and nothing else', () => {
    process.env.AUTH_SECRET = 'secret-for-tests';
    process.env.CLOUD_EMAIL = 'owner@example.com';
    process.env.CLOUD_PASSWORD = 'correct horse battery staple';
    const good = handlePasswordLogin('owner@example.com', 'correct horse battery staple');
    expect(good.status).toBe(200);
    expect(good.account?.email).toBe('owner@example.com');
    expect(good.cookies[0]).toContain('ot_session=');
    expect(handlePasswordLogin('owner@example.com', 'wrong').status).toBe(401);
    expect(handlePasswordLogin('someone@example.com', 'correct horse battery staple').status).toBe(401);
    expect(handlePasswordLogin('', '').status).toBe(400);
  });
});

describe('cloud routes', () => {
  it('reports what the backend has switched on', async () => {
    const out = await routeApi({ method: 'GET', pathname: '/api/session', query: {}, body: {} });
    expect(out.status).toBe(200);
    const body = out.body as { configured: boolean; signedIn: boolean; storage: boolean };
    expect(body.signedIn).toBe(false);
    expect(typeof body.configured).toBe('boolean');
  });

  it('asks for a sign-in before touching the cloud', async () => {
    const out = await routeApi({ method: 'GET', pathname: '/api/cloud/designs', query: {}, body: {} });
    expect(out.status).toBe(401);
  });

  it('signs in with the email and password and hands back a session cookie', async () => {
    process.env.AUTH_SECRET = 'secret-for-tests';
    process.env.CLOUD_EMAIL = 'owner@example.com';
    process.env.CLOUD_PASSWORD = 'correct horse battery staple';
    process.env.APP_URL = 'http://localhost:5181';
    const out = await routeApi({ method: 'POST', pathname: '/api/auth/login', query: {}, body: { email: 'owner@example.com', password: 'correct horse battery staple' } });
    expect(out.status).toBe(200);
    expect(out.cookies?.[0]).toContain('ot_session=');
    const refused = await routeApi({ method: 'POST', pathname: '/api/auth/login', query: {}, body: { email: 'owner@example.com', password: 'nope' } });
    expect(refused.status).toBe(401);
    const wrongMethod = await routeApi({ method: 'GET', pathname: '/api/auth/login', query: {}, body: {} });
    expect(wrongMethod.status).toBe(405);
  });
});
