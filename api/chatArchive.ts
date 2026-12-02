import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface ArchivedTurn {
  at: number;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
  images?: string[];
}

export function dataDir() {
  return process.env.OPENTEMPL_DATA_DIR ?? join(homedir(), '.local', 'share', 'opentempl');
}

export function archiveDir() {
  return join(dataDir(), 'chats');
}

export function safeDesignId(id: string) {
  return id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

export function archivePath(designId: string) {
  return join(archiveDir(), `${safeDesignId(designId)}.jsonl`);
}

export function archiveTurn(designId: string | undefined, turn: ArchivedTurn) {
  if (!designId) return;
  if (process.env.OPENTEMPL_CHAT_ARCHIVE === '0') return;
  const id = safeDesignId(designId);
  if (!id) return;
  try {
    mkdirSync(archiveDir(), { recursive: true });
    appendFileSync(archivePath(id), `${JSON.stringify(turn)}\n`);
  } catch {
    /* the archive is a best effort copy */
  }
}

export function readArchive(designId: string): ArchivedTurn[] {
  try {
    const text = readFileSync(archivePath(designId), 'utf8');
    const turns: ArchivedTurn[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        turns.push(JSON.parse(line) as ArchivedTurn);
      } catch {
        /* skip a damaged line */
      }
    }
    return turns;
  } catch {
    return [];
  }
}

function partText(content: unknown) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const part = item as { type?: unknown; text?: unknown; image_url?: unknown };
    if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
  }
  return parts.join('\n');
}

function partImages(content: unknown) {
  if (!Array.isArray(content)) return [] as string[];
  const names: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const part = item as { type?: unknown; image_url?: unknown };
    if (part.type !== 'image_url') continue;
    const holder = part.image_url as { url?: unknown } | undefined;
    if (typeof holder?.url === 'string' && holder.url.startsWith('data:image/')) names.push('image');
  }
  return names;
}

export function archiveExchange(designId: string | undefined, model: string, messages: unknown, body: unknown) {
  if (!designId) return;
  const list = Array.isArray(messages) ? messages : [];
  const lastUser = [...list].reverse().find((item) => (item as { role?: unknown })?.role === 'user') as { content?: unknown } | undefined;
  const userText = partText(lastUser?.content);
  const userImages = partImages(lastUser?.content);
  if (userText) archiveTurn(designId, { at: Date.now(), role: 'user', text: userText, model, images: userImages.length ? userImages : undefined });
  const reply = (body as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  if (typeof reply === 'string' && reply.trim()) archiveTurn(designId, { at: Date.now(), role: 'assistant', text: reply, model });
}
