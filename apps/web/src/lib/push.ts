/**
 * Step 40: the service worker (installable app) and alerts as phone/browser
 * notifications (Web Push).
 */
import { trpcClient } from "./trpc";

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  window.addEventListener("load", () => { void navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}

export const pushSupported = (): boolean =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.isSecureContext;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Whether this browser is already getting KojyAI notifications. */
export async function pushOnHere(): Promise<boolean> {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration();
  return !!(await reg?.pushManager.getSubscription());
}

/** Asks the browser for permission and saves this device. Returns a reason when it can't. */
export async function turnPushOn(): Promise<string | null> {
  if (!pushSupported()) return "This browser can't show notifications. On iPhone, add KojyAI to your home screen first.";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "Notifications are blocked for this site. Allow them in the browser's site settings.";
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const { publicKey } = await trpcClient.notifications.pushKey.query();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await trpcClient.notifications.pushSubscribe.mutate({ endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth });
  return null;
}

export async function turnPushOff(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await trpcClient.notifications.pushUnsubscribe.mutate({ endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe();
}
