import pg from 'pg';
import { SCHEMA } from './schema.ts';

let pool: pg.Pool | null = null;
let ready: Promise<void> | null = null;

export function hasDatabase() {
  return !!process.env.DATABASE_URL;
}

function connect() {
  if (!pool) {
    const url = process.env.DATABASE_URL ?? '';
    const local = /@(localhost|127\.0\.0\.1|\[::1\])/.test(url);
    const ssl = /sslmode=disable/.test(url) ? undefined : /sslmode=require/.test(url) || !local ? { rejectUnauthorized: false } : undefined;
    pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000, keepAlive: true, ssl });
  }
  return pool;
}

export async function db(): Promise<pg.Pool> {
  if (!process.env.DATABASE_URL) throw new Error('The backend has no database yet.');
  const p = connect();
  if (!ready) {
    ready = p
      .query(SCHEMA)
      .then(() => undefined)
      .catch((cause) => {
        ready = null;
        throw cause;
      });
  }
  await ready;
  return p;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<T[]> {
  const p = await db();
  const result = await p.query<T>(text, values as never[]);
  return result.rows;
}

// A row lock plus an update, so two devices cannot claim the same revision.
// A pooled connection can be dropped between requests, so a broken connection
// is retried once on a fresh one.
export async function withLock<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const p = await db();
    const client = await p.connect();
    try {
      await client.query('begin');
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (cause) {
      lastError = cause;
      await client.query('rollback').catch(() => {});
      const message = (cause as Error)?.message ?? '';
      const broken = /terminated|ECONNRESET|timeout|Connection ended|closed/i.test(message);
      if (!broken || attempt === 2) throw cause;
    } finally {
      client.release();
    }
  }
  throw lastError;
}

export async function closeDb() {
  if (pool) {
    const current = pool;
    pool = null;
    ready = null;
    await current.end().catch(() => {});
  }
}
