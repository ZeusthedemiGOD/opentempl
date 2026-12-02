import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { handleUnsplash } from '../../api/unsplash.ts';
import { handleChats } from '../../api/chats.ts';
import { handleNvidia, handleNvidiaModels, handleNvidiaStatus } from '../../api/nvidia.ts';
import { routeApi } from '../../api/router.ts';

// Serves /api/unsplash in dev with the same handler Vercel runs. The key comes from the
// environment or a file outside the repo, read per request so it can be added without a restart.
function unsplashDev(): Plugin {
  const keyFile = join(homedir(), '.config/opentempl/unsplash.key');
  const readKey = () => {
    if (process.env.UNSPLASH_ACCESS_KEY) return process.env.UNSPLASH_ACCESS_KEY;
    try {
      return readFileSync(keyFile, 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  };
  return {
    name: 'opentempl-unsplash-dev',
    configureServer(server) {
      server.middlewares.use('/api/unsplash', async (req, res) => {
        const query = Object.fromEntries(new URL(req.url ?? '', 'http://localhost').searchParams);
        const out = await handleUnsplash(query, readKey());
        res.statusCode = out.status;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(out.body));
      });
    },
  };
}

function envValue(file: string, name: string) {
  try {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!match || match[1] !== name) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      return value || undefined;
    }
  } catch {
    /* no env file */
  }
  return undefined;
}

function nvidiaDev(): Plugin {
  const keyFile = join(homedir(), '.config/opentempl/nvidia.key');
  const envFiles = [join(process.cwd(), '.env'), join(process.cwd(), '../../.env')];
  const readKey = () => {
    if (process.env.NVIDIA_API_KEY) return process.env.NVIDIA_API_KEY;
    for (const file of envFiles) {
      const value = envValue(file, 'NVIDIA_API_KEY');
      if (value) return value;
    }
    try {
      return readFileSync(keyFile, 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  };
  return {
    name: 'opentempl-nvidia-dev',
    configureServer(server) {
      server.middlewares.use('/api/nvidia', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }
        if (req.url?.startsWith('/status')) {
          const authorization = req.headers.authorization;
          const out = handleNvidiaStatus({ key: readKey(), authorization });
          res.statusCode = out.status;
          res.end(JSON.stringify(out.body));
          return;
        }
        if (req.url?.startsWith('/models')) {
          if (req.method !== 'GET') {
            res.statusCode = 405;
            res.end(JSON.stringify({ error: { message: 'Use GET.' } }));
            return;
          }
          const authorization = req.headers.authorization;
          const out = await handleNvidiaModels({ key: readKey(), authorization });
          res.statusCode = out.status;
          res.end(JSON.stringify(out.body));
          return;
        }
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: { message: 'Use POST.' } }));
          return;
        }
        let raw = '';
        for await (const chunk of req) raw += chunk;
        if (raw.length > 6000000) {
          res.statusCode = 413;
          res.end(JSON.stringify({ error: { message: 'The design request is too large.' } }));
          return;
        }
        let body: { model?: unknown; messages?: unknown; designId?: unknown };
        try {
          body = JSON.parse(raw) as { model?: unknown; messages?: unknown; designId?: unknown };
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'The design request is not valid.' } }));
          return;
        }
        const authorization = req.headers.authorization;
        const out = await handleNvidia({
          key: readKey(),
          authorization,
          designId: typeof body.designId === 'string' ? body.designId : undefined,
          model: body.model,
          messages: body.messages,
        });
        res.statusCode = out.status;
        res.end(JSON.stringify(out.body));
      });
      server.middlewares.use('/api', async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const pathname = url.pathname.replace(/^\/api/, '') || '/';
        if (!pathname.startsWith('/session') && !pathname.startsWith('/auth') && !pathname.startsWith('/cloud')) {
          next();
          return;
        }
        let raw = '';
        if (req.method === 'POST' || req.method === 'PUT') {
          for await (const chunk of req) raw += chunk;
        }
        let body: Record<string, unknown> = {};
        try {
          body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          body = {};
        }
        let out;
        try {
          out = await routeApi({
            method: req.method ?? 'GET',
            pathname,
            query: Object.fromEntries(url.searchParams),
            body,
            cookie: req.headers.cookie,
            ip: req.socket.remoteAddress,
          });
        } catch (cause) {
          console.error('[api]', pathname, cause);
          out = { status: 500, body: { error: { message: (cause as Error).message || String(cause) || 'The backend failed.' } } };
        }
        res.statusCode = out.status;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        if (out.cookies?.length) res.setHeader('Set-Cookie', out.cookies);
        if (out.location) {
          res.setHeader('Location', out.location);
          res.end(JSON.stringify(out.body ?? {}));
          return;
        }
        res.end(JSON.stringify(out.body ?? {}));
      });
      server.middlewares.use('/api/chats', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: { message: 'Use GET.' } }));
          return;
        }
        const designId = decodeURIComponent((req.url ?? '').split('?')[0].replace(/^\//, ''));
        const out = handleChats(designId || undefined);
        res.statusCode = out.status;
        res.end(JSON.stringify(out.body));
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // The server side settings live in .env, the same file the deployed app reads.
  const env = loadEnv(mode, process.cwd(), '');
  const rootEnv = loadEnv(mode, join(process.cwd(), '../..'), '');
  for (const [name, value] of Object.entries({ ...rootEnv, ...env })) {
    if (value && process.env[name] === undefined) process.env[name] = value;
  }
  return {
  plugins: [react(), unsplashDev(), nvidiaDev()],
  base: './',
  server: { host: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000, outDir: '../../dist/app', emptyOutDir: true },
  define: { global: 'globalThis' },
  // pptxgenjs reaches into jszip in a way the dev pre-bundler misses unless told.
  optimizeDeps: { include: ['pptxgenjs', 'jszip', 'pdfjs-dist', 'gifenc', 'peerjs', 'polygon-clipping'] },
  };
});
