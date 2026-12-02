import * as Y from 'yjs';
import type { Op } from '../../../../mcp/recipe';
import type { DesignDoc } from '../doc/design';

export interface ChatMessageRecord {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
  at: number;
  images?: string[];
  ops?: Op[];
}

export interface ChatThread {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessageRecord[];
}

const THREADS = 'threads';
const ACTIVE = 'active';

function aiMap(doc: DesignDoc) {
  return doc.ydoc.getMap<unknown>('ai');
}

function threadsMap(doc: DesignDoc) {
  const ai = aiMap(doc);
  let threads = ai.get(THREADS);
  if (!(threads instanceof Y.Map)) {
    threads = new Y.Map<Y.Map<unknown>>();
    ai.set(THREADS, threads);
  }
  return threads as Y.Map<Y.Map<unknown>>;
}

function readThread(id: string, thread: Y.Map<unknown>): ChatThread {
  const messages = thread.get('messages');
  const list = messages instanceof Y.Array ? (messages.toArray() as ChatMessageRecord[]) : [];
  return {
    id: String(thread.get('id') ?? id),
    title: String(thread.get('title') ?? 'Chat'),
    model: String(thread.get('model') ?? ''),
    createdAt: Number(thread.get('createdAt') ?? 0),
    updatedAt: Number(thread.get('updatedAt') ?? 0),
    messages: list,
  };
}

export function listThreads(doc: DesignDoc): ChatThread[] {
  const threads = threadsMap(doc);
  const out: ChatThread[] = [];
  threads.forEach((thread, id) => {
    if (thread instanceof Y.Map) out.push(readThread(id, thread));
  });
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function activeThreadId(doc: DesignDoc): string | null {
  const id = aiMap(doc).get(ACTIVE);
  return typeof id === 'string' && id ? id : null;
}

export function setActiveThread(doc: DesignDoc, id: string) {
  doc.ydoc.transact(() => {
    aiMap(doc).set(ACTIVE, id);
  }, 'ai');
}

export function createThread(doc: DesignDoc, model: string, title = 'New chat'): ChatThread {
  const id = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  doc.ydoc.transact(() => {
    const threads = threadsMap(doc);
    const thread = new Y.Map<unknown>();
    thread.set('id', id);
    thread.set('title', title);
    thread.set('model', model);
    thread.set('createdAt', now);
    thread.set('updatedAt', now);
    thread.set('messages', new Y.Array<ChatMessageRecord>());
    threads.set(id, thread);
    aiMap(doc).set(ACTIVE, id);
  }, 'ai');
  return { id, title, model, createdAt: now, updatedAt: now, messages: [] };
}

export function ensureThread(doc: DesignDoc, model: string): ChatThread {
  const active = activeThreadId(doc);
  if (active) {
    const thread = threadsMap(doc).get(active);
    if (thread instanceof Y.Map) return readThread(active, thread);
  }
  return createThread(doc, model);
}

export function appendMessage(doc: DesignDoc, threadId: string, message: ChatMessageRecord) {
  doc.ydoc.transact(() => {
    const thread = threadsMap(doc).get(threadId);
    if (!(thread instanceof Y.Map)) return;
    const messages = thread.get('messages');
    if (messages instanceof Y.Array) messages.push([message]);
    thread.set('updatedAt', message.at);
    if (message.role === 'user' && messages instanceof Y.Array && messages.length === 1) {
      thread.set('title', message.text.slice(0, 48) || 'New chat');
    }
  }, 'ai');
}

export function deleteThread(doc: DesignDoc, threadId: string) {
  doc.ydoc.transact(() => {
    const threads = threadsMap(doc);
    threads.delete(threadId);
    const ai = aiMap(doc);
    if (ai.get(ACTIVE) === threadId) {
      const next = [...threads.keys()][0];
      if (next) ai.set(ACTIVE, next);
      else ai.delete(ACTIVE);
    }
  }, 'ai');
}

export function onThreadsChange(doc: DesignDoc, onChange: () => void) {
  const handler = () => onChange();
  aiMap(doc).observeDeep(handler);
  return () => aiMap(doc).unobserveDeep(handler);
}
