// Phone push notifications on this device: check support, turn on/off, send a test.
import { get, post } from './core.js';
import { installInfo } from './state.js';

const b64ToBytes = (b64) => {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function reg() { return navigator.serviceWorker.ready; }
async function currentSub() { try { return await (await reg()).pushManager.getSubscription(); } catch { return null; } }

/**
 * Where this device stands: 'off-server' (not set up on the server), 'needs-install' (iPhone: add to Home Screen first),
 * 'unsupported', 'blocked' (permission denied), 'on' or 'off'.
 */
export async function pushStatus() {
  const inst = installInfo();
  let server = { enabled: false };
  try { server = await get('/push/key'); } catch { /* offline */ }
  if (!server.enabled) return 'off-server';
  if (inst.ios && !inst.standalone) return 'needs-install';
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return (await currentSub()) && Notification.permission === 'granted' ? 'on' : 'off';
}

export async function enablePush() {
  const { key, enabled } = await get('/push/key', { fresh: true });
  if (!enabled) throw new Error('Phone notifications are not set up yet');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked. Allow them for this site in your browser or phone settings.' : 'Notifications were not allowed');
  const r = await reg();
  let sub = await r.pushManager.getSubscription();
  // A subscription made with an older server key can't be used: start again.
  if (sub && sub.options?.applicationServerKey) {
    const a = new Uint8Array(sub.options.applicationServerKey), b = b64ToBytes(key);
    if (a.length !== b.length || a.some((v, i) => v !== b[i])) { await sub.unsubscribe(); sub = null; }
  }
  if (!sub) sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await post('/push/subscribe', { subscription: sub.toJSON() }, { noQueue: true });
}

export async function disablePush() {
  const sub = await currentSub();
  if (!sub) return;
  await post('/push/unsubscribe', { endpoint: sub.endpoint }, { noQueue: true }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

export const testPush = () => post('/push/test', {}, { noQueue: true });

/** On sign-out: this phone should stop receiving the previous person's notifications. */
export async function dropPushOnSignOut() {
  if (!supported()) return;
  const sub = await currentSub();
  if (!sub) return;
  await Promise.race([post('/push/unsubscribe', { endpoint: sub.endpoint }, { noQueue: true, quiet: true }).catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  await sub.unsubscribe().catch(() => {});
}
