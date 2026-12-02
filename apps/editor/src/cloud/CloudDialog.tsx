import { useEffect, useState } from 'react';
import { Icon } from '../ui/icons';
import { useEscape } from '../ui/useEscape';
import { cloudReady, cloudSession, onCloudAuth, signIn, signOutCloud, type CloudSession } from './session';
import { lockVault, unlockVault, vaultUnlocked } from './vault';
import { listCloud, pullDesign, syncAll, type CloudEntry, type SyncReport } from './store';
import { setCloudStatus } from './status';

export function CloudDialog({ onClose }: { onClose: () => void }) {
  const [session, setSession] = useState<CloudSession | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [unlocked, setUnlocked] = useState(vaultUnlocked());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [remote, setRemote] = useState<CloudEntry[]>([]);
  const [report, setReport] = useState<SyncReport | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  useEscape(onClose);

  const refresh = () => {
    cloudSession()
      .then((next) => {
        setSession(next);
        if (next.loginEmail) setEmail((current) => current || next.loginEmail || '');
        if (cloudReady(next)) listCloud().then(setRemote).catch(() => {});
      })
      .catch(() => setSession(null));
  };

  useEffect(() => {
    refresh();
    return onCloudAuth(refresh);
  }, []);

  const run = async (task: () => Promise<string>) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setMessage(await task());
    } catch (cause) {
      setError((cause as Error).message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const unlock = () =>
    run(async () => {
      await unlockVault(passphrase);
      setUnlocked(true);
      setPassphrase('');
      return 'Designs unlocked on this device.';
    });

  const sync = () =>
    run(async () => {
      setCloudStatus({ state: 'syncing', message: 'Syncing…', at: Date.now() });
      try {
        const result = await syncAll();
        setReport(result);
        setRemote(await listCloud());
        setCloudStatus(
          result.failed.length
            ? { state: 'error', message: `${result.failed.length} failed to sync`, at: Date.now() }
            : { state: 'synced', message: 'Cloud synced', at: Date.now() },
        );
        return `Pushed ${result.pushed}, pulled ${result.pulled}${result.failed.length ? `, ${result.failed.length} failed` : ''}.`;
      } catch (cause) {
        setCloudStatus({ state: 'error', message: (cause as Error).message || 'Cloud sync failed', at: Date.now() });
        throw cause;
      }
    });

  const signInWithPassword = () =>
    run(async () => {
      await signIn(email, password);
      setPassword('');
      refresh();
      return 'Signed in. Your designs stay encrypted from here on.';
    });

  const download = (id: string) =>
    run(async () => {
      const changed = await pullDesign(id);
      return changed ? 'Pulled the newest version.' : 'Already up to date.';
    });

  const ready = cloudReady(session);

  return (
    <div className="scrim cloud-scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog cloud-dialog" role="dialog" aria-label="Cloud sync">
        <div className="dialog-head">
          <h2>Cloud sync</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body stack" style={{ gap: 18 }}>
          <p className="hint" style={{ margin: 0 }}>
            Designs and their chat are encrypted on this device before they are uploaded, so storage only holds ciphertext. Sign in once per device, then unlock with your design passphrase.
          </p>

          {!session || !session.configured ? (
            <p className="hint" style={{ margin: 0 }}>
              The backend is not switched on yet. Add DATABASE_URL, the Backblaze keys, CLOUD_EMAIL and CLOUD_PASSWORD to the server, then reload.
            </p>
          ) : null}

          {session?.configured && !session.storage ? (
            <p className="hint" style={{ margin: 0 }}>
              The database is ready but object storage is missing. Add B2_KEY_ID, B2_APP_KEY, B2_BUCKET and B2_REGION, then reload.
            </p>
          ) : null}

          {session?.configured && session.storage ? (
            <div>
              <div className="label" style={{ marginBottom: 6 }}>
                Account
              </div>
              {session.signedIn ? (
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <span className="hint" style={{ margin: 0 }}>
                    {session.email}
                    {session.owner ? '' : ' (not the owner)'}
                  </span>
                  <button className="btn btn-outline" disabled={busy} onClick={() => run(async () => {
                    await signOutCloud();
                    lockVault();
                    setUnlocked(false);
                    setRemote([]);
                    refresh();
                    return 'Signed out on this device.';
                  })}>
                    Sign out
                  </button>
                </div>
              ) : (
                <div className="cloud-signin">
                  <label className="cloud-field">
                    <span>Email</span>
                    <input
                      type="email"
                      autoComplete="username"
                      autoFocus
                      value={email}
                      placeholder="you@example.com"
                      onChange={(event) => setEmail(event.target.value)}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === 'Enter') void signInWithPassword();
                      }}
                    />
                  </label>
                  <label className="cloud-field">
                    <span>Password</span>
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      placeholder="The password from the server"
                      onChange={(event) => setPassword(event.target.value)}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === 'Enter') void signInWithPassword();
                      }}
                    />
                  </label>
                  <button className="btn btn-primary" disabled={busy || !email.trim() || !password} onClick={signInWithPassword}>
                    {busy ? 'Signing in' : 'Sign in'}
                  </button>
                  <p className="hint" style={{ margin: 0 }}>
                    The password is the one in <code>CLOUD_PASSWORD</code> on the server. It is checked there and never stored in this browser.
                  </p>
                </div>
              )}
            </div>
          ) : null}

          {ready ? (
            <div>
              <div className="label" style={{ marginBottom: 6 }}>
                Design passphrase
              </div>
              {unlocked ? (
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <button className="btn btn-primary" disabled={busy} onClick={sync}>
                    Sync now
                  </button>
                  <button
                    className="btn btn-outline"
                    onClick={() => {
                      lockVault();
                      setUnlocked(false);
                      setRemote([]);
                      setMessage('Locked. The key is gone from this tab.');
                    }}
                  >
                    Lock
                  </button>
                </div>
              ) : (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: 1, minWidth: 180 }}>
                    <input
                      type="password"
                      value={passphrase}
                      placeholder="Same passphrase on every device"
                      onChange={(e) => setPassphrase(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') unlock();
                      }}
                    />
                  </div>
                  <button className="btn btn-primary" disabled={busy || !passphrase.trim()} onClick={unlock}>
                    Unlock
                  </button>
                </div>
              )}
              <p className="hint" style={{ margin: '8px 0 0' }}>
                There is no reset. Save this passphrase somewhere safe.
              </p>
            </div>
          ) : null}

          {unlocked && ready && remote.length ? (
            <div>
              <div className="label" style={{ marginBottom: 6 }}>
                In the cloud
              </div>
              <ul className="cloud-list">
                {remote.map((row) => (
                  <li key={row.id}>
                    <span>{row.title}</span>
                    <span className="hint">{new Date(row.updatedAt).toLocaleDateString()}</span>
                    <button className="btn btn-outline" disabled={busy} onClick={() => download(row.id)}>
                      Pull
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {message ? <p className="hint" style={{ margin: 0 }}>{message}</p> : null}
          {report?.failed.length ? <p className="hint" style={{ margin: 0 }}>{report.failed.join(' · ')}</p> : null}
          {error ? <p className="hint" style={{ margin: 0, color: 'var(--danger, #c33)' }}>{error}</p> : null}
        </div>
      </div>
    </div>
  );
}
