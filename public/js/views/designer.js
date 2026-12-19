// Certificate designer (CEO / developer). Upload the design artwork as the background, then drag the
// name, number, date, QR code and signature into place. Each save is a new version; issued
// certificates keep the version they were made with.
import { html, raw, icon, get, post, field, acts, toast, empty, uploadFile, dateShort, confirmBox, esc } from '../core.js';
import { S, can } from '../state.js';

const PH_LABEL = { name: 'Student name', course: 'Course', date: 'Issue date', completed: 'Completion date', certificate_no: 'Certificate No.', student_code: 'Student ID', school: 'School name', signatory: 'Signatory', day: 'Day (19th)', month: 'Month', year: 'Year', instructor: "Student's instructor" };
const SAMPLE = { name: 'Adaeze Chukwuemeka Okafor', course: 'Standard Driving Course', date: '19 December 2026', completed: '18 December 2026', certificate_no: 'MDS/CERT/2026/0001', student_code: 'MDS26-0001', signatory: 'Director', day: '19th', month: 'December', year: '2026', instructor: 'Emeka Obi' };

let fontsLoaded = false;
function loadFonts(fonts) {
  if (fontsLoaded) return;
  fontsLoaded = true;
  const css = Object.entries(fonts).filter(([, f]) => f.file).map(([k, f]) => `@font-face{font-family:"cert-${k}";src:url(/fonts/${f.file}) format("truetype");font-display:swap}`).join('');
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);
}
// Single quotes only: these go inside a style="…" attribute.
const cssFont = (k) => ({ helvetica: 'Helvetica, Arial, sans-serif', 'helvetica-bold': 'Helvetica, Arial, sans-serif', times: "'Times New Roman', Times, serif", 'times-bold': "'Times New Roman', Times, serif", 'times-italic': "'Times New Roman', Times, serif", 'times-bolditalic': "'Times New Roman', Times, serif" }[k] || `'cert-${k}', serif`);
const cssWeight = (k) => (/bold/.test(k) ? 700 : 400);
const cssStyle = (k) => (/italic/.test(k) ? 'italic' : 'normal');
const PAGE_W = { landscape: 841.89, portrait: 595.28 };

export async function designer(ctx) {
  const d = await get('/certificates/templates', { fresh: true });
  if (!ctx.isCurrent()) return;
  loadFonts(d.fonts);
  const active = d.templates.find((t) => t.active);
  const st = {
    name: active ? active.name : 'School certificate',
    bg: active?.background_upload_id || null,
    sig: active?.signature_upload_id || null,
    layout: structuredClone(active?.layout || d.defaults),
    sel: 0, dirty: false,
  };
  const canEdit = can('certificates.design');

  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Certificate design</h1><p>Upload your certificate artwork, then drag each detail into place. Students' certificates are generated from the active design.</p></div>
      <div class="row wrap"><button class="btn" data-act="preview">${icon('eye')} Preview PDF</button>${canEdit ? html`<button class="btn primary" data-act="save">${icon('check')} Save &amp; activate</button>` : ''}</div></div>
    <div class="designer">
      <div class="stack">
        <div class="canvas-wrap"><div class="cert-canvas" id="canvas" role="application" aria-label="Certificate layout. Select an element, then use arrow keys to move it."></div></div>
        <p class="tiny muted">Tip: select an element and use the arrow keys to nudge it (hold Shift for bigger steps). The PDF preview is the exact output.</p>
      </div>
      <aside class="stack">
        <div class="card stack">
          <h3>Artwork</h3>
          ${field('Design name', 'dname', { value: st.name })}
          <div class="row wrap">
            <label class="btn sm">${icon('image')} Background<input type="file" accept="image/png,image/jpeg" hidden data-file="bg"></label>
            <label class="btn sm">${icon('pen')} Signature<input type="file" accept="image/png,image/jpeg" hidden data-file="sig"></label>
            <button class="btn sm ghost" data-act="clearbg">Use school artwork</button>
          </div>
          <p class="tiny muted">Background: a JPG/PNG of the full certificate (A4 ${st.layout.orientation}, about 2480×1754 px). Signature: a PNG with a transparent background works best.</p>
          <div class="seg" id="orient">${['landscape', 'portrait'].map((o) => html`<button data-act="orient" data-o="${o}" class="${st.layout.orientation === o ? 'on' : ''}">${o === 'landscape' ? 'Landscape' : 'Portrait'}</button>`)}</div>
        </div>
        <div class="card stack">
          <div class="row between"><h3>Elements</h3>
            <div class="row"><button class="btn xs" data-act="add" data-t="text">${icon('type', 'sm')} Text</button><button class="btn xs" data-act="add" data-t="line">Line</button><button class="btn xs" data-act="add" data-t="qr">${icon('qr', 'sm')} QR</button><button class="btn xs" data-act="add" data-t="box">Box</button></div></div>
          <div class="el-list" id="ellist"></div>
          <div id="props" class="stack"></div>
        </div>
        <div class="card stack"><h3>Placeholders</h3><p class="tiny muted">Type these inside any text and they are replaced for each student:</p>
          <div class="row wrap">${d.placeholders.map((p) => html`<code class="badge" title="${PH_LABEL[p] || p}">{${p}}</code>`)}</div></div>
        <div class="card stack"><h3>Versions</h3>${d.templates.length ? html`<div class="stack tight">${d.templates.map((t) => html`<div class="row between small"><div><b>${t.name}</b> <span class="muted">v${t.id} · ${dateShort(t.created_at)} · ${t.created_by_name || ''} · used ${t.used}×</span></div>
          ${t.active ? html`<span class="badge ok">Active</span>` : canEdit ? html`<button class="btn xs" data-act="activate" data-id="${t.id}">Use</button>` : ''}</div>`)}</div>` : empty('Using the built-in design', 'Save to create your first version.', 'palette')}
          <button class="btn sm ghost" data-act="reset">${icon('refresh', 'sm')} Start from built-in layout</button></div>
      </aside>
    </div>`);

  const canvas = ctx.el.querySelector('#canvas');
  const elList = ctx.el.querySelector('#ellist');
  const props = ctx.el.querySelector('#props');
  const els = () => st.layout.elements;
  const label = (e) => (e.type === 'text' ? (e.text || 'Text').replace(/\n/g, ' ').slice(0, 40) : { qr: 'QR verification code', signature: 'Signature image', logo: 'School logo', line: 'Line', box: 'Cover box' }[e.type]);

  function draw() {
    const o = st.layout.orientation;
    canvas.style.aspectRatio = o === 'landscape' ? '297 / 210' : '210 / 297';
    canvas.style.backgroundImage = st.bg ? `url(/api/uploads/${st.bg})` : st.layout.frame === 'merit' ? 'url(/certificates/merit.jpg)' : '';
    canvas.classList.toggle('classic', !st.bg && st.layout.frame === 'classic');
    const W = canvas.clientWidth || 800;
    const k = W / PAGE_W[o]; // px per PDF point
    canvas.innerHTML = els().map((e, i) => {
      const left = (w) => (e.type === 'text' ? (e.align === 'center' ? e.x - w / 2 : e.align === 'right' ? e.x - w : e.x) : e.x - w / 2);
      const sel = i === st.sel ? ' sel' : '';
      if (e.type === 'text') {
        let t = e.text.replace(/\{(\w+)\}/g, (m, p) => (p === 'school' ? S.school.name : SAMPLE[p] ?? m));
        if (e.upper) t = t.toUpperCase();
        return `<div class="cert-el${sel}" data-i="${i}" tabindex="-1" style="left:${left(e.w)}%;top:${e.y}%;width:${e.w}%;font-family:${cssFont(e.font)};font-weight:${cssWeight(e.font)};font-style:${cssStyle(e.font)};font-size:${e.size * k}px;color:${e.color};text-align:${e.align};letter-spacing:${(e.spacing || 0) * k}px">${esc(t)}</div>`;
      }
      if (e.type === 'line') return `<div class="cert-el line${sel}" data-i="${i}" style="left:${e.x - e.w / 2}%;top:${e.y}%;width:${e.w}%;border-top:${Math.max(1, (e.thick || 0.8) * k)}px solid ${e.color};height:8px;margin-top:-1px"></div>`;
      if (e.type === 'qr') { const w = e.size; return `<div class="cert-el qr${sel}" data-i="${i}" style="left:${e.x - w / 2}%;top:${e.y}%;width:${w}%;aspect-ratio:1/1"><img src="/certificates/sample-qr.png" alt="QR code"></div>`; }
      if (e.type === 'signature') return `<div class="cert-el box${sel}" data-i="${i}" style="left:${e.x - e.w / 2}%;top:${e.y}%;width:${e.w}%;aspect-ratio:2.2/1">${st.sig ? `<img src="/api/uploads/${st.sig}" alt="">` : 'Signature'}</div>`;
      if (e.type === 'box') return `<div class="cert-el cover${sel}" data-i="${i}" style="left:${e.x - e.w / 2}%;top:${e.y}%;width:${e.w}%;height:${e.h}%;background:${e.color}"></div>`;
      if (e.type === 'logo') return `<div class="cert-el${sel}" data-i="${i}" style="left:${e.x - e.w / 2}%;top:${e.y}%;width:${e.w}%"><img src="/icons/logo-128.jpg" alt=""></div>`;
      return '';
    }).join('');
    elList.innerHTML = els().map((e, i) => `<button data-act="pick" data-i="${i}" class="${i === st.sel ? 'on' : ''}">${esc(label(e))}</button>`).join('');
    drawProps();
  }

  function drawProps() {
    const e = els()[st.sel];
    if (!e) { props.innerHTML = ''; return; }
    const num = (k, l, step = 0.5, min = -10, max = 110) => `<label class="field"><span>${l}</span><input class="input" type="number" step="${step}" min="${min}" max="${max}" data-p="${k}" value="${e[k] ?? ''}"></label>`;
    const fonts = Object.entries(d.fonts).map(([k, f]) => `<option value="${k}" ${e.font === k ? 'selected' : ''}>${esc(f.label)}</option>`).join('');
    props.innerHTML = String(html`<div class="divider"></div>
      ${raw(e.type === 'text' ? `<label class="field"><span>Text</span><textarea class="input" rows="2" data-p="text">${esc(e.text)}</textarea></label>
        <div class="two"><label class="field"><span>Font</span><select class="input" data-p="font">${fonts}</select></label>${num('size', 'Size (pt)', 1, 4, 120)}</div>
        <div class="two"><label class="field"><span>Colour</span><input class="input" type="color" data-p="color" value="${e.color}"></label>
        <label class="field"><span>Align</span><select class="input" data-p="align">${['left', 'center', 'right'].map((a) => `<option ${e.align === a ? 'selected' : ''}>${a}</option>`).join('')}</select></label></div>
        <div class="two">${num('w', 'Box width %', 1, 2, 120)}${num('spacing', 'Letter spacing', 0.5, 0, 20)}</div>
        <label class="check"><input type="checkbox" data-p="upper" ${e.upper ? 'checked' : ''}> UPPERCASE</label>` : '')}
      ${raw(e.type === 'line' ? `<div class="two">${num('w', 'Width %', 1, 1, 120)}<label class="field"><span>Colour</span><input class="input" type="color" data-p="color" value="${e.color}"></label></div>` : '')}
      ${raw(e.type === 'qr' ? num('size', 'Size (% of width)', 0.5, 4, 30) : '')}
      ${raw(e.type === 'box' ? `<div class="two">${num('w', 'Width %', 0.2, 0.5, 120)}${num('h', 'Height %', 0.2, 0.5, 120)}</div><label class="field"><span>Colour</span><input class="input" type="color" data-p="color" value="${e.color}"></label><p class="tiny muted">Paints over part of the artwork, e.g. a sample QR code or a printed year.</p>` : '')}
      ${raw(e.type === 'signature' || e.type === 'logo' ? num('w', 'Width %', 0.5, 3, 60) : '')}
      <div class="two">${raw(num('x', e.type === 'text' && e.align !== 'center' ? `X (${e.align} edge) %` : 'X (centre) %'))}${raw(num('y', 'Y (top) %'))}</div>
      ${e.type !== 'qr' || els().filter((x) => x.type === 'qr').length > 1 ? html`<button class="btn sm danger" data-act="remove">${icon('trash', 'sm')} Remove element</button>` : html`<p class="tiny muted">The QR code lets anyone verify the certificate is genuine.</p>`}`);
  }

  // Edit properties live
  props.addEventListener('input', (ev) => {
    const k = ev.target.dataset.p; if (!k) return;
    const e = els()[st.sel];
    e[k] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.type === 'number' ? Number(ev.target.value) : ev.target.value;
    st.dirty = true;
    const keep = document.activeElement === ev.target ? k : null;
    draw();
    if (keep) { const n = props.querySelector(`[data-p="${keep}"]`); n?.focus(); if (n?.setSelectionRange && n.type !== 'number' && n.type !== 'color') n.setSelectionRange(n.value.length, n.value.length); }
  });

  // Drag to move (pointer events: mouse, touch and pen)
  let drag = null;
  canvas.addEventListener('pointerdown', (ev) => {
    const t = ev.target.closest('.cert-el'); if (!t) return;
    st.sel = +t.dataset.i; draw();
    const e = els()[st.sel];
    const r = canvas.getBoundingClientRect();
    drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, x: e.x, y: e.y, w: r.width, h: r.height };
    canvas.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const e = els()[st.sel];
    e.x = Math.round((drag.x + ((ev.clientX - drag.sx) / drag.w) * 100) * 10) / 10;
    e.y = Math.round((drag.y + ((ev.clientY - drag.sy) / drag.h) * 100) * 10) / 10;
    const n = canvas.querySelector(`[data-i="${st.sel}"]`);
    const w = e.type === 'qr' ? e.size : e.w;
    const left = e.type === 'text' ? (e.align === 'center' ? e.x - w / 2 : e.align === 'right' ? e.x - w : e.x) : e.x - w / 2;
    if (n) { n.style.left = left + '%'; n.style.top = e.y + '%'; }
    st.dirty = true;
  });
  const end = () => { if (drag) { drag = null; drawProps(); } };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  // Keyboard alternative to dragging
  canvas.tabIndex = 0;
  canvas.addEventListener('keydown', (ev) => {
    const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
    if (!m) return;
    ev.preventDefault();
    const e = els()[st.sel]; if (!e) return;
    const step = ev.shiftKey ? 2 : 0.2;
    e.x = Math.round((e.x + m[0] * step) * 10) / 10; e.y = Math.round((e.y + m[1] * step) * 10) / 10;
    st.dirty = true; draw();
  });
  new ResizeObserver(() => draw()).observe(canvas);

  async function pickFile(input, kind) {
    const f = input.files[0]; if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) return toast('Please choose a PNG or JPG image', 'bad');
    toast('Uploading…');
    try {
      // Backgrounds keep high resolution for print quality; PNG signatures keep their transparency.
      const id = kind === 'bg'
        ? await uploadFile(f, { maxDim: 2600, quality: 0.9, purpose: 'certificate' })
        : await uploadPng(f);
      if (String(id).startsWith('local:')) return toast('You are offline — connect to upload design images', 'bad');
      st[kind] = id; st.dirty = true;
      if (kind === 'bg') st.layout.frame = 'none';
      draw(); toast('Uploaded', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    input.value = '';
  }
  ctx.el.querySelectorAll('[data-file]').forEach((inp) => inp.addEventListener('change', () => pickFile(inp, inp.dataset.file)));

  const payload = () => ({ name: ctx.el.querySelector('[name=dname]').value.trim() || 'School certificate', layout: st.layout, background_upload_id: st.bg, signature_upload_id: st.sig });
  acts(ctx.el, {
    pick: (t) => { st.sel = +t.dataset.i; draw(); canvas.focus({ preventScroll: true }); },
    add: (t) => {
      const ty = t.dataset.t;
      els().push(ty === 'text' ? { type: 'text', text: 'New text', x: 50, y: 50, w: 40, size: 14, font: 'helvetica', color: '#111827', align: 'center', spacing: 0 }
        : ty === 'line' ? { type: 'line', x: 50, y: 60, w: 30, color: '#9CA3AF', thick: 0.8 } : ty === 'box' ? { type: 'box', x: 50, y: 50, w: 10, h: 6, color: '#FFFFFF' } : { type: 'qr', x: 90, y: 80, size: 9 });
      st.sel = els().length - 1; st.dirty = true; draw();
    },
    remove: () => { els().splice(st.sel, 1); st.sel = Math.max(0, st.sel - 1); st.dirty = true; draw(); },
    orient: (t) => { st.layout.orientation = t.dataset.o; ctx.el.querySelectorAll('#orient button').forEach((b) => b.classList.toggle('on', b === t)); st.dirty = true; draw(); },
    clearbg: () => { st.bg = null; st.layout.frame = 'merit'; st.dirty = true; draw(); },
    reset: async () => { if (await confirmBox('Start over?', 'Replace the current layout with the built-in one? Your artwork stays.')) { st.layout = { ...structuredClone(d.defaults), orientation: d.defaults.orientation, frame: st.bg ? 'none' : d.defaults.frame }; st.sel = 0; st.dirty = true; draw(); } },
    preview: async (t) => {
      t.disabled = true;
      try {
        const res = await fetch('/api/certificates/templates/preview', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'marvel' }, body: JSON.stringify(payload()) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Preview failed');
        const url = URL.createObjectURL(await res.blob());
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (e) { toast(e.message, 'bad'); } finally { t.disabled = false; }
    },
    save: async () => {
      if (!(await confirmBox('Save and activate this design?', 'New certificates will use it immediately. Certificates already issued keep their original design. This change is recorded in the audit trail.', { ok: 'Save & activate' }))) return;
      await post('/certificates/templates', { ...payload(), activate: true }, { noQueue: true });
      st.dirty = false; toast('Design saved and activated', 'ok'); ctx.reload();
    },
    activate: async (t) => {
      if (!(await confirmBox('Use this version?', 'New certificates will be generated with this design.'))) return;
      await post(`/certificates/templates/${t.dataset.id}/activate`, {}, { noQueue: true }); toast('Design activated', 'ok'); ctx.reload();
    },
  });
  draw();
}

/** Upload an image as PNG (keeps transparency, e.g. a signature), scaled to at most 1200px. */
async function uploadPng(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read image')); i.src = URL.createObjectURL(file); });
  const s = Math.min(1, 1200 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  const data = c.toDataURL('image/png');
  return (await post('/uploads', { data, purpose: 'certificate' }, { noQueue: true })).id;
}
