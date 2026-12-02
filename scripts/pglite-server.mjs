// Runs Postgres in the browser's WebAssembly build and serves it over the
// postgres wire protocol, so the backend can run locally without a database
// server. Point DATABASE_URL at it: postgres://postgres:postgres@127.0.0.1:5433/postgres
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const db = await PGlite.create({ dataDir: process.env.PGLITE_DIR ?? '/tmp/opencode/pglite' });
const server = new PGLiteSocketServer({ db, port: Number(process.env.PGLITE_PORT ?? 5433), host: '127.0.0.1' });
await server.start();
console.log('local postgres on 127.0.0.1:5433');
