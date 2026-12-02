import { readArchive } from './chatArchive.ts';
import type { VercelReq, VercelRes } from './nvidia.ts';

export function handleChats(designId: string | undefined) {
  if (!designId) return { status: 400, body: { error: { message: 'A design id is required.' } } };
  return { status: 200, body: { designId, turns: readArchive(designId) } };
}

export default async function handler(req: VercelReq & { query?: Record<string, string | undefined> }, res: VercelRes) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).json({});
    return;
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: { message: 'Use GET.' } });
    return;
  }
  const out = handleChats(req.query?.designId);
  res.status(out.status).json(out.body);
}
