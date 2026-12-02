import { handleNvidiaModels, type VercelReq, type VercelRes } from '../nvidia.ts';

export default async function handler(req: VercelReq, res: VercelRes) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  if (req.method === 'OPTIONS') {
    res.status(204).json({});
    return;
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: { message: 'Use GET.' } });
    return;
  }
  const authorization = req.headers.authorization;
  const out = await handleNvidiaModels({ authorization: Array.isArray(authorization) ? authorization[0] : authorization });
  res.status(out.status).json(out.body);
}
