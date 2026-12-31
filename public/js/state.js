// Shared app state (kept separate to avoid circular imports between views and the shell).
export const S = { me: null, perms: [], bank: null, school: { name: 'Marvel Driving School' }, unread: 0, approvals: 0, installEvt: null, lastActive: Date.now() };
export const can = (p) => S.perms.includes(p);
export const role = () => S.me?.role;
export const go = (path) => { if (location.hash === '#' + path) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = path; };
// Install support. iPhone/iPad never fire beforeinstallprompt: there the user adds the app via Share → Add to Home Screen,
// which works in Safari (and, from iOS 16.4, in Chrome/Edge/Firefox) but not inside in-app browsers such as WhatsApp or Instagram.
export const installInfo = () => {
  const ua = navigator.userAgent;
  const ipad = /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const ios = ipad || /iPhone|iPod/.test(ua);
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const inApp = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|TikTok|musical_ly|Twitter|GSA\//.test(ua);
  return { ios, ipad, standalone, inApp };
};
