import { randomBytes } from 'node:crypto';
import type { Account } from './auth.ts';
import { b2Configured, designKey, keyFromInput, presign, thumbKey } from './b2.ts';
import { query, withLock } from './db.ts';

export interface CloudResult {
  status: number;
  body: unknown;
}

const ID = /^[A-Za-z0-9_-]{4,64}$/;
const ROLE = new Set(['user', 'assistant', 'system']);

function fail(status: number, message: string): CloudResult {
  return { status, body: { error: { message } } };
}

function text(value: unknown, fallback: string, max = 200): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
}

function integer(value: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
}

function publicRow(row: Record<string, unknown>) {
  return {
    id: row.id,
    title: row.title,
    width: row.width,
    height: row.height,
    formatId: row.format_id,
    pages: row.pages,
    starred: row.starred,
    folder: row.folder,
    revision: Number(row.revision ?? 0),
    version: Number(row.version),
    bytes: Number(row.bytes),
    updatedAt: row.updated_at,
    hasThumb: !!row.thumb_key,
  };
}

export async function handleCloud(method: string, segments: string[], queryString: Record<string, string | undefined>, body: Record<string, unknown>, account: Account | null): Promise<CloudResult> {
  if (!account) return fail(401, 'Sign in first.');

  if (segments[0] === 'salt' && method === 'GET') {
    await query('insert into vault (id, salt) values (true, $1) on conflict (id) do nothing', [randomBytes(16).toString('base64')]);
    const rows = await query<{ salt: string }>('select salt from vault where id = true');
    return { status: 200, body: { salt: rows[0]?.salt ?? '' } };
  }

  if (segments[0] !== 'designs' && segments[0] !== 'chats') return fail(404, 'Unknown cloud route.');

  if (segments[0] === 'chats') {
    if (method === 'GET') {
      const designId = queryString.designId;
      if (!designId || !ID.test(designId)) return fail(400, 'Send a design id.');
      const rows = await query('select id, thread_id, role, content, ops, created_at from chat_turns where design_id = $1 order by id', [designId]);
      return { status: 200, body: { turns: rows } };
    }
    if (method === 'POST') {
      const designId = typeof body.designId === 'string' ? body.designId : '';
      const threadId = typeof body.threadId === 'string' ? body.threadId.slice(0, 64) : '';
      const role = typeof body.role === 'string' ? body.role : '';
      const content = typeof body.content === 'string' ? body.content : '';
      if (!ID.test(designId) || !threadId || !ROLE.has(role) || !content || content.length > 200000) return fail(400, 'Send the design, thread, role and encrypted content.');
      const rows = await query<{ id: string }>('insert into chat_turns (design_id, thread_id, role, content, ops) values ($1, $2, $3, $4, $5) returning id', [designId, threadId, role, content, body.ops ?? null]);
      return { status: 200, body: { id: rows[0]?.id } };
    }
    return fail(405, 'Use GET or POST.');
  }

  if (segments.length === 1) {
    if (method !== 'GET') return fail(405, 'Use GET.');
    const rows = await query('select * from designs where deleted = false order by updated_at desc');
    return { status: 200, body: { designs: rows.map(publicRow) } };
  }

  const id = segments[1];
  if (!ID.test(id)) return fail(400, 'That design id is not valid.');
  const action = segments[2];

  if (segments.length === 2) {
    if (method === 'GET') {
      const rows = await query('select * from designs where id = $1 and deleted = false', [id]);
      if (!rows.length) return fail(404, 'That design is not in the cloud.');
      return { status: 200, body: { design: publicRow(rows[0]) } };
    }
    if (method === 'DELETE') {
      const rows = await query<{ blob_key: string | null; thumb_key: string | null }>('select blob_key, thumb_key from designs where id = $1', [id]);
      for (const key of [rows[0]?.blob_key, rows[0]?.thumb_key]) {
        if (!key || !b2Configured()) continue;
        try {
          const { url } = presign({ method: 'DELETE', key });
          await fetch(url, { method: 'DELETE' });
        } catch {
          /* the row is gone either way; stale objects expire silently */
        }
      }
      await query('update designs set deleted = true, blob_key = null, thumb_key = null, updated_at = now() where id = $1', [id]);
      return { status: 200, body: { ok: true } };
    }
    return fail(405, 'Use GET or DELETE.');
  }

  if (action === 'upload' && segments.length === 3 && method === 'POST') {
    if (!b2Configured()) return fail(503, 'Object storage is not configured on the server.');
    const base = integer(body.baseRevision, 0, 0);
    const withThumb = body.thumb === true;
    const revision = base + 1;
    // The key carries a random part so two devices can never aim at the same
    // object, even when they push the same revision.
    const token = randomBytes(6).toString('hex');
    const blob = designKey(id, revision, token);
    const thumb = withThumb ? thumbKey(id, revision, token) : null;
    return {
      status: 200,
      body: {
        baseRevision: base,
        revision,
        blob: { key: blob, url: presign({ method: 'PUT', key: blob }).url },
        thumb: thumb ? { key: thumb, url: presign({ method: 'PUT', key: thumb }).url } : null,
      },
    };
  }

  if (action === 'download' && segments.length === 3 && method === 'GET') {
    if (!b2Configured()) return fail(503, 'Object storage is not configured on the server.');
    const rows = await query<{ blob_key: string | null; thumb_key: string | null; version: string; revision: string }>('select blob_key, thumb_key, version, revision from designs where id = $1 and deleted = false', [id]);
    if (!rows.length) return fail(404, 'That design is not in the cloud.');
    const blob = keyFromInput(rows[0].blob_key, 'designs', id);
    if (!blob) return fail(404, 'That design has no snapshot yet.');
    const thumb = keyFromInput(rows[0].thumb_key, 'thumbs', id);
    return {
      status: 200,
      body: {
        version: Number(rows[0].version),
        revision: Number(rows[0].revision ?? 0),
        blob: { key: blob, url: presign({ method: 'GET', key: blob }).url },
        thumb: thumb ? { key: thumb, url: presign({ method: 'GET', key: thumb }).url } : null,
      },
    };
  }

  if (action === 'commit' && segments.length === 3 && method === 'POST') {
    if (!b2Configured()) return fail(503, 'Object storage is not configured on the server.');
    const base = integer(body.baseRevision, 0, 0);
    const bytes = integer(body.bytes, 0, 0);
    const blob = keyFromInput(body.blobKey, 'designs', id);
    const thumb = keyFromInput(body.thumbKey, 'thumbs', id);
    if (!blob) return fail(400, 'Send the snapshot key.');
    const entry = body.entry && typeof body.entry === 'object' ? (body.entry as Record<string, unknown>) : {};
    const title = text(entry.title, 'Untitled design');
    const width = integer(entry.width, 1080, 1, 100000);
    const height = integer(entry.height, 1080, 1, 100000);
    const formatId = typeof entry.formatId === 'string' ? entry.formatId.slice(0, 40) : null;
    const pages = integer(entry.pages, 0, 0, 10000);
    const starred = entry.starred === true;
    const folder = typeof entry.folder === 'string' ? entry.folder.slice(0, 80) : null;

    const outcome = await withLock(async (client) => {
      const current = await client.query('select revision from designs where id = $1 for update', [id]);
      const row = current.rows[0] as { revision?: string } | undefined;
      const revision = row ? Number(row.revision ?? 0) : 0;
      if (revision !== base) return { conflict: true, revision };
      const next = revision + 1;
      await client.query(
        `insert into designs (id, title, width, height, format_id, pages, starred, folder, revision, version, bytes, blob_key, thumb_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12)
         on conflict (id) do update set title = excluded.title, width = excluded.width, height = excluded.height,
           format_id = excluded.format_id, pages = excluded.pages, starred = excluded.starred, folder = excluded.folder,
           revision = excluded.revision, version = excluded.version, bytes = excluded.bytes,
           blob_key = excluded.blob_key, thumb_key = excluded.thumb_key, deleted = false, updated_at = now()`,
        [id, title, width, height, formatId, pages, starred, folder, next, bytes, blob, thumb],
      );
      await client.query('insert into design_versions (design_id, revision, blob_key, thumb_key) values ($1, $2, $3, $4) on conflict (design_id, revision) do update set blob_key = excluded.blob_key, thumb_key = excluded.thumb_key', [id, next, blob, thumb]);
      const old = await client.query('select revision, blob_key, thumb_key from design_versions where design_id = $1 and revision < $2 order by revision desc offset 3', [id, next]);
      if (old.rows.length) {
        await client.query('delete from design_versions where design_id = $1 and revision < $2', [id, next - 3]);
        for (const stale of old.rows as { blob_key: string; thumb_key: string | null }[]) {
          for (const key of [stale.blob_key, stale.thumb_key]) {
            if (!key) continue;
            try {
              const { url } = presign({ method: 'DELETE', key });
              await fetch(url, { method: 'DELETE' });
            } catch {
              /* the row is gone; the object expires on its own */
            }
          }
        }
      }
      return { conflict: false, revision: next };
    });

    if (outcome.conflict) {
      // The cloud moved on while this device was uploading. Throw the upload away
      // so the client can pull, merge and try again.
      for (const key of [blob, thumb]) {
        if (!key) continue;
        try {
          const { url } = presign({ method: 'DELETE', key });
          await fetch(url, { method: 'DELETE' });
        } catch {
          /* best effort */
        }
      }
      return { status: 409, body: { error: { message: 'The cloud copy moved on.' }, revision: outcome.revision } };
    }
    return { status: 200, body: { ok: true, revision: outcome.revision } };
  }

  return fail(404, 'Unknown design route.');
}
