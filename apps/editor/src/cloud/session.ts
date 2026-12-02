export interface CloudSession {
  configured: boolean;
  storage: boolean;
  signedIn: boolean;
  email: string | null;
  owner: boolean;
  loginEmail: string | null;
}

const EMPTY: CloudSession = { configured: false, storage: false, signedIn: false, email: null, owner: false, loginEmail: null };

export async function cloudSession(signal?: AbortSignal): Promise<CloudSession> {
  try {
    const response = await fetch('/api/session', { headers: { accept: 'application/json' }, signal, cache: 'no-store' });
    if (!response.ok) return EMPTY;
    return { ...EMPTY, ...((await response.json()) as Partial<CloudSession>) };
  } catch {
    return EMPTY;
  }
}

export function cloudReady(session: CloudSession | null): session is CloudSession & { signedIn: true } {
  return !!session && session.configured && session.storage && session.signedIn && session.owner;
}

/**
 * One owner, one email, one password. The password is checked on the server
 * and never stored in the browser.
 */
export async function signIn(email: string, password: string) {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message || 'That email and password do not match.');
}

export async function signOutCloud() {
  await fetch('/api/auth/logout', { method: 'POST' });
}

export function onCloudAuth(listener: () => void) {
  const check = () => listener();
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', check);
  };
}
