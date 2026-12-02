import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="k-panel fixed right-3 bottom-20 z-40 flex items-center gap-2 rounded-sm px-3 py-1.5 text-[11px] font-bold tracking-wider text-[#4fd1c5] uppercase"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>OFFLINE</span>
    </div>
  );
}
