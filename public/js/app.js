import { html, raw, icon, api, get, post, toast, fail, initials, modal, acts, avatar, pageSkeleton, outbox, invalidate, showCredentials, pageLoaded } from './core.js';
import { S, can, go } from './state.js';
import { loginView, changePasswordView, verifyView, resetView } from './views/auth.js';

const app = document.getElementById('app');

// ───── Theme ─────
const media = matchMedia('(prefers-color-scheme: dark)');
export function applyTheme() {
  const pref = localStorage.getItem('theme') || 'system';
  const dark = pref === 'dark' || (pref === 'system' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#09090c' : '#f5f5f8');
}
media.addEventListener('change', applyTheme);
applyTheme();

// ───── Routes ─────
const V = (file, name) => () => import(`./views/${file}.js`).then((m) => m[name]);
const ROUTES = [
  ['/', V('home', 'home'), 'Home'],
  ['/students', V('students', 'list'), 'Students', 'students.view'],
  ['/students/:id', V('students', 'detail'), 'Student', 'students.view', ['student']],
  ['/staff', V('staff', 'list'), 'Staff', 'staff.view'],
  ['/staff/:id', V('staff', 'detail'), 'Staff member', 'staff.view'],
  ['/sessions', V('sessions', 'list'), 'Lessons'],
  ['/pay', V('payments', 'studentPay'), 'Payments', null, ['student']],
  ['/payments', V('payments', 'list'), 'Payments', 'payments.view'],
  ['/expenses', V('payments', 'expenses'), 'Expenses', 'expenses.record'],
  ['/cbt', V('cbt', 'home'), 'CBT Exams'],
  ['/cbt/attempt/:id', V('cbt', 'attempt'), 'CBT Exam'],
  ['/certificates', V('certificates', 'list'), 'Certificates', 'certificates.manage'],
  ['/my-certificate', V('mycert', 'mycert'), 'My certificate', null, ['student']],
  ['/certificates/design', V('designer', 'designer'), 'Certificate design', 'certificates.design'],
  ['/enquiries', V('enquiries', 'enquiries'), 'Registrations', 'enquiries.manage'],
  ['/inbox', V('inbox', 'inbox'), 'Notifications'],
  ['/reports', V('reports', 'reports'), 'Reports'],
  ['/daily-reports', V('feedback', 'dailyReports'), 'Daily reports', 'dailyreport.write', ['ceo']],
  ['/reviews', V('feedback', 'reviews'), 'Reviews', 'reviews.write', ['ceo']],
  ['/approvals', V('oversight', 'approvals'), 'Approvals'],
  ['/oversight', V('oversight', 'oversight'), 'Oversight', 'oversight.view'],
  ['/audit', V('oversight', 'auditTrail'), 'Audit trail', 'audit.view'],
  ['/settings', V('settings', 'settings'), 'Settings'],
  ['/lesson-plan', V('lessonplan', 'lessonPlanPage'), 'Lesson plan'],
  ['/system', V('system', 'system'), 'System', 'system.manage'],
  ['/enrol-links', V('extenrol', 'enrolLinks'), 'Enrolment links', 'enrol.share'],
  ['/delete-accounts', V('system', 'deleteAccountsPage'), 'Delete accounts', 'accounts.delete'],
  ['/profile', V('profile', 'profile'), 'My profile'],
];
function match(path) {
  for (const [pattern, load, title, perm, rolesOnly] of ROUTES) {
    const pk = pattern.split('/'), pp = path.split('/');
    if (pk.length !== pp.length) continue;
    const params = {};
    if (pk.every((k, i) => (k.startsWith(':') ? ((params[k.slice(1)] = decodeURIComponent(pp[i])), true) : k === pp[i]))) {
      return { load, title, perm, rolesOnly, params };
    }
  }
  return null;
}

// ───── Navigation per role ─────
function navItems() {
  const r = S.me.role;
  const items = [
    { path: '/', label: 'Home', icon: 'home', sec: 'main' },
    { path: '/oversight', label: 'Oversight', icon: 'shield', show: can('oversight.view') },
    { path: '/approvals', label: 'Approvals', icon: 'check2', show: can('approvals.decide') || can('approvals.request'), badge: () => S.approvals },
    { path: '/students', label: r === 'instructor' ? 'My students' : 'Students', icon: 'users', show: can('students.view') && r !== 'developer' },
    { path: '/sessions', label: 'Lessons', icon: 'calendar', show: r === 'student' || can('sessions.view') },
    { path: '/pay', label: 'Payments', icon: 'wallet', show: r === 'student' },
    { path: '/payments', label: 'Payments', icon: 'wallet', show: can('payments.view') },
    { path: '/expenses', label: 'Expenses', icon: 'receipt', show: can('expenses.record') },
    { path: '/cbt', label: r === 'student' ? 'CBT Exams' : 'CBT', icon: 'exam', show: r === 'student' || can('cbt.manage') },
    { path: '/enquiries', label: 'Registrations', icon: 'inbox', show: can('enquiries.manage') },
    { path: '/enrol-links', label: 'Enrolment links', icon: 'share', show: can('enrol.share') },
    { path: '/my-certificate', label: 'My certificate', icon: 'award', show: r === 'student' },
    { path: '/certificates', label: 'Certificates', icon: 'award', show: can('certificates.manage') },
    { path: '/certificates/design', label: 'Certificate design', icon: 'palette', show: can('certificates.design') && !can('certificates.manage') },
    { path: '/staff', label: r === 'developer' ? 'Accounts' : 'Staff', icon: 'user', show: can('staff.view') },
    { path: '/reports', label: 'Reports', icon: 'chart', show: can('reports.view') || can('payments.view') },
    { path: '/daily-reports', label: can('dailyreport.view') ? 'Daily reports' : 'Daily report', icon: 'pen', show: can('dailyreport.view') || can('dailyreport.write') },
    { path: '/reviews', label: 'Reviews', icon: 'star', show: can('reviews.view') || can('reviews.write') },
    { path: '/inbox', label: 'Inbox', icon: 'bell', badge: () => S.unread },
    { path: '/audit', label: 'Audit trail', icon: 'eye', show: can('audit.view') },
    { path: '/system', label: 'System', icon: 'code', show: can('system.manage') },
    { path: '/settings', label: 'Settings', icon: 'settings', show: can('settings.business') || can('fleet.manage') || can('system.manage') },
  ];
  return items.filter((i) => i.show !== false);
}
const TAB_PICK = {
  student: ['/', '/sessions', '/pay', '/cbt'],
  instructor: ['/', '/sessions', '/students', '/cbt'],
  receptionist: ['/', '/students', '/payments', '/sessions'],
  admin: ['/', '/students', '/payments', '/sessions'],
  ceo: ['/', '/oversight', '/payments', '/students'],
  developer: ['/', '/system', '/audit', '/staff'],
};

function currentPath() {
  const h = location.hash.slice(1) || '/';
  const [path, q = ''] = h.split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(q)) };
}

function renderShell() {
  const items = navItems();
  const tabs = TAB_PICK[S.me.role].map((p) => items.find((i) => i.path === p)).filter(Boolean);
  app.innerHTML = String(html`
  <a class="skip" href="#view" data-skip>Skip to content</a>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand"><img src="/icons/logo-128.jpg" alt=""><div><b>${S.school.name}</b><span>${S.me.role_label}</span></div></div>
      <nav class="nav" id="sidenav">${items.map((i) => html`<a href="#${i.path}" data-path="${i.path}">${icon(i.icon)}<span>${i.label}</span>${i.badge ? html`<span class="pill hide" data-badge="${i.path}"></span>` : ''}</a>`)}</nav>
      <div class="side-foot"><a class="item click" href="#/profile" style="border-radius:12px;padding:8px" data-me-avatar="sm">${avatar(S.me, 'sm')}
        <div class="grow"><div class="t small ellipsis">${S.me.full_name}</div><div class="s tiny">${S.me.username}</div></div>${icon('settings', 'sm')}</a></div>
    </aside>
    <div class="content">
      <header class="topbar" id="topbar">
        <img class="logo-m" src="/icons/logo-128.jpg" alt="">
        <button class="iconbtn hide" id="backbtn" aria-label="Back">${icon('back')}</button>
        <div class="title ellipsis" id="ptitle"></div>
        <button class="iconbtn" data-act="theme" aria-label="Toggle theme">${icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon')}</button>
        <button class="sync-pill hide" id="sync-pill" data-act="sync" aria-live="polite"></button>
        <a class="iconbtn" href="#/inbox" aria-label="Notifications">${icon('bell')}<span class="dot hide" id="bell-dot"></span></a>
        <a class="iconbtn" href="#/profile" aria-label="My profile" data-me-avatar="">${avatar(S.me)}</a>
      </header>
      ${S.me.is_test ? html`<div class="test-banner" role="note">${icon('flag', 'sm')} <b>Test account.</b> ${S.me.role === 'student' ? "Nothing done here counts in the school's money records, reports or totals." : "You can look around but can't change anything."}</div>` : ''}
      <main class="page" id="view" tabindex="-1"></main>
    </div>
    <nav class="tabbar">${tabs.map((i) => html`<a href="#${i.path}" data-path="${i.path}">${icon(i.icon)}<span>${i.label.replace('My students', 'Students')}</span>${i.badge ? html`<span class="dot hide" data-badge="${i.path}"></span>` : ''}</a>`)}
      <button data-act="more">${icon('grid')}<span>More</span><span class="dot hide" id="more-dot"></span></button></nav>
  </div>`);
  app.querySelector('[data-skip]').onclick = (e) => { e.preventDefault(); document.getElementById('view').focus(); };
  import('./assistant.js').then((m) => m.mountAssistant()).catch(() => {});
  acts(app.querySelector('.shell'), {
    sync: () => { if (navigator.onLine) outbox.flush(); else toast('Still offline — changes will sync automatically once you reconnect'); },
    theme: (t) => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('theme', next); applyTheme();
      t.innerHTML = String(icon(next === 'dark' ? 'sun' : 'moon'));
    },
    more: () => modal({
      title: 'Menu',
      body: html`<div class="sheet-menu">${items.filter((i) => !TAB_PICK[S.me.role].includes(i.path)).map((i) =>
        html`<a href="#${i.path}" data-act="menugo">${icon(i.icon)}${i.label}${i.badge && i.badge() ? html`<span class="pill">${i.badge()}</span>` : ''}</a>`)}
        <a href="#/profile" data-act="menugo">${icon('user')}Profile</a></div>`,
      acts: { menugo: (t, e, close) => { close(); location.hash = t.getAttribute('href'); } },
    }),
  });
  document.getElementById('backbtn').onclick = () => history.back();
  window.addEventListener('scroll', () => document.getElementById('topbar')?.classList.toggle('scrolled', scrollY > 4), { passive: true });
  // Warm up the code for the pages this person can open (cheap: modules are small and cached by the service worker).
  const warm = (path) => { const m = match(path); if (m && !warmed.has(path)) { warmed.add(path); m.load().catch(() => {}); } };
  app.querySelectorAll('[data-path]').forEach((a) => { a.addEventListener('pointerenter', () => warm(a.dataset.path), { once: true }); a.addEventListener('touchstart', () => warm(a.dataset.path), { once: true, passive: true }); });
  (window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => items.forEach((i) => warm(i.path)));
  updateBadges();
  updateSync();
}

const warmed = new Set();
/** Refresh the signed-in user's avatar everywhere in the shell. */
export function refreshAvatar() {
  document.querySelectorAll('[data-me-avatar]').forEach((el) => {
    const old = el.querySelector('.avatar');
    if (old) old.outerHTML = String(avatar(S.me, el.dataset.meAvatar));
  });
  saveMe();
}
async function updateSync() {
  const pill = document.getElementById('sync-pill');
  if (!pill) return;
  const n = await outbox.count();
  pill.classList.toggle('hide', !n);
  pill.classList.toggle('syncing', outbox.syncing);
  pill.innerHTML = n ? String(html`${icon('refresh', 'sm')}<span>${n} to sync</span>`) : '';
  pill.setAttribute('aria-label', `${n} offline change${n === 1 ? '' : 's'} waiting to sync`);
}
window.addEventListener('outbox:change', updateSync);
window.addEventListener('outbox:flushed', () => route());
window.addEventListener('outbox:synced', (e) => {
  const r = e.detail.result;
  if (r?.temp_password) showCredentials('Student account created (synced)', r.username, r.temp_password);
});

export function updateBadges() {
  const set = (sel, n) => document.querySelectorAll(sel).forEach((el) => { el.textContent = n > 99 ? '99+' : n; el.classList.toggle('hide', !n); });
  set('[data-badge="/inbox"]', S.unread);
  set('#bell-dot', S.unread);
  set('[data-badge="/approvals"]', S.approvals);
  const tabsShown = TAB_PICK[S.me?.role] || [];
  set('#more-dot', (tabsShown.includes('/approvals') ? 0 : S.approvals));
}

let routeToken = 0;
let lastPath = null;
let navFocus = false; // don't steal focus on the very first render
async function route() {
  if (!S.me) return;
  if (!document.getElementById('view')) renderShell();
  const { path, query } = currentPath();
  const m = match(path);
  const el = document.getElementById('view');
  const token = ++routeToken;
  document.querySelectorAll('[data-path]').forEach((a) => {
    const p = a.dataset.path;
    a.classList.toggle('on', p === '/' ? path === '/' : path === p || path.startsWith(p + '/'));
  });
  const deep = path.split('/').length > 2;
  document.getElementById('backbtn').classList.toggle('hide', !deep);
  document.querySelector('.logo-m').classList.toggle('hide', deep);
  const allowed = m && (!m.perm || can(m.perm) || (m.rolesOnly || []).includes(S.me.role));
  if (!allowed) {
    el.innerHTML = String(html`<div class="empty" style="padding-top:80px">${icon('lock')}<b>Page not available</b><span class="small">You don't have access to this page.</span><br><br><a class="btn" href="#/">Go home</a></div>`);
    setTitle('Not found');
    return;
  }
  setTitle(m.title);
  // fresh container so old listeners are dropped
  const box = document.createElement('div');
  const samePage = lastPath === path;
  lastPath = path;
  // Keep the current page on screen for a moment; only show a skeleton if loading is slow (avoids flashes).
  const skelTimer = setTimeout(() => { if (token === routeToken && !box.isConnected) { box.innerHTML = String(pageSkeleton()); el.replaceChildren(box); } }, samePage ? 400 : 90);
  if (!samePage) window.scrollTo(0, 0);
  try {
    const view = await m.load();
    if (token !== routeToken) return;
    const work = document.createElement('div');
    const ctx = { el: work, params: m.params, query, path, setTitle, reload: () => route(), isCurrent: () => token === routeToken };
    // Render into a detached container, then swap in one go.
    const p = view(ctx);
    // Views that render progressively (e.g. timers) still work: attach as soon as there is content or when done.
    await p;
    clearTimeout(skelTimer);
    if (token !== routeToken) return;
    if (!samePage) work.classList.add('view-in');
    el.replaceChildren(work);
    pageLoaded();
    if (!samePage && navFocus) { el.focus({ preventScroll: true }); }
    navFocus = true;
    maybeTour();
  } catch (e) {
    clearTimeout(skelTimer);
    if (token !== routeToken) return;
    if (e.status === 401 || e.status === 428) return;
    pageLoaded();
    el.replaceChildren(box);
    box.innerHTML = String(html`<div class="empty" style="padding-top:60px">${icon('alert')}<b>Couldn't load this page</b><span class="small">${e.message}</span><br><br><button class="btn" id="retry">${icon('refresh')} Try again</button></div>`);
    box.querySelector('#retry').onclick = () => route();
  }
}
// First-run walkthrough: once per person per device, after their first page has drawn.
let tourChecked = false;
function maybeTour() {
  if (tourChecked || !S.me) return;
  if (localStorage.getItem(`tour1:${S.me.id}`)) { tourChecked = true; return; }
  if (document.querySelector('.overlay')) return; // a dialog is open: try on the next page change
  tourChecked = true;
  setTimeout(() => import('./tour.js').then((m) => m.startTour()).catch(() => {}), 600);
}
export function setTitle(t) {
  const el = document.getElementById('ptitle');
  if (el) el.textContent = t;
  document.title = `${t} · ${S.school.name}`;
}

// ───── Session ─────
async function loadMe() {
  const r = await api('/auth/me', { quiet: true });
  S.school = r.school || S.school;
  S.me = r.user;
  S.perms = r.perms || [];
  S.bank = r.bank || null;
  S.autoConfirm = !!r.auto_confirm;
  return r;
}
function saveMe() {
  if (!S.me) return localStorage.removeItem('msme');
  localStorage.setItem('msme', JSON.stringify({ user: S.me, perms: S.perms, bank: S.bank, autoConfirm: S.autoConfirm, school: S.school }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function boot({ signedIn = false } = {}) {
  tourChecked = false;
  lastPulse = null;
  // Public pages (no sign-in): certificate verification from the QR code.
  const vm = /^\/verify(?:\/([^/]+))?\/?$/.exec(location.pathname);
  if (vm) return verifyView(app, vm[1] ? decodeURIComponent(vm[1]) : '');
  // Password reset link from the email (no sign-in needed).
  // DSSP enrolment form from a shared link (no sign-in needed).
  const em = /^\/enrol\/([A-Za-z0-9_-]{16,64})\/?$/.exec(location.pathname);
  if (em) return import('./views/extenrol.js').then((m) => m.enrolForm(app, em[1]));
  if (/^\/reset\/?$/.test(location.pathname)) return resetView(app, new URLSearchParams(location.search).get('t') || '');
  // Instant start: draw the app from the last known session while we check it with the server.
  if (performance.now() < 900) await sleep(900 - performance.now()); // let the name show; adds nothing on slow networks
  let cached = !S.me && JSON.parse(localStorage.getItem('msme') || 'null');
  if (cached?.user && awayTooLong()) { const school = cached.school; forgetSession(); if (school) S.school = school; return showLogin(TIMEOUT_MSG); }
  // Nobody signed in on this device: show the sign-in page at once instead of waiting for the network.
  if (!cached?.user && !S.me && !signedIn) return showLogin();
  localStorage.removeItem('msout');
  markSeen();
  if (cached?.user && !cached.user.must_change_password) {
    Object.assign(S, { me: cached.user, perms: cached.perms || [], bank: cached.bank, autoConfirm: !!cached.autoConfirm, school: cached.school || S.school });
    renderShell(); route();
  }
  let r;
  try {
    r = await loadMe();
  } catch (e) {
    if (cached?.user) { if (e.status === 0 || e.status === 504) { poll(); return; } } // offline: keep working from cache
    const box = document.createElement('div'); app.replaceChildren(box);
    app.innerHTML = String(html`<div class="empty" style="padding-top:120px">${icon('alert')}<b>Can't reach Marvel SMS</b><span class="small">${e.message}. Check your connection.</span><br><br><button class="btn primary" id="reload">Retry</button></div>`);
    document.getElementById('reload').onclick = () => location.reload();
    return;
  }
  if (!S.me) { forgetSession(); return showLogin(cached?.user ? TIMEOUT_MSG : '', r); }
  if (S.me.must_change_password) { saveMe(); return changePasswordView(app, { forced: true, onDone: () => boot({ signedIn: true }) }); }
  const sameUser = cached?.user?.id === S.me.id && cached?.user?.role === S.me.role && JSON.stringify(cached.perms) === JSON.stringify(S.perms);
  saveMe();
  if (!sameUser || !document.getElementById('view')) { renderShell(); route(); }
  else refreshAvatar();
  poll();
  outbox.flush();
}
// ───── Automatic sign-out ─────
// Leaving the app (closing it or switching away) for AWAY_MS, or leaving it open untouched for IDLE_OUT_MS, signs the
// person out. The short allowance lets someone switch to their bank app or camera and come back. The server enforces
// its own limit too (SESSION_IDLE_MIN in server/auth.js), so a copied or forgotten session dies by itself.
const AWAY_MS = 5 * 60_000, IDLE_OUT_MS = 15 * 60_000;
const TIMEOUT_MSG = 'You were signed out to keep your account safe. Please sign in again.';
const stamp = (k) => Number(localStorage.getItem(k)) || 0;
const awayTooLong = () => Date.now() - stamp('msseen') > AWAY_MS;
const idleFor = () => Date.now() - Math.max(S.lastActive, stamp('msact')); // shared by all open tabs
function markSeen() { localStorage.setItem('msseen', Date.now()); }
/** Remove everything about the signed-in person from this device. */
function forgetSession() {
  clearTimeout(pollTimer);
  S.me = null; S.perms = []; S.bank = null; S.unread = 0; S.approvals = 0;
  localStorage.removeItem('msme');
  localStorage.setItem('msout', '1'); // a leftover cookie must not sign them back in
  invalidate();
  if (window.caches) caches.delete('marvel-api').catch(() => {});
  document.querySelectorAll('.overlay, .tour').forEach((e) => e.remove());
  document.body.style.overflow = '';
  import('./assistant.js').then((m) => m.unmountAssistant()).catch(() => {});
}
function showLogin(msg = '', info = null) {
  const draw = (maintenance) => loginView(app, { school: S.school, maintenance, onDone: () => boot({ signedIn: true }) });
  draw(info?.maintenance);
  if (msg) toast(msg);
  if (info) return;
  // Check in the background: maintenance notice, or a session that is still good.
  api('/auth/me', { quiet: true, fresh: true }).then((r) => {
    const untouched = !S.me && app.querySelector('#lg-user') && !app.querySelector('#lg-user').value && !app.querySelector('#lg-pass').value && !document.querySelector('.overlay');
    if (r.school) S.school = r.school;
    if (!untouched) return;
    if (r.user && !localStorage.getItem('msout')) return boot({ signedIn: true });
    if (r.maintenance?.on) draw(r.maintenance);
  }).catch(() => {});
}
function autoSignOut() {
  if (!S.me) return;
  location.hash = '/';
  forgetSession(); // phone alerts stay on: staff still need spot checks and approvals
  post('/auth/logout', {}, { quiet: true, noQueue: true }).catch(() => {});
  showLogin(TIMEOUT_MSG, {});
}
let warned = false;
function sessionTick() {
  if (!S.me || document.visibilityState !== 'visible') return;
  if (awayTooLong() || idleFor() > IDLE_OUT_MS) return autoSignOut();
  markSeen();
  if (idleFor() > IDLE_OUT_MS - 60_000) { if (!warned) toast('Still there? You will be signed out in 1 minute. Tap anywhere to stay.'); warned = true; } else warned = false;
}
setInterval(sessionTick, 10_000);
addEventListener('pagehide', () => { if (S.me && !awayTooLong()) markSeen(); });

export async function logout() {
  await import('./push.js').then((m) => m.dropPushOnSignOut()).catch(() => {}); // a shared phone stops getting this person's alerts
  await post('/auth/logout').catch(() => {});
  await import('./assistant.js').then((m) => m.unmountAssistant()).catch(() => {});
  location.hash = '/';
  forgetSession();
  showLogin('', {});
}

// Live updates. Staff screens ask "anything new?" every few seconds while the app is open and in use, so new
// applications, approvals and alerts show within seconds; students check every minute. Idle or hidden tabs back off
// (saves data on 2G and lets the database sleep), and a phone push makes any open screen check at once.
const FAST_MS = 10_000, SLOW_MS = 60_000, IDLE_MS = 10 * 60_000;
let pollTimer, lastPulse = null, polling = false;
const markActive = () => {
  const now = Date.now(), wasIdle = now - S.lastActive > IDLE_MS;
  if (S.me && idleFor() > IDLE_OUT_MS) return autoSignOut(); // the phone slept: the tap that wakes it doesn't count
  S.lastActive = now;
  if (now - stamp('msact') > 5000) localStorage.setItem('msact', now);
  if (wasIdle) poll();
};
['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach((ev) => addEventListener(ev, markActive, { passive: true, capture: true }));
const LIVE_PAGES = /^\/(|enquiries|approvals|inbox|oversight|payments|students)$/;
/** Redraw the current page with fresh data, unless that would disturb someone mid-task. */
function liveRefresh() {
  invalidate();
  const { path } = currentPath();
  const busy = document.querySelector('.overlay, .tour') || document.activeElement?.closest?.('#view input, #view textarea, #view select');
  if (LIVE_PAGES.test(path) && !busy) route();
}
async function poll() {
  clearTimeout(pollTimer);
  if (!S.me) return;
  if (document.visibilityState === 'visible' && navigator.onLine && !polling) {
    polling = true;
    try {
      const p = await get('/pulse', { fresh: true });
      const prev = lastPulse;
      lastPulse = p;
      S.unread = p.unread;
      if (p.approvals != null) S.approvals = p.approvals;
      updateBadges();
      // An attendance spot check is open: ask now (unless another window is open; the next check will ask).
      if (p.presence && !document.querySelector('.overlay, .tour')) import('./geo.js').then((m) => m.presencePrompt(p.presence));
      if (prev && (p.latest !== prev.latest || p.approvals !== prev.approvals || p.enquiries !== prev.enquiries)) {
        if (p.latest > prev.latest && p.latest_title) toast(p.latest_title);
        liveRefresh();
      }
    } catch { /* offline or signed out: try again later */ }
    polling = false;
  }
  const fast = S.me && S.me.role !== 'student' && Date.now() - S.lastActive < IDLE_MS;
  pollTimer = setTimeout(poll, fast ? FAST_MS : SLOW_MS);
}
export const refreshBadges = poll;

window.addEventListener('hashchange', route);
window.addEventListener('popstate', () => { if (location.pathname.startsWith('/verify')) boot(); });
window.addEventListener('auth:lost', () => { if (S.me) { forgetSession(); showLogin('Your session ended. Please sign in again.', {}); } });
window.addEventListener('auth:must-change', () => { if (S.me) boot({ signedIn: true }); });
window.addEventListener('app:maintenance', (e) => { if (S.me && S.me.role !== 'developer') { S.me = null; app.innerHTML = String(html`<div class="empty" style="padding-top:120px">${icon('tool')}<b>Under maintenance</b><span class="small">${e.detail}</span></div>`); } });
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') { if (S.me && !awayTooLong()) markSeen(); return; } sessionTick(); poll(); });

// ───── Offline indicator ─────
function netStatus() {
  let bar = document.querySelector('.offline-bar');
  if (!navigator.onLine) {
    if (!bar) { bar = document.createElement('div'); bar.className = 'offline-bar'; bar.setAttribute('role', 'status'); bar.innerHTML = String(html`${icon('wifioff', 'sm')} Offline · changes sync when you reconnect`); document.body.append(bar); }
    document.body.classList.add('is-offline');
  } else if (bar) { bar.remove(); document.body.classList.remove('is-offline'); toast('Back online', 'ok'); invalidate(); outbox.flush().then(() => route()); }
}
window.addEventListener('online', netStatus);
window.addEventListener('offline', netStatus);

// ───── PWA ─────
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; window.dispatchEvent(new CustomEvent('app:installable')); });
if ('serviceWorker' in navigator) {
  // A tapped phone notification asks an already-open window to show its page.
  navigator.serviceWorker.addEventListener('message', (e) => {
    const u = e.data?.type === 'open' && typeof e.data.url === 'string' ? new URL(e.data.url) : null;
    if (u && u.origin === location.origin && u.hash.startsWith('#/')) location.hash = u.hash.slice(1);
    if (e.data?.type === 'pulse') poll(); // a push just arrived: check for news now
  });
  // A new deploy installs a new service worker. When it takes over, switch this tab to the new code: at once if the
  // tab is in the background, otherwise on the next page change so nobody loses what they are typing.
  let updateReady = false;
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; } // first install took control: not an update
    if (updateReady) return;
    updateReady = true;
    if (document.visibilityState === 'hidden') return location.reload();
    toast('A new version of the app is ready. It will load when you change page.', 'ok');
  });
  window.addEventListener('hashchange', () => { if (updateReady) location.reload(); }, true);
  document.addEventListener('visibilitychange', () => { if (updateReady && document.visibilityState === 'hidden') location.reload(); });
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => { setInterval(() => reg.update().catch(() => {}), 30 * 60_000); })
    .catch(() => {}));
}

boot();
netStatus();
