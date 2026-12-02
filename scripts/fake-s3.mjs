// A tiny stand-in for Backblaze's S3 API, used by the local backend tests and
// by `npm run storage:local`. It stores objects as files and ignores signatures.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export function startFakeStorage(root = '/tmp/opencode/fake-s3', port = 9876) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = path.join(root, url.pathname.replace(/^\/+/, ''));
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.concat(chunks));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
      return;
    }
    if (req.method === 'GET') {
      if (!fs.existsSync(file)) {
        res.writeHead(404);
        res.end('missing');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(fs.readFileSync(file));
      return;
    }
    if (req.method === 'DELETE') {
      if (fs.existsSync(file)) fs.rmSync(file);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${port}` }));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { url } = await startFakeStorage();
  console.log(`fake object storage on ${url}`);
}
