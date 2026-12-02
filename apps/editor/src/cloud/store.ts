import { designUpdate, getEntry, getThumb, listDesigns, mergeDesignUpdate, putThumb, updateEntry, type DesignEntry } from '../io/designs';
import { open, seal, sealText } from './crypto';
import { cloudReady, cloudSession } from './session';
import { vaultKey, vaultSalt } from './vault';

export interface CloudEntry {
  id: string;
  title: string;
  width: number;
  height: number;
  formatId: string | null;
  pages: number;
  starred: boolean;
  folder: string | null;
  revision: number;
  version: number;
  bytes: number;
  updatedAt: string;
  hasThumb: boolean;
}

interface Signed {
  key: string;
  url: string;
}

interface CloudResponse {
  error?: { message?: string };
  revision?: number;
}

async function api<T = CloudResponse>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`/api/cloud${path}`, {
    ...init,
    headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string>) },
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as T & CloudResponse;
  if (!response.ok && response.status !== 409) throw new Error(body.error?.message || `The backend answered ${response.status}.`);
  return { status: response.status, body: body as T };
}

async function upload(url: string, body: string) {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body,
  });
  if (!response.ok) throw new Error(`Object storage refused the upload (${response.status}).`);
}

async function download(url: string): Promise<string> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Object storage refused the download (${response.status}).`);
  return response.text();
}

async function remoteEntry(id: string): Promise<CloudEntry | null> {
  const { status, body } = await api<CloudEntry & { design?: CloudEntry }>(`/designs/${id}`);
  if (status === 404) return null;
  return body.design ?? body;
}

export async function listCloud(): Promise<CloudEntry[]> {
  const { body } = await api<{ designs: CloudEntry[] }>('/designs');
  return body.designs;
}

/** Uploads the local copy on top of the revision it was based on. */
export async function pushDesign(id: string, baseRevision: number): Promise<{ revision: number; conflict: boolean }> {
  const entry = await getEntry(id);
  const update = await designUpdate(id);
  if (!entry || !update) return { conflict: true, revision: baseRevision };
  const key = vaultKey();
  const salt = vaultSalt();
  const thumb = await getThumb(id).catch(() => undefined);
  const plan = await api<{ revision: number; blob: Signed; thumb: Signed | null }>(`/designs/${id}/upload`, {
    method: 'POST',
    body: JSON.stringify({ baseRevision, thumb: !!thumb }),
  });
  await upload(plan.body.blob.url, await seal(key, salt, update));
  if (thumb && plan.body.thumb) {
    const bytes = new Uint8Array(await thumb.arrayBuffer());
    await upload(plan.body.thumb.url, await seal(key, salt, bytes));
  }
  const commit = await api<{ revision: number }>(`/designs/${id}/commit`, {
    method: 'POST',
    body: JSON.stringify({
      baseRevision,
      bytes: update.length,
      blobKey: plan.body.blob.key,
      thumbKey: plan.body.thumb?.key ?? null,
      entry: {
        title: entry.title,
        width: entry.width,
        height: entry.height,
        formatId: entry.formatId ?? null,
        pages: entry.pages,
        starred: !!entry.starred,
        folder: entry.folder ?? null,
      },
    }),
  });
  if (commit.status === 409) return { conflict: true, revision: commit.body.revision ?? baseRevision };
  const revision = commit.body.revision ?? plan.body.revision;
  await updateEntry(id, { cloudRevision: revision, cloudSyncedAt: Date.now() });
  return { revision, conflict: false };
}

/** Pulls the cloud copy and merges it into the local document. */
export async function pullDesign(id: string): Promise<{ revision: number; changed: boolean }> {
  const plan = await api<{ revision: number; blob: Signed; thumb: Signed | null }>(`/designs/${id}/download`);
  const update = await open(vaultKey(), await download(plan.body.blob.url));
  const changed = await mergeDesignUpdate(id, update);
  if (plan.body.thumb) {
    const bytes = await download(plan.body.thumb.url).then((text) => open(vaultKey(), text)).catch(() => null);
    if (bytes) await putThumb(id, new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/png' }));
  }
  await updateEntry(id, { cloudRevision: plan.body.revision });
  return { revision: plan.body.revision, changed };
}

/**
 * Brings one design in line with the cloud without ever throwing work away.
 * A newer cloud copy is pulled and merged in first; a push that loses the race
 * is retried once on top of the revision that won.
 */
export async function syncDesign(id: string): Promise<'pushed' | 'pulled' | 'merged' | 'nothing'> {
  const session = await cloudSession();
  if (!cloudReady(session)) return 'nothing';
  const local = await getEntry(id);
  const known = local?.cloudRevision ?? 0;
  const remote = await remoteEntry(id);

  if (!remote) {
    const result = await pushDesign(id, 0);
    return result.conflict ? 'nothing' : 'pushed';
  }

  if (remote.revision > known) {
    await pullDesign(id);
    const result = await pushDesign(id, remote.revision);
    return result.conflict ? 'pulled' : 'merged';
  }

  const changedSince = (local?.updatedAt ?? 0) > (local?.cloudSyncedAt ?? 0);
  if (!changedSince && remote.revision === known) return 'nothing';

  const result = await pushDesign(id, known);
  if (result.conflict) {
    await pullDesign(id);
    const retry = await pushDesign(id, result.revision);
    return retry.conflict ? 'nothing' : 'merged';
  }
  return 'pushed';
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  failed: string[];
}

export async function syncAll(): Promise<SyncReport> {
  const report: SyncReport = { pushed: 0, pulled: 0, failed: [] };
  const remote = new Map((await listCloud()).map((row) => [row.id, row]));
  const local = (await listDesigns()) as DesignEntry[];
  for (const entry of local) {
    try {
      const outcome = await syncDesign(entry.id);
      if (outcome === 'pushed' || outcome === 'merged') report.pushed++;
      if (outcome === 'pulled' || outcome === 'merged') report.pulled++;
    } catch (cause) {
      report.failed.push(`${entry.title}: ${(cause as Error).message}`);
    }
  }
  for (const row of remote.values()) {
    if (local.some((entry) => entry.id === row.id)) continue;
    try {
      const pulled = await pullDesign(row.id);
      if (pulled.changed) report.pulled++;
    } catch (cause) {
      report.failed.push(`${row.title}: ${(cause as Error).message}`);
    }
  }
  return report;
}

export async function deleteCloudDesign(id: string) {
  await api(`/designs/${id}`, { method: 'DELETE' });
}

export async function pushChatTurn(turn: { designId: string; threadId: string; role: 'user' | 'assistant' | 'system'; content: string; ops?: unknown }) {
  const key = vaultKey();
  await api('/chats', {
    method: 'POST',
    body: JSON.stringify({ ...turn, content: await sealText(key, vaultSalt(), turn.content) }),
  });
}

export async function listChatTurns(designId: string) {
  const { body } = await api<{ turns: { id: number; thread_id: string; role: string; content: string; ops: unknown; created_at: string }[] }>(`/chats?designId=${encodeURIComponent(designId)}`);
  const key = vaultKey();
  const out = [];
  for (const row of body.turns) {
    const text = await open(key, row.content).catch(() => null);
    if (!text) continue;
    out.push({ id: row.id, threadId: row.thread_id, role: row.role, content: new TextDecoder().decode(text), ops: row.ops, at: Date.parse(row.created_at) });
  }
  return out;
}
