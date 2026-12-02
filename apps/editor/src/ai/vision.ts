import type { DesignDoc, Snapshot } from '../doc/design';
import type { Id } from '../doc/types';
import { renderPageBlob } from '../export/render';

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('The image could not be read.'));
    reader.readAsDataURL(blob);
  });
}

export async function pageSnapshotDataUrl(doc: DesignDoc, snapshot: Snapshot, pageId: Id | null, maxSide = 1024): Promise<string | null> {
  if (!pageId || !snapshot.pages[pageId]) return null;
  const scale = Math.min(1, maxSide / Math.max(snapshot.meta.width, snapshot.meta.height));
  try {
    const blob = await renderPageBlob(doc, snapshot, pageId, { type: 'png', scale });
    return await blobToDataUrl(blob);
  } catch {
    return null;
  }
}
