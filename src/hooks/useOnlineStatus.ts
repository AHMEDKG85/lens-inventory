import { useEffect, useState } from 'react';

const OFFLINE_EVENT = 'app-network-offline';
const ONLINE_EVENT = 'app-network-online';

export function reportNetworkOffline(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_EVENT));
  }
}

export function reportNetworkOnline(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ONLINE_EVENT));
  }
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(ONLINE_EVENT, handleOnline);
    window.addEventListener(OFFLINE_EVENT, handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(ONLINE_EVENT, handleOnline);
      window.removeEventListener(OFFLINE_EVENT, handleOffline);
    };
  }, []);

  return isOnline;
}
