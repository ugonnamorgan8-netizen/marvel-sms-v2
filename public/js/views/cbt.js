import { html, raw, icon, get, post, put, dateShort, dateTime, timeF, badge, table, field, modal, acts, toast, empty, confirmBox, cap } from '../core.js';
import { S, can, go } from '../state.js';

export async function home(ctx) {
  if (S.me.role === 'student') return studentHome(ctx);
  if (!can('cbt.manage')) { ctx.el.innerHTML = String(empty('Not available')); return; }
  return manage(ctx);
}

// ═════════ Student ═════════
async function studentHome(ctx) {
  const [exams, me] = await Promise.all([get('/cbt/exams'), get('/students/me')]);
  if (!ctx.isCurrent()) return;
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><h1>CBT Exams</h1><p>Timed theory tests. Your score is calculated instantly.</p></div></div>
    ${me.student.cbt_passed ? html`<div class="callout ok">${icon('award')}<div><b>You've passed the final CBT.</b> Great work!</div></div>` : ''}
    <div class="grid md-g2">${exams.length ? exams.map((e) => {
      const left = e.max_attempts - e.attempts;
      return html`<div class="card stack">
        <div class="row between"><h3>${e.title}</h3>${e.is_final ? html`<span class="badge brand">Final exam</span>` : html`<span class="badge">Practice</span>`}</div>
        ${e.description ? html`<p class="small muted">${e.description}</p>` : ''}
        <div class="row wrap small muted" style="gap:14px"><span>${icon('exam', 'sm')} ${Math.min(e.question_count, e.available_questions)} questions</span><span>${icon('clock', 'sm')} ${e.duration_min} min</span><span>${icon('flag', 'sm')} Pass: ${e.pass_mark}%</span></div>
        <div class="row between"><span class="small">${e.best != null ? html`Best: <b>${e.best}%</b>` : 'Not attempted'} · ${left > 0 ? `${left} attempt${left > 1 ? 's' : ''} left` : 'No attempts left'}</span>
          ${e.in_progress ? html`<a class="btn sm primary" href="#/cbt/attempt/${e.in_progress}">Resume</a>`
            : left > 0 && e.available_questions > 0 ? html`<button class="btn sm primary" data-act="start" data-id="${e.id}" data-title="${e.title}" data-min="${e.duration_min}">Start</button>` : ''}</div></div>`;
    }) : html`<div class="card">${empty('No exams yet', 'Your school will publish CBT exams here.', 'exam')}</div>`}</div>
    ${me.attempts.length ? html`<div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>My attempts</h3></div>${table([
      { label: 'Exam', primary: true, key: 'title' },
      { label: 'Date', render: (a) => dateShort(a.started_at) },
      { label: 'Score', render: (a) => (a.submitted_at ? `${a.score}/${a.total} · ${a.percent}%` : 'In progress') },
      { label: 'Result', render: (a) => (a.submitted_at ? badge(a.passed ? 'passed' : 'failed', a.passed ? 'Pass' : 'Fail') : badge('pending', 'Ongoing')) },
      { label: '', render: (a) => html`<a class="btn xs ghost" href="#/cbt/attempt/${a.id}">${a.submitted_at ? 'Review' : 'Continue'}</a>` },
    ], me.attempts)}</div>` : ''}</div>`);
  acts(ctx.el, {
    start: async (t) => {
      if (!(await confirmBox(`Start “${t.dataset.title}”?`, `You'll have ${t.dataset.min} minutes. The timer keeps running even if you close the app, and your answers are saved as you go.`, { ok: 'Start exam' }))) return;
      const a = await post(`/cbt/exams/${t.dataset.id}/start`);
      go(`/cbt/attempt/${a.id}`);
    },
  });
}

export async function attempt(ctx) {
  const a = await get(`/cbt/attempts/${ctx.params.id}`);
  if (!ctx.isCurrent()) return;
  ctx.setTitle(a.title);
  if (a.submitted_at) return review(ctx, a);
  let cur = 0;
  const answers = Object.fromEntries(a.questions.map((q) => [q.id, q.chosen]));
  const deadline = Date.now() + a.remaining_sec * 1000;
  const L = 'ABCDEF';
  const draw = () => {
    const q = a.questions[cur];
    const answered = Object.values(answers).filter((v) => v !== null && v !== undefined).length;
    ctx.el.innerHTML = String(html`<div class="stack" style="max-width:760px;margin:0 auto">
      <div class="row between"><div><b>${a.title}</b><div class="small muted">Question ${cur + 1} of ${a.questions.length} · ${answered} answered</div></div><span class="timer" id="timer">--:--</span></div>
      <div class="bar"><i style="width:${((cur + 1) / a.questions.length) * 100}%"></i></div>
      <div class="card stack">
        <span class="badge">${q.category}</span>
        <h2 style="font-size:19px;line-height:1.4">${q.question}</h2>
        <div class="stack tight">${q.options.map((o, i) => html`<button class="opt ${answers[q.id] === i ? 'on' : ''}" data-act="pick" data-i="${i}"><span class="k">${L[i]}</span><span>${o}</span></button>`)}</div>
      </div>
      <div class="row between"><button class="btn" data-act="prev" ${cur === 0 ? raw('disabled') : ''}>${icon('back')} Previous</button>
        ${cur < a.questions.length - 1 ? html`<button class="btn primary" data-act="next">Next ${icon('chevron')}</button>` : html`<button class="btn ok" data-act="submit">${icon('check')} Submit exam</button>`}</div>
      <div class="card"><div class="small muted" style="margin-bottom:8px">Jump to question</div><div class="qnav">${a.questions.map((x, i) => html`<button class="${answers[x.id] != null ? 'ans' : ''} ${i === cur ? 'cur' : ''}" data-act="jump" data-i="${i}">${i + 1}</button>`)}</div>
        <button class="btn block" style="margin-top:14px" data-act="submit">Submit exam</button></div>
    </div>`);
    tick();
  };
  let timer;
  const tick = () => {
    const el = ctx.el.querySelector('#timer');
    if (!el) return;
    const s = Math.max(0, Math.round((deadline - Date.now()) / 1000));
    el.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    el.classList.toggle('low', s < 60);
    if (s <= 0) { clearInterval(timer); finish(true); }
  };
  timer = setInterval(() => { if (!ctx.isCurrent()) return clearInterval(timer); tick(); }, 1000);
  let finishing = false;
  const finish = async (auto) => {
    if (finishing) return;
    finishing = true;
    clearInterval(timer);
    try { await post(`/cbt/attempts/${a.id}/submit`); } catch { /* graded server-side on expiry anyway */ }
    if (auto) toast("Time's up! Your exam was submitted.");
    ctx.reload();
  };
  acts(ctx.el, {
    pick: async (t) => {
      const q = a.questions[cur];
      const i = +t.dataset.i;
      answers[q.id] = i;
      ctx.el.querySelectorAll('.opt').forEach((o, j) => o.classList.toggle('on', j === i));
      ctx.el.querySelectorAll('.qnav button')[cur]?.classList.add('ans');
      try { await post(`/cbt/attempts/${a.id}/answer`, { question_id: q.id, choice: i }); }
      catch (e) { toast(e.message, 'bad'); if (/Time is up/.test(e.message)) finish(true); }
    },
    next: () => { cur = Math.min(a.questions.length - 1, cur + 1); draw(); scrollTo(0, 0); },
    prev: () => { cur = Math.max(0, cur - 1); draw(); scrollTo(0, 0); },
    jump: (t) => { cur = +t.dataset.i; draw(); },
    submit: async () => {
      const left = a.questions.filter((q) => answers[q.id] == null).length;
      if (!(await confirmBox('Submit exam?', left ? `You have ${left} unanswered question${left > 1 ? 's' : ''}. Unanswered questions score zero.` : 'You have answered every question.', { ok: 'Submit' }))) return;
      finish(false);
    },
  });
  draw();
}

function review(ctx, a) {
  const L = 'ABCDEF';
  ctx.el.innerHTML = String(html`<div class="stack" style="max-width:760px;margin:0 auto">
    <div class="hero-card" style="text-align:center">
      <div class="muted small">${a.title}${S.me.role !== 'student' ? ' · ' + a.student_name : ''}</div>
      <div style="font-size:52px;font-weight:800;line-height:1.1;margin:6px 0">${a.percent}%</div>
      <div>${a.score} of ${a.total} correct · pass mark ${a.pass_mark}%</div>
      <div style="margin-top:12px"><span class="badge ${a.passed ? 'ok' : 'bad'}" style="font-size:13px;height:28px;padding:0 14px">${a.passed ? 'PASSED' : 'NOT PASSED'}</span></div>
    </div>
    ${S.me.role === 'student' ? html`<a class="btn" href="#/cbt">${icon('back')} Back to exams</a>` : ''}
    ${a.questions.map((q, n) => html`<div class="card stack">
      <div class="row between"><span class="small muted">Question ${n + 1} · ${q.category}</span>${q.chosen === q.answer_index ? html`<span class="badge ok">Correct</span>` : html`<span class="badge bad">${q.chosen == null ? 'Unanswered' : 'Wrong'}</span>`}</div>
      <b>${q.question}</b>
      <div class="stack tight">${q.options.map((o, i) => html`<div class="opt ${i === q.answer_index ? 'right-ans' : i === q.chosen ? 'wrong-ans' : ''}"><span class="k">${L[i]}</span><span>${o}</span></div>`)}</div>
      ${q.explanation ? html`<div class="callout small">${icon('info')}<div>${q.explanation}</div></div>` : ''}</div>`)}
  </div>`);
}

// ═════════ Staff: manage ═════════
async function manage(ctx) {
  const tab = ctx.query.tab || 'exams';
  const tabs = html`<div class="tabs">${[['exams', 'Exams'], ['questions', 'Question bank'], ['results', 'Results']].map(([k, l]) => html`<a href="#/cbt?tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`)}</div>`;
  if (tab === 'questions') return questions(ctx, tabs);
  if (tab === 'results') return results(ctx, tabs);
  const exams = await get('/cbt/exams');
  if (!ctx.isCurrent()) return;
  ctx.el.innerHTML = String(html`<div class="page-head"><div><h1>CBT</h1><p>Exams, question bank and results</p></div><button class="btn primary" data-act="new">${icon('plus')} New exam</button></div>${tabs}
    <div class="grid md-g2">${exams.length ? exams.map((e) => html`<div class="card stack">
      <div class="row between"><h3>${e.title}</h3><div class="row" style="gap:4px">${e.is_final ? html`<span class="badge brand">Final</span>` : html`<span class="badge">Practice</span>`}${e.active ? badge('active') : html`<span class="badge">Hidden</span>`}</div></div>
      <div class="row wrap small muted" style="gap:14px"><span>${e.question_count} questions</span><span>${e.duration_min} min</span><span>Pass ${e.pass_mark}%</span><span>${e.max_attempts} attempts</span></div>
      <div class="small">${e.categories?.length ? 'Categories: ' + e.categories.join(', ') : 'All categories'} · <b>${e.available_questions}</b> questions available ${e.available_questions < e.question_count ? html`<span class="badge warn">Not enough questions</span>` : ''}</div>
      <div class="row between"><span class="small muted">${e.attempts} attempt${e.attempts === 1 ? '' : 's'} so far</span><button class="btn sm" data-act="edit" data-id="${e.id}">Edit</button></div></div>`)
    : html`<div class="card">${empty('No exams yet', 'Add questions to the bank, then create an exam.', 'exam')}</div>`}</div>`);
  const examForm = async (e = { question_count: 20, duration_min: 20, pass_mark: 70, max_attempts: 3, is_final: true, active: true }) => {
    const cats = await get('/cbt/categories');
    return modal({
      title: e.id ? 'Edit exam' : 'New exam', submit: 'Save',
      body: html`<div class="form">
        ${field('Title', 'title', { required: true, value: e.title, placeholder: 'e.g. Highway Code Final Test' })}
        ${field('Description', 'description', { type: 'textarea', rows: 2, value: e.description })}
        <div class="two">${field('Questions per attempt', 'question_count', { type: 'number', required: true, min: 1, max: 200, value: e.question_count })}
        ${field('Time limit (minutes)', 'duration_min', { type: 'number', required: true, min: 1, max: 240, value: e.duration_min })}</div>
        <div class="two">${field('Pass mark (%)', 'pass_mark', { type: 'number', required: true, min: 1, max: 100, value: e.pass_mark })}
        ${field('Max attempts per student', 'max_attempts', { type: 'number', required: true, min: 1, max: 20, value: e.max_attempts })}</div>
        <div class="field"><span>Categories</span><div class="row wrap">${cats.length ? cats.map((c) => html`<label class="check" style="margin-right:10px"><input type="checkbox" name="categories" data-multi value="${c.category}" ${e.categories?.includes(c.category) ? raw('checked') : ''}> ${c.category} (${c.n})</label>`) : html`<span class="small muted">No questions yet</span>`}</div><small>Leave all unticked to draw from every category. Questions are picked at random per attempt.</small></div>
        ${field('Final exam (counts toward certificate eligibility)', 'is_final', { type: 'checkbox', value: e.is_final })}
        ${field('Visible to students', 'active', { type: 'checkbox', value: e.active })}</div>`,
      onSubmit: async (d, _f, close) => { e.id ? await put(`/cbt/exams/${e.id}`, d) : await post('/cbt/exams', d); toast('Exam saved', 'ok'); close(true); },
    });
  };
  acts(ctx.el, {
    new: async () => { if (await examForm()) ctx.reload(); },
    edit: async (t) => { if (await examForm(exams.find((x) => x.id === +t.dataset.id))) ctx.reload(); },
  });
}

async function questions(ctx, tabs) {
  const qs = await get('/cbt/questions');
  if (!ctx.isCurrent()) return;
  const L = 'ABCDEF';
  ctx.el.innerHTML = String(html`<div class="page-head"><div><h1>CBT</h1><p>${qs.filter((q) => q.active).length} active questions</p></div>
    <div class="row wrap"><button class="btn sm" data-act="import">${icon('upload')} Bulk import</button>${!qs.length ? html`<button class="btn sm" data-act="starter">${icon('star')} Add starter pack</button>` : ''}<button class="btn primary" data-act="new">${icon('plus')} Question</button></div></div>${tabs}
    <div class="card pad0"><div class="list">${qs.length ? qs.map((q) => html`<div class="item click" data-act="edit" data-id="${q.id}" style="${q.active ? '' : 'opacity:.5'}">
      <div class="grow"><div class="row wrap" style="gap:6px;margin-bottom:4px"><span class="badge">${q.category}</span>${q.active ? '' : html`<span class="badge">Inactive</span>`}<span class="tiny muted">used ${q.times_used}×</span></div>
      <div class="t">${q.question}</div><div class="s">Answer: ${L[q.answer_index]}. ${q.options[q.answer_index]}</div></div>${icon('chevron')}</div>`)
    : empty('No questions yet', 'Add questions one by one, import many at once, or start with the starter pack.', 'exam')}</div></div>`);
  const qForm = (q = { options: ['', '', '', ''], answer_index: 0, active: true, category: 'General' }) => modal({
    title: q.id ? 'Edit question' : 'New question', submit: 'Save', wide: true,
    body: html`<div class="form">
      ${field('Category', 'category', { value: q.category, placeholder: 'e.g. Road signs, Highway code', attrs: 'list="cats"' })}
      <datalist id="cats">${[...new Set(qs.map((x) => x.category))].map((c) => html`<option value="${c}">`)}</datalist>
      ${field('Question', 'question', { type: 'textarea', required: true, rows: 2, value: q.question })}
      ${[0, 1, 2, 3, 4, 5].map((i) => field(`Option ${L[i]}${i < 2 ? '' : ' (optional)'}`, `o${i}`, { value: q.options[i] || '', required: i < 2 }))}
      ${field('Correct answer', 'answer_index', { type: 'select', value: q.answer_index, options: [0, 1, 2, 3, 4, 5].map((i) => [i, `Option ${L[i]}`]) })}
      ${field('Explanation (shown after the exam)', 'explanation', { type: 'textarea', rows: 2, value: q.explanation })}
      ${field('Active', 'active', { type: 'checkbox', value: q.active })}</div>`,
    onSubmit: async (d, _f, close) => {
      const body = { category: d.category, question: d.question, options: [0, 1, 2, 3, 4, 5].map((i) => d['o' + i]).filter((o) => o.trim()), answer_index: +d.answer_index, explanation: d.explanation, active: d.active };
      q.id ? await put(`/cbt/questions/${q.id}`, body) : await post('/cbt/questions', body);
      toast('Question saved', 'ok'); close(true);
    },
  });
  acts(ctx.el, {
    new: async () => { if (await qForm()) ctx.reload(); },
    edit: async (t) => { if (await qForm(qs.find((x) => x.id === +t.dataset.id))) ctx.reload(); },
    starter: async () => {
      // shuffle option order so the correct answer isn't always "A"
      const items = STARTER.map((s) => {
        const order = s.options.map((_, i) => i).sort(() => Math.random() - 0.5);
        return { ...s, options: order.map((i) => s.options[i]), answer_index: order.indexOf(s.answer_index) };
      });
      const r = await post('/cbt/questions/import', { items });
      toast(`${r.imported} questions added`, 'ok');
      ctx.reload();
    },
    import: async () => {
      const ok = await modal({
        title: 'Bulk import questions', submit: 'Import', wide: true,
        body: html`<div class="form">
          <label class="drop" style="display:flex;align-items:center;gap:.75rem;cursor:pointer;padding:1rem;border:2px dashed var(--line,#d9dee5);border-radius:12px">
            <input type="file" accept="application/pdf,.pdf,.txt,.csv,.tsv,text/plain,text/csv" hidden id="qfile">
            ${icon('upload')}<span><b>Upload a PDF or text file</b><br><span class="small muted">The questions are read from the file and shown below for you to check before importing. Questions need numbers (1., 2., …), lettered options (A., B., …) and an answer: a ✓, an "Answer: B" line or an answer key at the end.</span></span>
          </label>
          <p class="small" id="qfilemsg" aria-live="polite" hidden></p>
          ${field('Topic for questions without one', 'category', { placeholder: 'General' })}
          <p class="small muted">Or type/paste, one question per line, fields separated by <b>|</b>:<br><code>Category | Question | Option A | Option B | Option C | Option D | Correct letter | Explanation</code><br>Options C, D and the explanation are optional. Tab-separated (from a spreadsheet) also works.</p>
          ${field('Questions', 'text', { type: 'textarea', rows: 10, required: true, placeholder: 'Road signs | A red octagon sign means? | Stop | Yield | No entry | Slow down | A | Always come to a full stop.' })}</div>`,
        onOpen: (ov) => {
          const inp = ov.querySelector('#qfile'), msg = ov.querySelector('#qfilemsg'), ta = ov.querySelector('textarea[name="text"]');
          const say = (t, tone) => { msg.hidden = false; msg.textContent = t; msg.style.color = tone === 'bad' ? 'var(--bad,#c62828)' : tone === 'ok' ? 'var(--ok,#0f9d58)' : ''; };
          const cell = (s) => String(s ?? '').replace(/[|\t\r\n]+/g, ' ').trim();
          inp.addEventListener('change', async () => {
            const file = inp.files?.[0]; inp.value = '';
            if (!file) return;
            try {
              if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
                if (file.size > 3.5 * 1024 * 1024) throw new Error('PDF is larger than 3.5 MB');
                say(`Reading ${file.name}…`);
                const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(file); });
                const category = ov.querySelector('input[name="category"]')?.value || '';
                const r = await post('/cbt/questions/parse-pdf', { data: data.replace(/^data:[^;]*;/, 'data:application/pdf;'), category }, { noQueue: true });
                if (!r.items.length) throw new Error(`No questions with answers were found in ${file.name}.` + (r.skipped_count ? ` ${r.skipped_count} questions had no answer marked.` : ''));
                ta.value = r.items.map((q) => [q.category, q.question, ...q.options, 'ABCDEF'[q.answer_index], q.explanation || ''].map(cell).join(' | ').replace(/ \| $/, '')).join('\n');
                say(`Found ${r.items.length} questions in ${file.name}.` + (r.skipped_count ? ` ${r.skipped_count} skipped (no answer found: ${r.skipped.slice(0, 8).map((x) => '#' + x.n).join(', ')}${r.skipped_count > 8 ? '…' : ''}).` : '') + ' Check them below, then press Import.', 'ok');
              } else {
                if (file.size > 2 * 1024 * 1024) throw new Error('File is larger than 2 MB');
                ta.value = (await file.text()).replace(/^\ufeff/, '');
                say(`Loaded ${file.name}. Check the lines below, then press Import.`, 'ok');
              }
            } catch (e) { say(e.message || 'Could not read that file', 'bad'); }
          });
        },
        onSubmit: async (d, _f, close) => {
          const items = d.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line, n) => {
            const p = line.split(line.includes('|') ? '|' : '\t').map((x) => x.trim());
            if (p.length < 5) throw new Error(`Line ${n + 1}: needs at least category, question, two options and the answer`);
            const ansIdx = p.findIndex((x, i) => i >= 4 && /^[A-Fa-f]$/.test(x));
            if (ansIdx < 0) throw new Error(`Line ${n + 1}: correct answer letter (A–F) not found`);
            const options = p.slice(2, ansIdx).filter(Boolean);
            return { category: p[0] || d.category || 'General', question: p[1], options, answer_index: 'ABCDEF'.indexOf(p[ansIdx].toUpperCase()), explanation: p.slice(ansIdx + 1).join(' ') || null };
          });
          const r = await post('/cbt/questions/import', { items });
          toast(`${r.imported} questions imported`, 'ok'); close(true);
        },
      });
      if (ok) ctx.reload();
    },
  });
}

async function results(ctx, tabs) {
  const rows = await get('/cbt/results');
  if (!ctx.isCurrent()) return;
  const done = rows.filter((r) => r.submitted_at);
  const passRate = done.length ? Math.round((done.filter((r) => r.passed).length / done.length) * 100) : null;
  ctx.el.innerHTML = String(html`<div class="page-head"><div><h1>CBT</h1><p>${done.length} completed attempts${passRate != null ? ` · ${passRate}% pass rate` : ''}</p></div></div>${tabs}
    <div class="card pad0">${table([
      { label: 'Student', primary: true, render: (r) => html`<a href="#/students/${r.student_id}" style="color:inherit"><b>${r.student_name}</b> <span class="tiny muted">${r.student_code}</span></a>` },
      { label: 'Exam', key: 'title' },
      { label: 'Date', render: (r) => dateTime(r.started_at) },
      { label: 'Score', render: (r) => (r.submitted_at ? `${r.score}/${r.total} · ${r.percent}%` : 'In progress') },
      { label: 'Result', render: (r) => (r.submitted_at ? badge(r.passed ? 'passed' : 'failed', r.passed ? 'Pass' : 'Fail') : badge('pending', 'Ongoing')) },
      { label: '', render: (r) => (r.submitted_at ? html`<a class="btn xs ghost" href="#/cbt/attempt/${r.id}">Review</a>` : '') },
    ], rows, { emptyMsg: 'No attempts yet' })}</div>`);
}

// General road-safety starter questions (editable after import).
const q = (category, question, options, answer_index, explanation) => ({ category, question, options, answer_index, explanation });
const STARTER = [
  q('Road signs', 'A red, eight-sided (octagonal) sign means:', ['Stop', 'Give way', 'No entry', 'Slow down'], 0, 'The octagonal STOP sign requires you to come to a complete stop.'),
  q('Road signs', 'A triangular sign with a red border is usually a:', ['Warning sign', 'Mandatory sign', 'Information sign', 'Direction sign'], 0, 'Triangles warn of hazards ahead.'),
  q('Road signs', 'Circular signs with a red border generally give:', ['Prohibitions (things you must not do)', 'Directions', 'Tourist information', 'Parking information'], 0, null),
  q('Road signs', 'A blue circular sign usually tells you:', ['What you must do', 'What you must not do', 'A hazard ahead', 'Distance to a town'], 0, 'Blue circles are mandatory instructions.'),
  q('Traffic lights', 'When the traffic light is amber (yellow) alone, you should:', ['Stop, unless stopping would be unsafe', 'Speed up to cross', 'Sound your horn', 'Proceed with caution always'], 0, null),
  q('Traffic lights', 'A flashing amber light at a junction means:', ['Proceed with caution and give way', 'Stop completely', 'The light is faulty, ignore it', 'Pedestrians only'], 0, null),
  q('Highway code', 'Before moving off from the kerb you should:', ['Check mirrors, blind spot and signal', 'Sound the horn', 'Rev the engine', 'Flash your headlights'], 0, 'Mirror – signal – manoeuvre, plus a blind-spot check.'),
  q('Highway code', 'The safe following distance in good conditions is at least:', ['A two-second gap', 'One car length', 'Half a second', 'Ten seconds'], 0, 'Double it in rain; more in fog.'),
  q('Highway code', 'At a roundabout you should normally give way to traffic:', ['Already on the roundabout', 'Joining from your left', 'Behind you', 'Leaving the roundabout'], 0, null),
  q('Highway code', 'When can you overtake on a pedestrian crossing?', ['Never', 'When it is clear', 'At night only', 'If you sound your horn'], 0, null),
  q('Highway code', 'Using a handheld phone while driving is:', ['Illegal and dangerous', 'Allowed at low speed', 'Allowed in traffic jams', 'Allowed with hazard lights on'], 0, null),
  q('Highway code', 'Seat belts must be worn by:', ['The driver and all passengers', 'The driver only', 'Front passengers only', 'Only on highways'], 0, null),
  q('Vehicle control', 'Engine braking is most useful when:', ['Going down a long, steep hill', 'Parking', 'Reversing', 'Starting on a flat road'], 0, 'A lower gear helps control speed without overheating the brakes.'),
  q('Vehicle control', 'If your vehicle starts to skid, you should:', ['Ease off the accelerator and steer into the skid', 'Brake hard', 'Accelerate', 'Turn the wheel sharply the other way'], 0, null),
  q('Vehicle control', 'Tyre pressure should be checked when the tyres are:', ['Cold', 'Hot after a long trip', 'Wet', 'It does not matter'], 0, null),
  q('Vehicle control', 'The clutch is used to:', ['Connect and disconnect the engine from the wheels', 'Stop the car', 'Steer', 'Switch on the lights'], 0, null),
  q('Safety', 'At night, you should dip your headlights when:', ['Meeting oncoming traffic', 'On an empty road', 'Overtaking a lorry only', 'Never'], 0, 'Full beam dazzles other road users.'),
  q('Safety', 'In heavy rain, your stopping distance:', ['Increases significantly', 'Stays the same', 'Decreases', 'Only changes on highways'], 0, null),
  q('Safety', 'What should you do if you feel tired while driving?', ['Stop somewhere safe and rest', 'Open the window and keep going', 'Drive faster to arrive sooner', 'Turn up the music'], 0, null),
  q('Safety', 'Hazard warning lights may be used when:', ['Your vehicle has broken down and is causing an obstruction', 'Parking illegally', 'Driving in rain', 'Overtaking'], 0, null),
  q('Documents', 'Which document must you have to drive legally?', ['A valid driving licence', 'A school ID card', 'A bank card', 'A voter card'], 0, null),
  q('Documents', 'A learner driver must be accompanied by:', ['A qualified, licensed driver', 'Any adult passenger', 'Nobody', 'Another learner'], 0, null),
];
