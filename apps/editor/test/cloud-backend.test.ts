import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { startFakeStorage } from '../../../scripts/fake-s3.mjs';
import { signSession } from '../../api/auth.ts';
import { closeDb } from '../../api/db.ts';
import { routeApi } from '../../api/router.ts';

const db = await PGlite.create({ dataDir: `/tmp/opencode/pglite-test-${process.pid}-${Date.now()}` });
const socket = new PGLiteSocketServer({ db, port: 5434, host: '127.0.0.1' });
await socket.start();
const storage = await startFakeStorage('/tmp/opencode/fake-s3-test', 9877);

process.env.DATABASE_URL = 'postgres://postgres:postgres@127.0.0.1:5434/postgres?sslmode=disable';
process.env.AUTH_SECRET = 'secret-for-tests';
process.env.CLOUD_EMAIL = 'owner@example.com';
process.env.CLOUD_PASSWORD = 'correct horse battery staple';
process.env.B2_KEY_ID = 'key-id';
process.env.B2_APP_KEY = 'app-key';
process.env.B2_BUCKET = 'opentempl';
process.env.B2_REGION = 'us-west-004';
process.env.B2_ENDPOINT = storage.url;

const cookie = `ot_session=${signSession({ id: 'owner', email: 'owner@example.com' })}`;
const headers = { cookie, 'content-type': 'application/json' };

async function call(method: string, path: string, body?: unknown) {
  const [clean, search = ''] = path.split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  return routeApi({
    method,
    pathname: `/api/${clean}`,
    query,
    body: (body ?? {}) as Record<string, unknown>,
    cookie,
  });
}

afterAll(async () => {
  await closeDb();
  await socket.stop?.();
  storage.server.close();
});

describe('cloud backend', () => {
  it('creates the tables and hands out a salt', async () => {
    const out = await call('GET', 'cloud/salt');
    expect(out.status).toBe(200);
    const first = (out.body as { salt: string }).salt;
    expect(first.length).toBeGreaterThan(10);
    const again = await call('GET', 'cloud/salt');
    expect((again.body as { salt: string }).salt).toBe(first);
  });

  it('uploads a design to object storage and keeps the metadata in the database', async () => {
    const id = 'design-abc';
    const plan = await call('POST', `cloud/designs/${id}/upload`, { baseRevision: 0, thumb: true });
    expect(plan.status).toBe(200);
    const body = plan.body as { revision: number; blob: { key: string; url: string }; thumb: { key: string; url: string } };
    expect(body.blob.key).toMatch(new RegExp(`^designs/${id}/1-[0-9a-f]{12}\\.enc$`));
    expect(body.thumb.key).toMatch(new RegExp(`^thumbs/${id}/1-[0-9a-f]{12}\\\.enc$`));
    expect(body.revision).toBe(1);

    const put = await fetch(body.blob.url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"v":1,"ct":"cipher"}' });
    expect(put.status).toBe(200);
    await fetch(body.thumb.url, { method: 'PUT', body: 'thumbnail' });

    const commit = await call('POST', `cloud/designs/${id}/commit`, {
      baseRevision: 0,
      bytes: 1234,
      blobKey: body.blob.key,
      thumbKey: body.thumb.key,
      entry: { title: 'Test poster', width: 1080, height: 1350, pages: 2 },
    });
    expect(commit.status).toBe(200);
    expect((commit.body as { revision: number }).revision).toBe(1);

    const list = await call('GET', 'cloud/designs');
    const designs = (list.body as { designs: { id: string; title: string; revision: number }[] }).designs;
    expect(designs.find((row) => row.id === id)?.title).toBe('Test poster');
    expect(designs.find((row) => row.id === id)?.revision).toBe(1);
  });

  it('refuses a push that is based on an old revision and says what the current one is', async () => {
    const id = 'design-conflict';
    const plan = await call('POST', `cloud/designs/${id}/upload`, { baseRevision: 0 });
    const body = plan.body as { blob: { key: string; url: string } };
    await fetch(body.blob.url, { method: 'PUT', body: '{"v":1,"ct":"first"}' });
    const first = await call('POST', `cloud/designs/${id}/commit`, { baseRevision: 0, bytes: 10, blobKey: body.blob.key, entry: { title: 'First' } });
    expect(first.status).toBe(200);
    expect((first.body as { revision: number }).revision).toBe(1);

    const stale = await call('POST', `cloud/designs/${id}/upload`, { baseRevision: 0 });
    const staleBody = stale.body as { blob: { key: string; url: string } };
    await fetch(staleBody.blob.url, { method: 'PUT', body: '{"v":1,"ct":"stale"}' });
    const refused = await call('POST', `cloud/designs/${id}/commit`, { baseRevision: 0, bytes: 10, blobKey: staleBody.blob.key, entry: { title: 'Stale' } });
    expect(refused.status).toBe(409);
    expect((refused.body as { revision: number }).revision).toBe(1);

    const fresh = await call('POST', `cloud/designs/${id}/upload`, { baseRevision: 1 });
    const freshBody = fresh.body as { blob: { key: string; url: string } };
    await fetch(freshBody.blob.url, { method: 'PUT', body: '{"v":1,"ct":"second"}' });
    const second = await call('POST', `cloud/designs/${id}/commit`, { baseRevision: 1, bytes: 10, blobKey: freshBody.blob.key, entry: { title: 'Second' } });
    expect(second.status).toBe(200);
    expect((second.body as { revision: number }).revision).toBe(2);
  });

  it('keeps the committed snapshot when a stale push is thrown away', async () => {
    const id = 'design-keep';
    const first = await call('POST', `cloud/designs/${id}/upload`, { baseRevision: 0, thumb: true });
    const firstBody = first.body as { blob: { key: string; url: string }; thumb: { key: string; url: string } };
    await fetch(firstBody.blob.url, { method: 'PUT', body: '{"v":1,"ct":"kept"}' });
    await fetch(firstBody.thumb.url, { method: 'PUT', body: 'kept thumb' });
    const committed = await call('POST', `cloud/designs/${id}/commit`, { baseRevision: 0, bytes: 10, blobKey: firstBody.blob.key, thumbKey: firstBody.thumb.key, entry: { title: 'Kept' } });
    expect(committed.status).toBe(200);

    const stale = await call('POST', `cloud/designs/${id}/upload`, { baseRevision: 0, thumb: true });
    const staleBody = stale.body as { blob: { key: string; url: string }; thumb: { key: string; url: string } };
    expect(staleBody.blob.key).not.toBe(firstBody.blob.key);
    await fetch(staleBody.blob.url, { method: 'PUT', body: '{"v":1,"ct":"stale"}' });
    await fetch(staleBody.thumb.url, { method: 'PUT', body: 'stale thumb' });
    const refused = await call('POST', `cloud/designs/${id}/commit`, { baseRevision: 0, bytes: 10, blobKey: staleBody.blob.key, thumbKey: staleBody.thumb.key, entry: { title: 'Stale' } });
    expect(refused.status).toBe(409);

    const download = await call('GET', `cloud/designs/${id}/download`);
    const body = download.body as { blob: { url: string }; thumb: { url: string } };
    expect(await (await fetch(body.blob.url)).text()).toBe('{"v":1,"ct":"kept"}');
    expect(await (await fetch(body.thumb.url)).text()).toBe('kept thumb');
    expect((await fetch(staleBody.blob.url)).status).toBe(404);
    expect((await fetch(staleBody.thumb.url)).status).toBe(404);
  });

  it('hands back a download link that returns the stored bytes', async () => {
    const id = 'design-abc';
    const plan = await call('GET', `cloud/designs/${id}/download`);
    expect(plan.status).toBe(200);
    const body = plan.body as { blob: { url: string } };
    const got = await fetch(body.blob.url);
    expect(await got.text()).toBe('{"v":1,"ct":"cipher"}');
  });

  it('stores and reads chat turns', async () => {
    const post = await call('POST', 'cloud/chats', { designId: 'design-abc', threadId: 'thread-1', role: 'user', content: '{"v":1,"ct":"x"}' });
    expect(post.status).toBe(200);
    const list = await call('GET', 'cloud/chats?designId=design-abc');
    const turns = (list.body as { turns: { role: string; content: string }[] }).turns;
    expect(turns.length).toBeGreaterThan(0);
    expect(turns[0].content).toBe('{"v":1,"ct":"x"}');
  });

  it('removes a design from the list when it is deleted', async () => {
    const out = await call('DELETE', 'cloud/designs/design-abc');
    expect(out.status).toBe(200);
    const list = await call('GET', 'cloud/designs');
    const designs = (list.body as { designs: { id: string }[] }).designs;
    expect(designs.find((row) => row.id === 'design-abc')).toBeUndefined();
  });

  it('refuses everything without a signed in owner', async () => {
    const out = await routeApi({ method: 'GET', pathname: '/api/cloud/designs', query: {}, body: {} });
    expect(out.status).toBe(401);
  });
});
