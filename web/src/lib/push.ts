import { call } from './api';

export type PushResult = 'ok' | 'denied' | 'unsupported';

/** Asks permission, subscribes this browser and stores the subscription on the trip (BACKEND_SCHEMA §3.9). */
export async function enablePush(tripId: string, ownerToken: string): Promise<PushResult> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  // The service worker registers on page load; none means dev mode or a browser that blocked it.
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  const { vapidPublicKey } = await call<{ vapidPublicKey: string }>('/config/public');
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(vapidPublicKey) }));
  await call(`/trips/${tripId}/push`, { method: 'POST', body: sub.toJSON(), ownerToken });
  return 'ok';
}

// Older Safari wants the key as bytes, not the base64url string.
function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
