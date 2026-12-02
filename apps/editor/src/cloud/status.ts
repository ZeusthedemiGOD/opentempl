import { useSyncExternalStore } from 'react';

export type CloudState = 'off' | 'locked' | 'idle' | 'syncing' | 'synced' | 'error';

export interface CloudStatus {
  state: CloudState;
  message: string;
  at: number;
}

const OFF: CloudStatus = { state: 'off', message: '', at: 0 };

let current: CloudStatus = OFF;
const listeners = new Set<() => void>();

export function setCloudStatus(next: CloudStatus) {
  current = next;
  for (const listener of listeners) listener();
}

export function cloudStatus() {
  return current;
}

export function useCloudStatus() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => OFF,
  );
}

export function cloudStatusLabel(status: CloudStatus): string {
  switch (status.state) {
    case 'off':
      return 'Cloud off';
    case 'locked':
      return 'Cloud locked';
    case 'idle':
      return 'In the cloud';
    case 'syncing':
      return 'Syncing…';
    case 'synced':
      return status.message || 'Cloud synced';
    case 'error':
      return status.message || 'Cloud sync failed';
  }
}
