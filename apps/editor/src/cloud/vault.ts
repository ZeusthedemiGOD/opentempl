import { deriveKey } from './crypto';
import { setCloudStatus } from './status';

let vault: { key: CryptoKey; salt: string } | null = null;
let saltCache: string | null = null;

export function vaultUnlocked() {
  return !!vault;
}

export function lockVault() {
  vault = null;
  setCloudStatus({ state: 'locked', message: 'Cloud locked', at: Date.now() });
}

export async function cloudSalt(): Promise<string> {
  if (saltCache) return saltCache;
  const response = await fetch('/api/cloud/salt', { headers: { accept: 'application/json' }, cache: 'no-store' });
  const data = (await response.json().catch(() => ({}))) as { salt?: string; error?: { message?: string } };
  if (!response.ok || !data.salt) throw new Error(data.error?.message || 'The backend did not return a vault salt.');
  saltCache = data.salt;
  return saltCache;
}

export async function unlockVault(passphrase: string): Promise<CryptoKey> {
  if (!passphrase.trim()) throw new Error('Type your design passphrase.');
  const salt = await cloudSalt();
  const key = await deriveKey(passphrase, salt);
  vault = { key, salt };
  setCloudStatus({ state: 'idle', message: 'In the cloud', at: Date.now() });
  return key;
}

export function vaultKey(): CryptoKey {
  if (!vault) throw new Error('Unlock your designs with the passphrase first.');
  return vault.key;
}

export function vaultSalt(): string {
  if (!vault) throw new Error('Unlock your designs with the passphrase first.');
  return vault.salt;
}
