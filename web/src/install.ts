import { useEffect, useState } from 'react';

// "Ana ekrana ekle": Android/Chrome'da tarayıcının kurulum penceresi açılır; iPhone'da
// Safari bu pencereyi sunmadığı için kısa bir yönerge gösterilir.

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

/** main.tsx'te sayfa açılır açılmaz çağrılır; olay React yüklenmeden gelebilir. */
export function captureInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    listeners.forEach((l) => l());
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    listeners.forEach((l) => l());
  });
}

export function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function isIos(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export type InstallMode = 'prompt' | 'ios' | null;

export function useInstall(): { mode: InstallMode; install: () => Promise<void> } {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  const mode: InstallMode = isStandalone() ? null : deferred ? 'prompt' : isIos() ? 'ios' : null;
  return {
    mode,
    install: async () => {
      if (!deferred) return;
      const e = deferred;
      deferred = null;
      await e.prompt();
      await e.userChoice.catch(() => undefined);
      listeners.forEach((l) => l());
    },
  };
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // Sıra ekranı haftalarca açık kalır: yeni sürüm gelince bir kez yenilensin.
  // (Müşteri sayfası yenilenmez; yarım kalan randevu seçimi kaybolmasın.)
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded && location.pathname === '/ekran') {
      reloaded = true;
      location.reload();
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
