// The assistant: a chat button on every screen. It answers questions about the app, looks things up and
// does things for the signed-in person with their own permissions. Changes wait for "Do it"; phone
// features (notifications, clock-in with location, sign-out) run here when the person taps the button.
import { html, raw, esc, icon, get, post, toast } from './core.js';
import { S } from './state.js';

let status = null;
let chat = { id: null, items: [], waiting: false };
let open = false;
let busy = false;
const decisions = {};

const SUGGEST = {
  student: ['How much do I still owe?', 'When is my next lesson?', 'Turn on notifications', 'How do I pay in instalments?'],
  instructor: ['What lessons do I have today?', 'Clock me in', 'How do I mark a lesson done?', 'Turn on notifications'],
  receptionist: ['Show pending registrations', 'Clock me in', 'I need an enrolment link', 'How do I confirm a payment?'],
  admin: ['Who still owes money?', 'Schedule a lesson', 'I need an enrolment link', 'Turn on notifications'],
  ceo: ["How are we doing this month?", 'I need an enrolment link', 'Who can give discounts?', 'Turn on notifications'],
  developer: ['Any server errors today?', 'Clear sign-in lockouts', 'How do I edit a record?', 'Turn on notifications'],
};

/** Simple, safe formatting: escape everything, then bold, code, links and bullet lines. */
function fmt(text) {
  const urls = [];
  let s = esc(text)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, t, u) => { urls.push(u); return `<a href="${u}" target="_blank" rel="noopener">${t}</a>`; })
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_m, pre, u) => { urls.push(u); return `${pre}<a href="${u}" target="_blank" rel="noopener">${u}</a>`; })
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  // Lines starting with "- " or "1." become list items; other lines keep their breaks.
  const out = [];
  let list = null;
  for (const l of s.split('\n')) {
    const m = /^\s*(?:[-•*]|(\d+)[.)])\s+(.*)$/.exec(l);
    if (m) {
      const tag = m[1] ? 'ol' : 'ul';
      if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${m[2]}</li>`);
    } else {
      if (list) { out.push(`</${list}>`); list = null; }
      out.push(l + '<br>');
    }
  }
  if (list) out.push(`</${list}>`);
  s = out.join('').replace(/(<br>)+$/, '');
  return { body: s, urls: [...new Set(urls)] };
}

const STATE = { done: ['ok', 'Done'], declined: ['', 'Not done'], failed: ['bad', "Didn't work"], stopped: ['', 'Not done'] };
function itemHtml(it) {
  if (it.who === 'me') return html`<div class="as-msg me">${it.text}</div>`;
  if (it.who === 'choices') return html`<div class="as-sugg">${it.options.map((o) => html`<button class="chip" data-act="aspick" data-intent="${o.intent}" data-label="${o.label}" data-phrase="${it.phrase || ''}">${o.label}</button>`)}</div>`;
  if (it.who === 'step') return html`<div class="as-step">${icon(it.text.startsWith('Opened') ? 'arrowright' : 'search', 'sm')} ${it.text}</div>`;
  if (it.who === 'ai') {
    const f = fmt(it.text);
    return html`<div class="as-msg ai">${raw(f.body)}${f.urls.filter((u) => u.includes('/enrol/')).map((u) => html`<div><button class="btn xs" data-act="ascopy" data-url="${u}">${icon('copy', 'sm')} Copy link</button></div>`)}</div>`;
  }
  // An action card.
  const waiting = it.state === 'waiting' && !decisions[it.id];
  const st = STATE[it.state];
  return html`<div class="as-card ${it.state}">
    <div class="row" style="gap:8px;align-items:flex-start">${icon(it.kind === 'tap' ? 'phone' : 'zap', 'sm')}<div class="grow"><b>${it.summary || 'Action'}</b>
      ${it.detail ? html`<div class="tiny muted" style="font-family:ui-monospace,Consolas,monospace">${it.detail}</div>` : ''}
      ${it.note ? html`<div class="small" style="color:var(--bad)">${it.note}</div>` : ''}</div>
      ${!waiting && st ? html`<span class="badge ${st[0]}">${st[1]}</span>` : ''}${decisions[it.id] && it.state === 'waiting' ? html`<span class="badge">…</span>` : ''}</div>
    ${waiting ? html`<div class="row" style="gap:8px;margin-top:8px"><button class="btn sm primary" data-act="asyes" data-id="${it.id}">${it.kind === 'tap' ? it.summary : 'Do it'}</button><button class="btn sm ghost" data-act="asno" data-id="${it.id}">Not now</button></div>` : ''}
  </div>`;
}

function paint() {
  const root = document.getElementById('as-root');
  if (!root) return;
  root.innerHTML = String(html`
    <button class="as-fab ${open ? 'hide' : ''}" data-act="astoggle" aria-label="Open the assistant" title="Assistant">${icon('sparkles')}</button>
    ${open ? html`<section class="as-panel" role="dialog" aria-label="Assistant">
      <header class="as-head"><div class="row" style="gap:8px">${icon('sparkles', 'sm')}<div><b>Assistant</b>${status?.engine === 'local' ? html`<div class="tiny muted">Built in · learns privately from you</div>` : ''}</div></div>
        <div class="row" style="gap:4px"><button class="iconbtn" data-act="asnew" aria-label="New conversation" title="New conversation">${icon('plus', 'sm')}</button>
        <button class="iconbtn" data-act="astoggle" aria-label="Close the assistant">${icon('x', 'sm')}</button></div></header>
      <div class="as-body" id="as-body" aria-live="polite">
        ${!status?.available ? html`<div class="as-msg ai">The assistant is switched off.</div>`
          : !chat.items.length ? html`<div class="as-msg ai">Hi ${S.me.full_name.split(' ')[0]}! Ask me how to do anything in the app, or ask me to do it for you. I'll always show you a change before it happens.</div>
          <div class="as-sugg">${status?.suggest?.length
            ? status.suggest.map((o) => html`<button class="chip" data-act="aspick" data-intent="${o.intent}" data-label="${o.label}" data-phrase="">${o.label}</button>`)
            : (SUGGEST[S.me.role] || SUGGEST.student).map((q) => html`<button class="chip" data-act="asask" data-q="${q}">${q}</button>`)}</div>` : ''}
        ${chat.items.map(itemHtml)}
        ${busy ? html`<div class="as-msg ai as-typing"><span></span><span></span><span></span></div>` : ''}
      </div>
      <form class="as-foot" data-asform><textarea class="input" name="text" rows="1" maxlength="2000" placeholder="${chat.waiting ? 'Tap a button above, or type something else…' : 'Ask or tell me what to do…'}" aria-label="Message" ${busy || !status?.available ? 'disabled' : ''}></textarea>
        <button class="btn primary" type="submit" aria-label="Send" ${busy || !status?.available ? 'disabled' : ''}>${icon('send', 'sm')}</button></form>
    </section>` : ''}`);
  const body = root.querySelector('#as-body');
  if (body) body.scrollTop = body.scrollHeight;
  const ta = root.querySelector('textarea');
  if (ta && !busy) {
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); root.querySelector('[data-asform]').requestSubmit(); } };
    ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; };
    if (open) ta.focus({ preventScroll: true });
  }
}

/** Runs whatever the server says should happen on this screen, then follows up if the turn ran long. */
async function after(r) {
  chat = r;
  for (const a of r.actions || []) await runAuto(a);
  if (r.state === 'working') { paint(); return after(await post(`/assistant/chat/${r.id}/continue`, {}, { noQueue: true })); }
}
async function runAuto(a) {
  if (a.type === 'open') { location.hash = '#' + a.path; if (innerWidth < 720) { open = false; } return; }
  if (a.feature === 'theme_dark' || a.feature === 'theme_light') { localStorage.setItem('theme', a.feature === 'theme_dark' ? 'dark' : 'light'); (await import('./app.js')).applyTheme(); return; }
  if (a.feature === 'start_tour') { open = false; (await import('./tour.js')).startTour({ force: true }); }
}
async function send(text, extra = {}) {
  if (busy || !text.trim()) return;
  busy = true;
  chat.items = [...chat.items, { who: 'me', text }];
  paint();
  try { await after(await post('/assistant/chat', { text, chat_id: chat.id, ...extra }, { noQueue: true })); }
  catch (e) { toast(e.message, 'bad'); chat.items = chat.items.slice(0, -1); }
  finally { busy = false; paint(); refreshStatus(); }
}
/** Phone features run here, on the person's tap. Returns what happened, in words for the assistant. */
async function runFeature(feature) {
  try {
    if (feature === 'notifications_on') { await (await import('./push.js')).enablePush(); return { ok: true, result: 'Phone notifications are now on for this device.' }; }
    if (feature === 'notifications_off') { await (await import('./push.js')).disablePush(); return { ok: true, result: 'Phone notifications are now off for this device.' }; }
    if (feature === 'clock_in' || feature === 'clock_out') {
      const { locate } = await import('./geo.js');
      let loc = {}; try { loc = await locate(); } catch { /* the server decides whether location is required */ }
      const r = await post(`/attendance/${feature === 'clock_in' ? 'clock-in' : 'clock-out'}`, loc, { noQueue: true });
      return { ok: true, result: feature === 'clock_in' ? `Clocked in${r.late ? ' (late)' : ''}.` : 'Clocked out.' };
    }
    if (feature === 'install_app') {
      if (!S.installEvt) return { ok: false, result: "This browser can't install from here. On iPhone: Share → Add to Home Screen. On Android: the browser menu → Install app." };
      S.installEvt.prompt(); const c = await S.installEvt.userChoice; S.installEvt = null;
      return { ok: c.outcome === 'accepted', result: c.outcome === 'accepted' ? 'The app was installed.' : 'The person cancelled the install.' };
    }
    if (feature === 'sign_out') return { ok: true, result: 'Signing out now.', after: async () => (await import('./app.js')).logout() };
  } catch (e) { return { ok: false, result: e.message }; }
  return { ok: false, result: 'Unknown feature.' };
}
async function decide(itemId, approve) {
  const it = chat.items.find((x) => x.id === itemId);
  if (!it || busy) return;
  let d = { approve };
  let later = null;
  if (approve && it.kind === 'tap') { const r = await runFeature(it.feature); d = { approve: true, ok: r.ok, result: r.result }; later = r.after; if (!r.ok) toast(r.result, 'bad'); }
  decisions[itemId] = d;
  const waiting = chat.items.filter((x) => x.who === 'action' && x.state === 'waiting');
  if (waiting.some((x) => !decisions[x.id])) return paint(); // wait until every card has an answer
  const body = Object.fromEntries(waiting.map((x) => [x.id, decisions[x.id]]));
  busy = true; paint();
  try { await after(await post(`/assistant/chat/${chat.id}/decide`, { decisions: body }, { noQueue: true })); }
  catch (e) { toast(e.message, 'bad'); }
  finally { busy = false; paint(); }
  if (later) await later();
}

async function refreshStatus() { try { status = await get('/assistant/status', { fresh: true, quiet: true }); } catch { /* offline */ } }
async function openPanel() {
  open = true; paint();
  await refreshStatus();
  if (status?.available && chat.id === null) {
    try { const c = await get('/assistant/chat', { fresh: true }); if (chat.id === null) chat = c; } catch { /* offline */ } // a tap on "new" meanwhile wins
  }
  paint();
}

/** Called after the app shell is drawn. Adds the button (once per shell). */
export function mountAssistant() {
  if (!S.me || S.me.must_change_password) return;
  let root = document.getElementById('as-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'as-root';
    document.body.appendChild(root);
    root.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-act]');
      if (!t) return;
      const a = t.dataset.act;
      if (a === 'astoggle') return open ? ((open = false), paint()) : openPanel();
      if (a === 'asnew') { if (busy) return; chat = await post('/assistant/chat/new', {}, { noQueue: true }); return paint(); }
      if (a === 'asask') return send(t.dataset.q);
      // An option the built-in assistant offered: it learns that the person's words meant this.
      if (a === 'aspick') return send(t.dataset.label, { pick: t.dataset.intent, phrase: t.dataset.phrase || t.dataset.label });
      if (a === 'asyes') return decide(t.dataset.id, true);
      if (a === 'asno') return decide(t.dataset.id, false);
      if (a === 'ascopy') { await navigator.clipboard?.writeText(t.dataset.url); toast('Link copied', 'ok'); }
    });
    root.addEventListener('submit', (e) => {
      if (!e.target.matches('[data-asform]')) return;
      e.preventDefault();
      const ta = e.target.querySelector('textarea');
      const text = ta.value; ta.value = '';
      send(text);
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { open = false; paint(); } });
  }
  paint();
}
/** Signed out: forget everything. */
export function unmountAssistant() {
  chat = { id: null, items: [], waiting: false }; status = null; open = false;
  document.getElementById('as-root')?.remove();
}
