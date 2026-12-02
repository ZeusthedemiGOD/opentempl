import { archiveExchange } from './chatArchive.ts';
import { requireOwner } from './router.ts';

const NVIDIA_CHAT_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const NVIDIA_MODELS_ENDPOINT = 'https://integrate.api.nvidia.com/v1/models';
const MAX_CONTENT = 120000;
const MAX_IMAGE_CHARS = 8000000;
const MAX_IMAGES = 8;

export interface NvidiaInput {
  authorization?: string;
  key?: string;
  designId?: string;
  model?: unknown;
  messages?: unknown;
}

export interface NvidiaResult {
  status: number;
  body: unknown;
}

export interface NvidiaModelEntry {
  id: string;
  modalities: string[];
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const RETRIES = 3;

async function fetchWithRetry(doFetch: Fetch, url: string, init: { method: string; headers: Record<string, string>; body?: string }) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      return await doFetch(url, init);
    } catch (cause) {
      lastError = cause;
      if (attempt < RETRIES) await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  throw lastError;
}

function apiKey(authorization?: string) {
  const raw = authorization?.trim() ?? '';
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : '';
}

function serverKey(input: { key?: string; authorization?: string }) {
  return apiKey(input.authorization) || input.key?.trim() || '';
}

function validContent(value: unknown): string | ContentPart[] | null {
  if (typeof value === 'string') {
    if (!value.length || value.length > MAX_CONTENT) return null;
    return value;
  }
  if (!Array.isArray(value) || !value.length || value.length > 24) return null;
  const parts: ContentPart[] = [];
  let images = 0;
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const part = item as { type?: unknown; text?: unknown; image_url?: unknown };
    if (part.type === 'text') {
      if (typeof part.text !== 'string' || !part.text.length || part.text.length > MAX_CONTENT) return null;
      parts.push({ type: 'text', text: part.text });
      continue;
    }
    if (part.type === 'image_url') {
      const holder = part.image_url as { url?: unknown } | undefined;
      const url = typeof holder?.url === 'string' ? holder.url : '';
      if (!url.startsWith('data:image/') || url.length > MAX_IMAGE_CHARS) return null;
      images += 1;
      if (images > MAX_IMAGES) return null;
      parts.push({ type: 'image_url', image_url: { url } });
      continue;
    }
    return null;
  }
  return parts;
}

function validMessages(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 24) return null;
  const messages: { role: string; content: string | ContentPart[] }[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const message = item as { role?: unknown; content?: unknown };
    if (!['system', 'user', 'assistant'].includes(String(message.role))) return null;
    const content = validContent(message.content);
    if (!content) return null;
    messages.push({ role: String(message.role), content });
  }
  return messages;
}

export async function handleNvidia(input: NvidiaInput, doFetch: Fetch = fetch as unknown as Fetch): Promise<NvidiaResult> {
  const key = serverKey(input);
  if (!key || key.length > 500) return { status: 401, body: { error: { message: 'NVIDIA is not configured. Set NVIDIA_API_KEY on the server.' } } };
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!model || model.length > 200) return { status: 400, body: { error: { message: 'Choose an NVIDIA model.' } } };
  const messages = validMessages(input.messages);
  if (!messages) return { status: 400, body: { error: { message: 'The design request is not valid.' } } };

  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: 1,
    top_p: 0.95,
    max_tokens: 8192,
    stream: false,
  };
  if (model.includes('nemotron')) payload.chat_template_kwargs = { enable_thinking: false };

  let response: Awaited<ReturnType<Fetch>>;
  try {
    response = await fetchWithRetry(doFetch, NVIDIA_CHAT_ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    return { status: 502, body: { error: { message: 'NVIDIA could not be reached. The connection dropped, so try again.' } } };
  }
  const text = await response.text();
  let body: unknown = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: { message: text || `NVIDIA answered ${response.status}.` } };
  }
  if (response.ok) archiveExchange(input.designId, model, messages, body);
  return { status: response.status, body };
}

function collectModalities(item: Record<string, unknown>) {
  const found: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string') found.push(value.toLowerCase());
    else if (Array.isArray(value)) for (const item of value) if (typeof item === 'string') found.push(item.toLowerCase());
  };
  push(item.input_modalities);
  push(item.modalities);
  const architecture = item.architecture as Record<string, unknown> | undefined;
  if (architecture) push(architecture.input_modalities);
  const capabilities = item.capabilities as Record<string, unknown> | undefined;
  if (capabilities) {
    if (capabilities.vision === true || capabilities.image_input === true || capabilities.multimodal === true) found.push('image');
    if (capabilities.text_input === false) found.push('text-disabled');
  }
  return [...new Set(found)];
}

export async function handleNvidiaModels(input: { authorization?: string; key?: string }, doFetch: Fetch = fetch as unknown as Fetch): Promise<NvidiaResult> {
  const key = serverKey(input);
  let response: Awaited<ReturnType<Fetch>>;
  try {
    response = await fetchWithRetry(doFetch, NVIDIA_MODELS_ENDPOINT, {
      method: 'GET',
      headers: { accept: 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    });
  } catch {
    return { status: 502, body: { error: { message: 'NVIDIA could not be reached. The connection dropped, so try again.' } } };
  }
  const text = await response.text();
  let body: unknown = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: { message: text || `NVIDIA answered ${response.status}.` } };
  }
  if (!response.ok) return { status: response.status, body };
  const list = (body as { data?: unknown }).data;
  const models: NvidiaModelEntry[] = [];
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id || id.length > 200) continue;
      models.push({ id, modalities: collectModalities(record) });
    }
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return { status: 200, body: { data: models } };
}

export function handleNvidiaStatus(input: { key?: string; authorization?: string }): NvidiaResult {
  const key = serverKey(input);
  return {
    status: 200,
    body: {
      configured: !!key,
      server: !!input.key?.trim(),
      defaultModel: process.env.NVIDIA_DEFAULT_MODEL ?? 'nvidia/nemotron-3.5-lightning-30b-a3b',
    },
  };
}

export interface VercelReq {
  method?: string;
  url?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
}

export interface VercelRes {
  status(code: number): VercelRes;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

export default async function handler(req: VercelReq, res: VercelRes) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  if (req.method === 'OPTIONS') {
    res.status(204).json({});
    return;
  }
  const cookie = Array.isArray(req.headers.cookie) ? req.headers.cookie.join('; ') : req.headers.cookie;
  const gate = requireOwner(cookie);
  if (!gate.ok) {
    res.status(gate.status).json(gate.body);
    return;
  }
  if ((req.url ?? '').endsWith('/status')) {
    const authorization = req.headers.authorization;
    const out = handleNvidiaStatus({ key: process.env.NVIDIA_API_KEY, authorization: Array.isArray(authorization) ? authorization[0] : authorization });
    res.status(out.status).json(out.body);
    return;
  }
  if ((req.url ?? '').endsWith('/models')) {
    if (req.method !== 'GET') {
      res.status(405).json({ error: { message: 'Use GET.' } });
      return;
    }
    const authorization = req.headers.authorization;
    const out = await handleNvidiaModels({ key: process.env.NVIDIA_API_KEY, authorization: Array.isArray(authorization) ? authorization[0] : authorization });
    res.status(out.status).json(out.body);
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: { message: 'Use POST.' } });
    return;
  }
  let body: Record<string, unknown>;
  try {
    body = typeof req.body === 'string' ? (JSON.parse(req.body) as Record<string, unknown>) : ((req.body ?? {}) as Record<string, unknown>);
  } catch {
    res.status(400).json({ error: { message: 'The design request is not valid.' } });
    return;
  }
  const authorization = req.headers.authorization;
  const out = await handleNvidia({
    key: process.env.NVIDIA_API_KEY,
    authorization: Array.isArray(authorization) ? authorization[0] : authorization,
    designId: typeof body.designId === 'string' ? body.designId : undefined,
    model: body.model,
    messages: body.messages,
  });
  res.status(out.status).json(out.body);
}
