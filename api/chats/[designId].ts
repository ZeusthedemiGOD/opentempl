import { handleChats } from '../chats.ts';
import type { VercelReq, VercelRes } from '../nvidia.ts';

export default async function handler(req: VercelReq & { params?: Record<string, string | undefined> }, res: VercelRes) {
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
  const out = handleChats(req.params?.designId);
  res.status(out.status).json(out.body);
}
