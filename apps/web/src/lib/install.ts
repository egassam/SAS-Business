/**
 * Installing No SAS Business on a phone (or computer) as an app: its own icon on the
 * home screen, opening full screen without the browser bars.
 *
 * Android and desktop Chrome/Edge offer an install prompt (`beforeinstallprompt`),
 * which fires once, early, so it is caught here as soon as the app loads. iPhones
 * have no prompt: people use Safari's Share button, then Add to Home Screen.
 */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    notify();
  });
}

export const canPromptInstall = () => deferred !== null;

export function onInstallChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows the browser's own install question. True if the person said yes. */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const e = deferred;
  deferred = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  notify();
  return outcome === "accepted";
}

/** Already opened from the home screen icon. */
export function isInstalled(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export type Device = "iphone" | "android" | "computer";

export function deviceKind(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints ?? 0): Device {
  // iPads report themselves as Macs; a touch screen gives them away.
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return "iphone";
  if (/Android/i.test(ua)) return "android";
  return "computer";
}

/** An address a phone can't open (this computer only), so the QR code would not help. */
export function isComputerOnlyAddress(host = location.hostname): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}
