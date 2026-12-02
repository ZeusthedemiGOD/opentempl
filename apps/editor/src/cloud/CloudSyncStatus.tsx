import { Icon } from '../ui/icons';
import { cloudStatusLabel, useCloudStatus } from './status';

// Tells the user where the design stands with the cloud: off, locked,
// waiting, working or done. It only appears once the cloud is in play.
export function CloudSyncStatus() {
  const status = useCloudStatus();
  if (status.state === 'off') return null;
  const icon = status.state === 'syncing' ? 'share' : status.state === 'error' ? 'close' : 'cloud';
  const label = cloudStatusLabel(status);
  return (
    <span
      className={`saved cloud-chip${status.state === 'error' ? ' is-error' : ''}`}
      role="status"
      title={status.at ? `${label} · ${new Date(status.at).toLocaleTimeString()}` : label}
    >
      <Icon name={icon} size={12} /> <span className="cloud-chip-label">{label}</span>
    </span>
  );
}
