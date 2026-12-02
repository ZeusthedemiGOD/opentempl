import { syncDesign } from './store';
import { setCloudStatus } from './status';
import { vaultUnlocked } from './vault';

export async function pushIfCloud(id: string) {
  if (!vaultUnlocked()) return;
  setCloudStatus({ state: 'syncing', message: 'Syncing…', at: Date.now() });
  try {
    const outcome = await syncDesign(id);
    if (outcome === 'nothing') {
      setCloudStatus({ state: 'synced', message: 'Cloud synced', at: Date.now() });
      return;
    }
    const label = outcome === 'pushed' ? 'Pushed to the cloud' : outcome === 'pulled' ? 'Pulled from the cloud' : 'Merged with the cloud';
    setCloudStatus({ state: 'synced', message: label, at: Date.now() });
  } catch (cause) {
    setCloudStatus({ state: 'error', message: (cause as Error).message || 'Cloud sync failed', at: Date.now() });
  }
}
