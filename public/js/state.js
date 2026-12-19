// Shared app state (kept separate to avoid circular imports between views and the shell).
export const S = { me: null, perms: [], bank: null, school: { name: 'Marvel Driving School' }, unread: 0, approvals: 0, installEvt: null };
export const can = (p) => S.perms.includes(p);
export const role = () => S.me?.role;
export const go = (path) => { if (location.hash === '#' + path) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = path; };
