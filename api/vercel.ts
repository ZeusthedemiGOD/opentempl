import { routeApi, type ApiResponse } from './router.ts';
import type { VercelReq, VercelRes } from './nvidia.ts';

type Res = VercelRes & { setHeader(name: string, value: string | string[]): void };

export async function serve(req: VercelReq, res: Res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const body = typeof req.body === 'string' ? safeJson(req.body) : ((req.body ?? {}) as Record<string, unknown>);
  let out: ApiResponse;
  try {
    out = await routeApi({
      method: req.method ?? 'GET',
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      cookie: header(req.headers.cookie),
      ip: header(req.headers['x-forwarded-for'])?.split(',')[0]?.trim() || req.socket?.remoteAddress,
    });
  } catch (cause) {
    out = { status: 500, body: { error: { message: (cause as Error).message || 'The backend failed.' } } };
  }
  res.setHeader('cache-control', 'no-store');
  if (out.cookies?.length) res.setHeader('set-cookie', out.cookies);
  if (out.location) {
    res.status(out.status);
    res.setHeader('location', out.location);
    res.json(out.body ?? {});
    return;
  }
  res.status(out.status).json(out.body ?? {});
}

function safeJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join('; ') : value;
}
