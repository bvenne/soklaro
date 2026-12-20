import { useEffect } from 'react';

export function PwaRegister() {
  useEffect(() => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register(new URL('sw.js', document.baseURI)).catch(() => {});
    }
  }, []);
  return null;
}
