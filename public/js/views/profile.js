import { html, raw, icon, put, post, field, acts, forms, toast, initials, confirmBox, modal, avatar, AVATAR_ICONS, AVATAR_COLORS } from '../core.js';
import { S, can, installInfo } from '../state.js';
import { applyTheme, logout, refreshAvatar } from '../app.js';

export async function profile(ctx) {
  const me = S.me;
  const theme = localStorage.getItem('theme') || 'system';
  const inst = installInfo();
  const standalone = inst.standalone;
  ctx.el.innerHTML = String(html`<div class="stack" style="max-width:680px">
    <div class="card row wrap" style="gap:16px">
      <button class="avatar-edit" data-act="avatar" aria-label="Change profile picture">${avatar(me, 'xl')}<span class="avatar-cam">${icon('camera', 'sm')}</span></button>
      <div class="grow"><h1 style="font-size:20px">${me.full_name}</h1>
      <div class="small muted">${me.role_label} · @${me.username}${me.student ? ' · ' + me.student.student_code : ''}</div>
      <div class="row wrap" style="gap:8px;margin-top:10px"><button class="btn sm" data-act="avatar">${icon('camera', 'sm')} Change picture</button><button class="btn sm" data-act="logout">${icon('logout', 'sm')} Sign out</button></div></div></div>
    ${me.student ? html`<div class="callout small">${icon('award')}<div>Your certificate name: <b>${me.student.certificate_name}</b>. If it's spelt wrong, tell the office before your certificate is approved.</div></div>` : ''}
    <form class="card form" data-form="profile"><h3>Contact details</h3>
      <div class="two">${field('Phone', 'phone', { type: 'tel', value: me.phone })}${field('Email', 'email', { type: 'email', value: me.email })}</div>
      <div id="emailpw" class="hide">${field('Current password', 'current', { type: 'password', required: true, hint: 'Needed to change your email address, because password reset links are sent there.', attrs: 'autocomplete="current-password" disabled' })}</div>
      <button class="btn" type="submit">Save</button></form>
    <div class="card stack"><h3>Appearance</h3><div class="seg">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => html`<button data-act="theme" data-t="${k}" class="${theme === k ? 'on' : ''}">${l}</button>`)}</div></div>
    <div class="card stack"><h3>App</h3>
      ${standalone ? html`<p class="small muted">${icon('check2', 'sm')} Installed as an app on this device.</p>`
        : S.installEvt ? html`<button class="btn primary" data-act="install">${icon('install')} Install Marvel SMS on this device</button>`
        : inst.ios && inst.inApp ? html`<p class="small muted">To install on iPhone, open this page in <b>Safari</b> first, then tap Share ${icon('share', 'sm')} → <b>Add to Home Screen</b>.</p>`
        : inst.ios ? html`<p class="small muted">To install on iPhone or iPad: tap the <b>Share</b> button ${icon('share', 'sm')} (on newer iOS it is under <b>•••</b>), choose <b>Add to Home Screen</b>, then tap <b>Add</b>.</p>`
        : html`<p class="small muted">To install: in Chrome, open the three-dot menu and choose <b>Install app</b> / <b>Add to Home screen</b>. On iPhone, tap Share, then <b>Add to Home Screen</b>.</p>`}
      <div><button class="btn sm" data-act="tour">${icon('signpost', 'sm')} Take the tour again</button></div></div>
    <div class="card stack" id="pushcard"><h3>Phone notifications</h3><p class="small muted">Checking this device…</p></div>
    <div class="card stack"><h3>Password and security</h3>
      <div class="row wrap"><button class="btn" data-act="pwopen" aria-expanded="false" aria-controls="pwform">${icon('lock', 'sm')} Change password</button><button class="btn danger" data-act="logoutall">Sign out of all devices</button></div>
    <form class="form hide" id="pwform" data-form="pw">
      ${field('Current password', 'current', { type: 'password', required: true, attrs: 'autocomplete="current-password"' })}
      <div class="two">${field('New password', 'next', { type: 'password', required: true, attrs: 'autocomplete="new-password" minlength="8"' })}${field('Confirm', 'confirm', { type: 'password', required: true, attrs: 'autocomplete="new-password"' })}</div>
      <p class="small muted">Changing your password signs you out on all other devices.</p><button class="btn primary" type="submit">Update password</button></form></div>
  </div>`);
  forms(ctx.el, {
    profile: async (d) => {
      const { current, ...details } = d;
      // With a password in it, the change is never kept on the phone to be sent later.
      await put('/auth/profile', d, current ? { noQueue: true } : undefined);
      Object.assign(S.me, details); toast('Saved', 'ok'); ctx.reload();
    },
    pw: async (d, f) => {
      if (d.next !== d.confirm) throw new Error('New passwords do not match');
      await post('/auth/change-password', { current: d.current, next: d.next });
      showPwForm(false); toast('Password changed', 'ok');
    },
  });
  const showPwForm = (on) => {
    const f = ctx.el.querySelector('#pwform');
    f.reset(); f.classList.toggle('hide', !on);
    ctx.el.querySelector('[data-act=pwopen]').setAttribute('aria-expanded', String(on));
    if (on) f.elements.current.focus();
  };
  // The password box appears only when the email address is different (a disabled box is neither required nor sent).
  const contact = ctx.el.querySelector('[data-form=profile]');
  const askPassword = () => {
    const changed = contact.elements.email.value.trim() !== (me.email || '');
    contact.querySelector('#emailpw').classList.toggle('hide', !changed);
    contact.elements.current.disabled = !changed;
    if (!changed) contact.elements.current.value = '';
  };
  contact.elements.email.addEventListener('input', askPassword);
  contact.elements.email.addEventListener('change', askPassword);
  // Phone notifications: state depends on the device, so it is filled in after the page draws.
  const PUSH_TEXT = {
    'off-server': 'Phone notifications are not available yet. The school is still setting them up.',
    'needs-install': 'On iPhone and iPad, add this app to your Home Screen first (see above), open it from there, then turn notifications on here.',
    unsupported: 'This browser can\u2019t show notifications. Try Chrome on Android, or the installed app on iPhone.',
    blocked: 'Notifications are blocked for this site. Allow them in your browser or phone settings, then come back here.',
  };
  const paintPush = async () => {
    const box = ctx.el.querySelector('#pushcard');
    if (!box) return;
    const { pushStatus } = await import('../push.js');
    const st = await pushStatus();
    if (!box.isConnected) return;
    box.innerHTML = String(html`<h3>Phone notifications</h3>
      ${st === 'on' ? html`<p class="small muted">${icon('check2', 'sm')} On for this device. Lesson reminders, payment confirmations and school updates will pop up on your phone.</p>
          <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn sm" data-act="pushtest">${icon('send', 'sm')} Send a test</button><button class="btn sm ghost" data-act="pushoff">Turn off</button></div>`
        : st === 'off' ? html`<p class="small muted">Get lesson reminders, payment confirmations and school updates on this phone, even when the app is closed.</p>
          <div><button class="btn sm primary" data-act="pushon">${icon('bell', 'sm')} Turn on notifications</button></div>`
        : html`<p class="small muted">${PUSH_TEXT[st]}</p>`}`);
  };
  paintPush();

  acts(ctx.el, {
    pushon: async (t) => { t.disabled = true; try { const m = await import('../push.js'); await m.enablePush(); toast('Notifications turned on', 'ok'); } catch (e) { toast(e.message, 'bad'); } paintPush(); },
    pushoff: async () => { const m = await import('../push.js'); await m.disablePush(); toast('Notifications turned off'); paintPush(); },
    pushtest: async (t) => { t.disabled = true; try { const m = await import('../push.js'); await m.testPush(); toast('Test sent. It should appear in a few seconds.', 'ok'); } finally { t.disabled = false; } },
    tour: () => { location.hash = '/'; import('../tour.js').then((m) => setTimeout(() => m.startTour({ force: true }), 700)); },
    avatar: async () => { if (await avatarPicker()) ctx.reload(); },
    theme: (t) => { localStorage.setItem('theme', t.dataset.t); applyTheme(); ctx.reload(); },
    install: async () => { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; ctx.reload(); },
    pwopen: (t) => showPwForm(t.getAttribute('aria-expanded') !== 'true'),
    logout: () => logout(),
    logoutall: async () => { if (await confirmBox('Sign out everywhere?', 'You will be signed out on every phone and computer, including this one.')) { await post('/auth/logout-all'); logout(); } },
  });
}


/** Choose a profile picture: upload a photo (pan + zoom to crop) or pick a preset avatar. */
async function avatarPicker() {
  const cur = S.me.avatar || '';
  const pm = /^preset:([a-z]+):(#[0-9a-f]{6})$/.exec(cur);
  let ic = pm?.[1] || 'car', col = pm?.[2] || AVATAR_COLORS[0];
  let crop = null; // { img, scale, x, y }
  const grid = () => html`<div class="avatar-grid">${AVATAR_ICONS.map((k) => html`<button type="button" data-act="ic" data-k="${k}" class="${k === ic ? 'on' : ''}" aria-label="${k}" aria-pressed="${k === ic}">${avatar({ avatar: `preset:${k}:${col}` })}</button>`)}</div>`;
  return modal({
    title: 'Profile picture', submit: 'Save',
    body: html`<div class="stack">
      <div class="seg" role="tablist"><button type="button" data-act="tab" data-t="photo" class="on" role="tab">${icon('camera', 'sm')} Photo</button><button type="button" data-act="tab" data-t="preset" role="tab">${icon('smile', 'sm')} Avatar</button></div>
      <div data-pane="photo" class="stack">
        <div class="crop" id="crop"><div class="empty" style="padding-top:38%">${icon('image')}<span class="small">Choose a photo</span></div></div>
        <input type="range" id="zoom" min="1" max="4" step="0.01" value="1" aria-label="Zoom" disabled>
        <label class="btn block">${icon('upload')} Choose photo<input type="file" accept="image/*" hidden id="pickphoto"></label>
        <label class="btn block ghost">${icon('camera')} Take a selfie<input type="file" accept="image/*" capture="user" hidden id="selfie"></label>
        <p class="tiny muted">Drag to position, use the slider to zoom. Photos are resized to a small square before upload.</p>
      </div>
      <div data-pane="preset" class="stack hide">
        <div id="presetgrid">${grid()}</div>
        <div class="swatches" role="radiogroup" aria-label="Colour">${AVATAR_COLORS.map((c) => html`<button type="button" data-act="col" data-c="${c}" style="background:${c}" class="${c === col ? 'on' : ''}" aria-label="Colour ${c}"></button>`)}</div>
      </div>
      ${cur ? html`<button type="button" class="btn ghost danger sm" data-act="clear">${icon('trash', 'sm')} Remove picture (use initials)</button>` : ''}
    </div>`,
    acts: {
      tab: (t, _e, _c, ov) => { ov.querySelectorAll('[data-act=tab]').forEach((b) => b.classList.toggle('on', b === t)); ov.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hide', p.dataset.pane !== t.dataset.t)); ov.dataset.mode = t.dataset.t; },
      ic: (t, _e, _c, ov) => { ic = t.dataset.k; ov.querySelector('#presetgrid').innerHTML = String(grid()); },
      col: (t, _e, _c, ov) => { col = t.dataset.c; ov.querySelectorAll('[data-act=col]').forEach((b) => b.classList.toggle('on', b === t)); ov.querySelector('#presetgrid').innerHTML = String(grid()); },
      clear: async (_t, _e, close) => { const r = await put('/auth/avatar', {}, { noQueue: true }); S.me.avatar = r.avatar; refreshAvatar(); toast('Picture removed', 'ok'); close(true); },
    },
    onOpen: (ov) => {
      ov.dataset.mode = 'photo';
      const box = ov.querySelector('#crop'), zoom = ov.querySelector('#zoom');
      const place = () => { if (!crop) return; const im = box.querySelector('img'); im.style.transform = `translate(${crop.x}px, ${crop.y}px) scale(${crop.scale})`; };
      const clampPos = () => { const S0 = box.clientWidth, w = crop.img.width * crop.scale, h = crop.img.height * crop.scale; crop.x = Math.min(0, Math.max(S0 - w, crop.x)); crop.y = Math.min(0, Math.max(S0 - h, crop.y)); };
      const load = (f) => {
        if (!f) return;
        const img = new Image();
        img.onload = () => {
          const S0 = box.clientWidth, base = S0 / Math.min(img.width, img.height);
          crop = { img, base, scale: base, x: (S0 - img.width * base) / 2, y: (S0 - img.height * base) / 2 };
          box.innerHTML = ''; img.draggable = false; box.append(img); zoom.disabled = false; zoom.value = 1; place();
        };
        img.onerror = () => toast('Could not read that image', 'bad');
        img.src = URL.createObjectURL(f);
      };
      ov.querySelector('#pickphoto').onchange = (e) => load(e.target.files[0]);
      ov.querySelector('#selfie').onchange = (e) => load(e.target.files[0]);
      zoom.oninput = () => { if (!crop) return; const S0 = box.clientWidth / 2, old = crop.scale; crop.scale = crop.base * Number(zoom.value); crop.x = S0 - ((S0 - crop.x) * crop.scale) / old; crop.y = S0 - ((S0 - crop.y) * crop.scale) / old; clampPos(); place(); };
      let d = null;
      box.addEventListener('pointerdown', (e) => { if (!crop) return; d = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: crop.x, y: crop.y }; box.setPointerCapture(e.pointerId); });
      box.addEventListener('pointermove', (e) => { if (!d || e.pointerId !== d.id) return; crop.x = d.x + e.clientX - d.sx; crop.y = d.y + e.clientY - d.sy; clampPos(); place(); });
      box.addEventListener('pointerup', () => (d = null));
      ov._crop = () => crop && { ...crop, size: box.clientWidth };
    },
    onSubmit: async (_d, form, close) => {
      const ov = form.closest('.overlay');
      let r;
      if (ov.dataset.mode === 'preset') {
        r = await put('/auth/avatar', { preset: `preset:${ic}:${col}` }, { noQueue: true });
      } else {
        const c = ov._crop();
        if (!c) throw new Error('Choose a photo first, or pick an avatar');
        const out = document.createElement('canvas'); out.width = out.height = 256;
        const k = 256 / c.size;
        out.getContext('2d').drawImage(c.img, c.x * k, c.y * k, c.img.width * c.scale * k, c.img.height * c.scale * k);
        const data = out.toDataURL('image/jpeg', 0.86);
        const up = await post('/uploads', { data, purpose: 'avatar' }, { noQueue: true });
        r = await put('/auth/avatar', { upload_id: up.id }, { noQueue: true });
      }
      S.me.avatar = r.avatar; refreshAvatar(); toast('Profile picture updated', 'ok'); close(true);
    },
  });
}
