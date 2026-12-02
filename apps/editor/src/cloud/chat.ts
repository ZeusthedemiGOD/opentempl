import { cloudReady, cloudSession } from './session';
import { pushChatTurn } from './store';
import { vaultUnlocked } from './vault';

export async function archiveCloudTurn(designId: string, threadId: string, role: 'user' | 'assistant', content: string, ops?: unknown) {
  if (!vaultUnlocked()) return;
  const session = await cloudSession().catch(() => null);
  if (!cloudReady(session)) return;
  await pushChatTurn({ designId, threadId, role, content, ops });
}
