'use strict';
(function () {
const CFG = window.APP_CONFIG;
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view'), top_ = $('#top');
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED_PENDING_CONFIRMATION', 'SOLVED_USER', 'SOLVED_AUTO', 'REOPENED', 'CLOSED'];
const SOLVED = ['SOLVED_USER', 'SOLVED_AUTO'];

/* storage may be blocked */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};

const S = { token: store.get('erp_token'), me: null, cats: [], maxMb: 5, ext: [], lang: 'bn', notif: { unread: 0, items: [] }, filter: {}, seq: 0, timer: null };

const t = k => (window.I18N[k] ? window.I18N[k][S.lang === 'en' ? 1 : 0] : k);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const date = v => v ? new Date(v).toLocaleString(S.lang === 'en' ? 'en-GB' : 'bn-BD', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const isAdmin = () => S.me && S.me.role === 'ADMIN';
const catName = id => { const c = S.cats.find(c => c.categoryId === id); return c ? (S.lang === 'en' ? c.nameEn : c.nameBn) : id; };
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
const opt = (value, label, sel) => `<option value="${esc(value)}"${value === sel ? ' selected' : ''}>${esc(label)}</option>`;
const statusTag = s => `<span class="tag s-${esc(s)}">${esc(t(s))}</span>`;
const prioTag = p => `<span class="tag p-${esc(p)}">${esc(t(p))}</span>`;

let toastTimer;
function toast(msg, error) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (error ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), 4500);
}

let busy = 0;
async function api(action, data = {}, quiet) {
  if (!quiet) { busy++; $('#busy').hidden = false; }
  try {
    let json;
    try {
      // text/plain keeps this a "simple" request; Apps Script cannot answer CORS preflight.
      const res = await fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, token: S.token, data }) });
      json = await res.json();
    } catch (e) { throw Object.assign(new Error(t('e_NETWORK')), { code: 'NETWORK' }); }
    if (!json.ok) {
      const { code, message } = json.error;
      if (code === 'AUTH' && action !== 'login') logout();
      const known = window.I18N['e_' + code];
      throw Object.assign(new Error(known ? t('e_' + code) : message), { code });
    }
    return json.data;
  } finally {
    if (!quiet && --busy === 0) $('#busy').hidden = true;
  }
}

/* Runs an action from a button/form: blocks double submit and shows errors. */
async function run(button, fn) {
  if (button.disabled) return;
  button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { button.disabled = false; }
}
function onSubmit(form, fn) {
  if (!form) return;
  const id = { value: rid() }; // same id on retry, so the server never duplicates
  form.addEventListener('submit', e => {
    e.preventDefault();
    run($('button[type=submit]', form), async () => { await fn(new FormData(form), id.value); id.value = rid(); });
  });
}

/* ---------- Auth ---------- */
function renderLogin() {
  top_.hidden = true;
  view.innerHTML = `<div class="card login"><h1>${t('app')}</h1><p class="mute">${t('loginHint')}</p><div id="gbtn"></div></div>`;
  let tries = 0;
  (function init() {
    if (!$('#gbtn')) return;
    if (!(window.google && google.accounts)) { if (tries++ < 100) setTimeout(init, 150); return; }
    google.accounts.id.initialize({ client_id: CFG.GOOGLE_CLIENT_ID, callback: onGoogle });
    google.accounts.id.renderButton($('#gbtn'), { theme: 'outline', size: 'large' });
  })();
}
async function onGoogle(resp) {
  try {
    const r = await api('login', { idToken: resp.credential });
    S.token = r.token;
    store.set('erp_token', r.token);
    await start();
  } catch (e) { toast(e.message, true); }
}
function logout() {
  S.token = null; S.me = null; S.filter = {}; S.seq++;
  store.del('erp_token');
  clearInterval(S.timer);
  if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
  renderLogin();
}

async function start() {
  const b = await api('bootstrap');
  S.me = b.user; S.cats = b.categories; S.maxMb = b.maxFileMb; S.ext = b.extensions; S.lang = b.user.language;
  S.notif = { unread: 0, items: [] };
  S.seen = null;
  document.documentElement.lang = S.lang;
  clearInterval(S.timer);
  await poll();
  S.timer = setInterval(poll, Math.max(15, CFG.POLL_SECONDS || 30) * 1000);
  route();
}

/* ---------- Notifications ---------- */
async function poll() {
  if (!S.token || !S.me) return;
  try {
    const me = S.me.userId;
    const n = await api('listNotifications', {}, true);
    if (!S.me || S.me.userId !== me) return;
    const key = 'erp_seen_' + me;
    let seen = null;
    try { seen = JSON.parse(store.get(key)); } catch (e) {}
    seen = S.seen || seen;
    const fresh = seen ? n.items.filter(i => !i.read && !seen.includes(i.id)) : []; // first visit: no flood
    S.seen = n.items.map(i => i.id);
    store.set(key, JSON.stringify(S.seen));
    S.notif = n;
    renderTop();
    fresh.slice(0, 5).reverse().forEach(desktop);
    if (fresh.length) {
      toast(text(fresh[0]));
      if (/^#?\/?(notifications)?$/.test(location.hash) && !view.contains(document.activeElement)) route();
    }
  } catch (e) { /* retried on next tick */ }
}
const text = n => (S.lang === 'en' ? n.en : n.bn);
function desktop(n) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const d = new Notification(n.ticketId + ' · ' + t('app'), { body: text(n), tag: n.id });
    d.onclick = () => { window.focus(); openNotification(n); d.close(); };
  } catch (e) { /* some mobile browsers do not support this constructor */ }
}
async function openNotification(n) {
  const target = '#/ticket/' + n.ticketId;
  if (location.hash === target) route(); else location.hash = target;
  try { S.notif = await api('markRead', { id: n.id }, true); renderTop(); } catch (e) {}
}

function renderTop() {
  if (!S.me) return;
  const path = location.hash || '#/';
  const link = (h, label, extra = '') => `<a href="${h}" class="${path === h ? 'on' : ''}">${label}${extra}</a>`;
  top_.hidden = false;
  top_.innerHTML = `<strong>${t('app')}</strong><nav>
    ${link('#/', t('dashboard'))}${link('#/new', t('newTicket'))}
    ${link('#/notifications', t('notifications'), S.notif.unread ? `<span class="badge">${S.notif.unread}</span>` : '')}
    ${isAdmin() ? link('#/reports', t('reports')) + link('#/users', t('users')) + link('#/categories', t('categories')) + link('#/logs', t('logs')) : ''}
    </nav><span class="mute">${esc(S.me.name)} · ${esc(S.me.role)}</span>
    <button class="ghost" id="lang">${S.lang === 'en' ? 'বাংলা' : 'English'}</button><button class="ghost" id="out">${t('logout')}</button>`;
  $('#out').onclick = logout;
  $('#lang').onclick = e => run(e.target, async () => {
    S.lang = (await api('setLanguage', { language: S.lang === 'en' ? 'bn' : 'en' })).language;
    document.documentElement.lang = S.lang;
    route();
  });
  document.title = (S.notif.unread ? `(${S.notif.unread}) ` : '') + 'ERP Support Portal';
}

function notifBanner(always) {
  if (!('Notification' in window)) return always ? `<div class="banner">${t('notifNone')}</div>` : '';
  const p = Notification.permission;
  if (p === 'granted') return always ? `<div class="banner"><span>✓ ${t('notifOn')}. ${t('notifInfo')}</span></div>` : '';
  if (p === 'denied') return always ? `<div class="banner">${t('notifBlocked')}</div>` : '';
  return `<div class="banner"><span>${t('notifInfo')}</span><button id="perm">${t('enableNotif')}</button></div>`;
}
function bindPerm() {
  const b = $('#perm');
  if (b) b.onclick = async () => { await Notification.requestPermission(); route(); };
}

/* ---------- Router ---------- */
async function route() {
  if (!S.me) return;
  const seq = ++S.seq;
  const [, page = '', arg] = location.hash.split('/');
  renderTop();
  const pages = { '': dashboard, new: newTicket, ticket: ticketPage, notifications: notifPage };
  if (isAdmin()) Object.assign(pages, { reports: reportsPage, users: usersPage, categories: categoriesPage, logs: logsPage });
  const alive = () => seq === S.seq;
  view.innerHTML = `<p class="mute">${t('loading')}</p>`;
  try { await (pages[page] || dashboard)(alive, arg); }
  catch (e) { if (alive()) view.innerHTML = `<div class="card">${esc(e.message)} <button id="retry">${t('refresh')}</button></div>`; const r = $('#retry'); if (r) r.onclick = route; }
}
window.addEventListener('hashchange', route);

/* ---------- Dashboard ---------- */
function cardsFor() {
  const mine = x => x.createdBy.toLowerCase() === S.me.email.toLowerCase();
  const st = (...s) => x => s.includes(x.status);
  if (isAdmin()) return [
    ['all', 'allTickets', () => true], ['work', 'pendingWork', st('OPEN', 'IN_PROGRESS', 'REOPENED')], ['new', 'newOnes', st('OPEN')],
    ['prog', 'inProgress', st('IN_PROGRESS')], ['re', 'reopened', st('REOPENED')], ['wait', 'waiting', x => x.waitingForUser],
    ['pend', 'pending', st('RESOLVED_PENDING_CONFIRMATION')], ['solved', 'solved', st(...SOLVED)],
    ['high', 'high', x => ['HIGH', 'URGENT'].includes(x.priority) && !st(...SOLVED, 'CLOSED')(x)]];
  return [
    ['all', 'totalTickets', () => true], ['myo', 'myOpen', x => mine(x) && st('OPEN', 'REOPENED')(x)],
    ['myp', 'myProgress', x => mine(x) && st('IN_PROGRESS')(x)],
    ['myr', 'myResolved', x => mine(x) && st('RESOLVED_PENDING_CONFIRMATION', ...SOLVED, 'CLOSED')(x)]];
}

async function dashboard(alive) {
  const list = await api('listTickets');
  if (!alive()) return;
  const cards = cardsFor(), f = S.filter;
  const depts = [...new Set(list.map(x => x.department).filter(Boolean))].sort();
  view.innerHTML = `${notifBanner()}<div class="row" style="justify-content:space-between"><h1>${t('dashboard')}</h1>
    <div class="row" style="margin-bottom:14px"><button class="ghost" id="reload">${t('refresh')}</button><a class="btn" href="#/new">${t('newTicket')}</a></div></div>
    <div class="stats">${cards.map(c => `<button class="stat" data-c="${c[0]}"><b>${list.filter(c[2]).length}</b><span>${t(c[1])}</span></button>`).join('')}</div>
    <div class="card"><div class="filters">
      <input type="search" data-f="q" placeholder="${t('search')}" value="${esc(f.q)}" aria-label="${t('search')}">
      <select data-f="status">${opt('', t('allStatus'), f.status)}${STATUSES.map(s => opt(s, t(s), f.status)).join('')}</select>
      <select data-f="priority">${opt('', t('allPriority'), f.priority)}${PRIORITIES.map(s => opt(s, t(s), f.priority)).join('')}</select>
      <select data-f="category">${opt('', t('allCategory'), f.category)}${S.cats.map(c => opt(c.categoryId, catName(c.categoryId), f.category)).join('')}</select>
      <select data-f="dept">${opt('', t('allDept'), f.dept)}${depts.map(d => opt(d, d, f.dept)).join('')}</select>
      <select data-f="mine">${opt('', t('everyone'), f.mine)}${opt('1', t('mineOnly'), f.mine)}</select>
    </div><div id="rows" class="scroll"></div></div>
    ${isAdmin() ? `<div class="card"><h2>${t('recentActivity')}</h2><div id="activity" class="scroll"></div></div>` : ''}`;
  const draw = () => {
    const card = cards.find(c => c[0] === f.card) || cards[0];
    const q = (f.q || '').trim().toLowerCase();
    const rows = list.filter(card[2]).filter(x =>
      (!f.status || x.status === f.status) && (!f.priority || x.priority === f.priority) && (!f.category || x.category === f.category) &&
      (!f.dept || x.department === f.dept) && (!f.mine || x.createdBy.toLowerCase() === S.me.email.toLowerCase()) &&
      (!q || [x.ticketId, x.subject, x.description, x.creatorName, x.createdBy].join(' ').toLowerCase().includes(q)));
    view.querySelectorAll('.stat').forEach(b => b.classList.toggle('on', b.dataset.c === card[0]));
    $('#rows').innerHTML = rows.length ? `<table><thead><tr>${['ticketId', 'subject', 'creator', 'category', 'priority', 'status', 'updated'].map(k => `<th>${t(k)}</th>`).join('')}</tr></thead><tbody>
      ${rows.slice(0, 200).map(x => `<tr><td><a class="tid" href="#/ticket/${esc(x.ticketId)}">${esc(x.ticketId)}</a></td><td>${esc(x.subject)}</td>
      <td>${esc(x.creatorName)}<div class="mute">${esc(x.department)}</div></td><td>${esc(catName(x.category))}</td><td>${prioTag(x.priority)}</td><td>${statusTag(x.status)}</td><td class="mute">${date(x.updatedAt)}</td></tr>`).join('')}</tbody></table>
      <p class="mute">${Math.min(rows.length, 200)} / ${rows.length}</p>` : `<p class="mute">${t('noTickets')}</p>`;
  };
  view.querySelectorAll('[data-f]').forEach(el => el.addEventListener('input', () => { f[el.dataset.f] = el.value; draw(); }));
  view.querySelectorAll('.stat').forEach(b => (b.onclick = () => { f.card = b.dataset.c; draw(); }));
  $('#reload').onclick = route;
  bindPerm();
  draw();
  if (isAdmin()) {
    const logs = await api('listLogs', { limit: 15 }, true);
    if (alive()) $('#activity').innerHTML = logTable(logs, true);
  }
}

function logTable(logs, withTicket) {
  return `<table><thead><tr><th>${t('time')}</th>${withTicket ? `<th>${t('ticketId')}</th>` : ''}<th>${t('actor')}</th><th>${t('action')}</th><th>${t('oldValue')}</th><th>${t('newValue')}</th></tr></thead><tbody>
  ${logs.map(l => `<tr><td class="mute">${date(l.timestamp)}</td>${withTicket ? `<td>${l.ticketId ? `<a class="tid" href="#/ticket/${esc(l.ticketId)}">${esc(l.ticketId)}</a>` : '—'}</td>` : ''}<td>${esc(l.actorName)}</td><td>${esc(l.action)}</td><td class="pre">${esc(l.oldValue.slice(0, 120))}</td><td class="pre">${esc(l.newValue.slice(0, 120))}</td></tr>`).join('')}</tbody></table>`;
}

/* ---------- Files ---------- */
const fileInput = () => `<label>${t('addFiles')} (≤ ${S.maxMb} MB)<input type="file" name="files" multiple accept="${S.ext.map(e => '.' + e).join(',')}"></label>`;
function pickFiles(fd) {
  const files = fd.getAll('files').filter(f => f.name);
  for (const f of files) {
    if (f.size > S.maxMb * 1048576) throw new Error(`${t('fileBig')}: ${f.name}`);
    if (!S.ext.includes(f.name.split('.').pop().toLowerCase()) || !f.size) throw new Error(`${t('fileType')}: ${f.name}`);
  }
  return files;
}
const base64 = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(file); });
async function uploadAll(files, ticketId, commentId) {
  const failed = [];
  for (const f of files) {
    try { await api('uploadAttachment', { ticketId, commentId, fileName: f.name, mimeType: f.type, base64: await base64(f) }); }
    catch (e) { failed.push(f.name + ' (' + e.message + ')'); }
  }
  if (failed.length) toast(`${t('fileFail')}: ${failed.join(', ')}`, true);
  return !failed.length;
}
async function download(id) {
  const r = await api('downloadAttachment', { attachmentId: id });
  const bytes = Uint8Array.from(atob(r.base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: r.fileName });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------- Ticket ---------- */
const ticketFields = x => `<label>${t('subject')}<input name="subject" maxlength="200" required value="${esc(x.subject)}"></label>
  <div class="row"><label>${t('category')}<select name="category" required>${S.cats.filter(c => c.active || c.categoryId === x.category).map(c => opt(c.categoryId, catName(c.categoryId), x.category)).join('')}</select></label>
  <label>${t('priority')}<select name="priority">${PRIORITIES.map(p => opt(p, t(p), x.priority || 'MEDIUM')).join('')}</select></label></div>
  <label>${t('description')}<textarea name="description" maxlength="5000" required>${esc(x.description)}</textarea></label>`;

async function newTicket() {
  view.innerHTML = `<h1>${t('newTicket')}</h1><form class="card">${ticketFields({})}${fileInput()}<button type="submit">${t('submit')}</button></form>`;
  let created = null;
  onSubmit($('form', view), async (fd, requestId) => {
    const files = pickFiles(fd);
    created = await api('createTicket', { requestId, subject: fd.get('subject'), description: fd.get('description'), category: fd.get('category'), priority: fd.get('priority') });
    const ok = await uploadAll(files, created.ticketId, '');
    if (ok) toast(`${t('created_ok')}: ${created.ticketId}`);
    location.hash = '#/ticket/' + created.ticketId;
  });
}

async function ticketPage(alive, id) {
  const d = await api('getTicket', { ticketId: id });
  if (!alive()) return;
  const x = d.ticket, can = d.can;
  const files = cid => d.attachments.filter(a => a.commentId === cid).map(a => `<button class="file" data-file="${esc(a.attachmentId)}">📎 ${esc(a.fileName)} (${Math.ceil(a.size / 1024)} KB)</button>`).join('');
  const message = c => `<div class="msg ${c.senderRole === 'ADMIN' ? 'admin' : ''} ${c.type === 'SOLUTION' ? 'solution' : ''}"><div class="mute">${c.type === 'SOLUTION' ? `<b>${t('solution')}</b> · ` : ''}${esc(c.senderName)} (${esc(c.senderRole)}) · ${date(c.createdAt)}</div><div class="pre">${esc(c.message)}</div>${files(c.commentId)}</div>`;
  const solutions = d.comments.filter(c => c.type === 'SOLUTION');
  const adminStatuses = ['SOLVED_USER', 'SOLVED_AUTO'].includes(x.status) ? ['CLOSED', 'REOPENED'] : x.status === 'CLOSED' ? ['REOPENED'] : ['OPEN', 'IN_PROGRESS', 'CLOSED'].filter(s => s !== x.status);
  view.innerHTML = `<div class="card"><div class="tid big">${esc(x.ticketId)}</div><h1>${esc(x.subject)}</h1>
    <p>${statusTag(x.status)} ${prioTag(x.priority)}</p>
    <div class="mute">${t('creator')}: <b>${esc(x.creatorName)}</b> · ${t('department')}: ${esc(x.department)} · ${t('category')}: ${esc(catName(x.category))} · ${t('created')}: ${date(x.createdAt)}
    ${x.reopenCount ? ` · ${t('reopenCount')}: ${x.reopenCount}` : ''}${x.autoSolveAt ? ` · ${t('autoSolveAt')}: ${date(x.autoSolveAt)}` : ''}</div>
    <p class="pre">${esc(x.description)}</p>${files('')}
    ${!can.comment && !can.reopen && !can.manage && x.createdBy.toLowerCase() !== S.me.email.toLowerCase() ? `<p class="mute">${t('viewOnly')}</p>` : ''}
    <div class="row" style="margin-top:10px">${can.solve ? `<button id="solve">${t('markSolved')}</button>` : ''}
    ${can.manage ? `<button class="ghost" id="editBtn">${t('edit')}</button><select id="newStatus" style="width:auto" aria-label="${t('changeStatus')}">${adminStatuses.map(s => opt(s, t(s))).join('')}</select><button class="ghost" id="applyStatus">${t('changeStatus')}</button>` : ''}</div></div>
    ${can.manage ? `<form class="card" id="editForm" hidden>${ticketFields(x)}<label>${t('department')}<input name="department" value="${esc(x.department)}"></label><button type="submit">${t('save')}</button></form>` : ''}
    ${solutions.length ? `<div class="card"><h2>${t('solution')}</h2>${message(solutions[solutions.length - 1])}</div>` : ''}
    <div class="card"><h2>${t('conversation')}</h2>${d.comments.map(message).join('') || '<p class="mute">—</p>'}
    ${can.comment ? `<form id="commentForm">${x.status === 'RESOLVED_PENDING_CONFIRMATION' && !isAdmin() ? `<p class="banner">${t('commentWarn')}</p>` : ''}<label>${t('addComment')}<textarea name="message" maxlength="5000" required></textarea></label>${fileInput()}<button type="submit">${t('send')}</button></form>` : ''}</div>
    ${can.submitSolution ? `<form class="card" id="solutionForm"><h2>${t('submitSolution')}</h2><label>${t('solution')}<textarea name="solution" maxlength="5000" required></textarea></label>${fileInput()}<button type="submit">${t('submitSolution')}</button></form>` : ''}
    ${can.reopen ? `<form class="card" id="reopenForm"><label>${t('reopenReason')}<textarea name="reason" maxlength="5000"></textarea></label><button type="submit">${t('reopen')}</button></form>` : ''}
    ${can.attach ? `<form class="card" id="fileForm">${fileInput()}<button type="submit" class="ghost">${t('upload')}</button></form>` : ''}
    <div class="card"><h2>${t('history')}</h2><div class="scroll">${logTable(d.logs.slice().reverse())}</div></div>`;
  const done = () => { toast(t('saved')); route(); poll(); };
  view.querySelectorAll('[data-file]').forEach(b => (b.onclick = () => run(b, () => download(b.dataset.file))));
  const solve = $('#solve');
  if (solve) solve.onclick = () => confirm(t('confirm')) && run(solve, async () => { await api('markSolved', { ticketId: id }); done(); });
  if (can.manage) {
    $('#editBtn').onclick = () => { $('#editForm').hidden = !$('#editForm').hidden; };
    $('#applyStatus').onclick = e => confirm(t('confirm')) && run(e.target, async () => { await api('changeStatus', { ticketId: id, status: $('#newStatus').value }); done(); });
    onSubmit($('#editForm'), async fd => { await api('editTicket', Object.assign({ ticketId: id }, Object.fromEntries(fd))); done(); });
  }
  const withFiles = (action, field) => async (fd, requestId) => {
    const list = pickFiles(fd);
    const r = await api(action, { ticketId: id, requestId, [field]: fd.get(field) });
    await uploadAll(list, id, r.commentId);
    done();
  };
  onSubmit($('#commentForm'), withFiles('addComment', 'message'));
  onSubmit($('#solutionForm'), withFiles('submitSolution', 'solution'));
  onSubmit($('#reopenForm'), async fd => { await api('reopenTicket', { ticketId: id, reason: fd.get('reason') }); done(); });
  onSubmit($('#fileForm'), async fd => { const list = pickFiles(fd); if (list.length && await uploadAll(list, id, '')) toast(t('saved')); route(); });
  if (S.notif.items.some(n => n.ticketId === id && !n.read)) {
    api('markRead', { ticketId: id }, true).then(n => { S.notif = n; renderTop(); }).catch(() => {});
  }
}

/* ---------- Notification center ---------- */
async function notifPage(alive) {
  const n = await api('listNotifications');
  if (!alive()) return;
  S.notif = n; renderTop();
  view.innerHTML = `${notifBanner(true)}<div class="row" style="justify-content:space-between"><h1>${t('notifications')}</h1>${n.unread ? `<button class="ghost" id="all">${t('markAll')}</button>` : ''}</div>
    <div class="card">${n.items.map((i, k) => `<a class="note ${i.read ? '' : 'unread'}" href="#/ticket/${esc(i.ticketId)}" data-n="${k}">${esc(text(i))}<div class="mute">${date(i.createdAt)}</div></a>`).join('') || `<p class="mute">${t('noNotif')}</p>`}</div>`;
  bindPerm();
  view.querySelectorAll('[data-n]').forEach(a => (a.onclick = e => { e.preventDefault(); openNotification(n.items[a.dataset.n]); }));
  const all = $('#all');
  if (all) all.onclick = () => run(all, async () => { S.notif = await api('markRead', { all: true }); route(); });
}

/* ---------- Admin ---------- */
async function reportsPage(alive) {
  const list = await api('listTickets');
  if (!alive()) return;
  const table = (title, key, label) => {
    const groups = {};
    list.forEach(x => (groups[x[key]] = groups[x[key]] || []).push(x));
    const cols = [['total', () => true], ['open', x => !SOLVED.concat('CLOSED').includes(x.status)], ['solved', x => SOLVED.includes(x.status)], ['high', x => ['HIGH', 'URGENT'].includes(x.priority)]];
    return `<div class="card"><h2>${t(title)}</h2><div class="scroll"><table><thead><tr><th></th>${cols.map(c => `<th>${t(c[0])}</th>`).join('')}</tr></thead><tbody>
      ${Object.keys(groups).map(g => `<tr><td>${esc(label(g) || '—')}</td>${cols.map(c => `<td>${groups[g].filter(c[1]).length}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  };
  view.innerHTML = `<h1>${t('reports')}</h1>${table('byCategory', 'category', catName)}${table('byDepartment', 'department', d => d)}`;
}

async function usersPage(alive) {
  let users = await api('listUsers');
  if (!alive()) return;
  const draw = u => {
    view.innerHTML = `<h1>${t('users')} (${users.length})</h1><form class="card"><h2>${u ? t('edit') : t('addUser')}</h2><div class="row">
      <label>${t('name')}<input name="name" required value="${esc(u && u.name)}"></label>
      <label>${t('email')}<input name="email" type="email" required ${u ? 'disabled' : ''} value="${esc(u && u.email)}"></label>
      <label>${t('department')}<input name="department" required value="${esc(u && u.department)}"></label>
      <label>${t('status')}<select name="status">${opt('ACTIVE', t('active'), u && u.status)}${opt('INACTIVE', t('inactive'), u && u.status)}</select></label></div>
      ${u && u.linked ? `<label><input type="checkbox" name="reset" style="width:auto"> ${t('resetLink')}</label>` : ''}
      <button type="submit">${u ? t('save') : t('add')}</button> ${u ? `<button type="button" class="ghost" id="cancel">${t('cancel')}</button>` : ''}</form>
      <div class="card scroll"><table><thead><tr>${['name', 'email', 'department', 'status', 'lastLogin'].map(k => `<th>${t(k)}</th>`).join('')}<th></th></tr></thead><tbody>
      ${users.map((r, i) => `<tr><td>${esc(r.name)} ${r.role === 'ADMIN' ? '<span class="tag">ADMIN</span>' : ''}</td><td>${esc(r.email)}</td><td>${esc(r.department)}</td><td>${t(r.status === 'ACTIVE' ? 'active' : 'inactive')}</td><td class="mute">${date(r.lastLogin)}</td><td><button class="ghost" data-u="${i}">${t('edit')}</button></td></tr>`).join('')}</tbody></table></div>`;
    view.querySelectorAll('[data-u]').forEach(b => (b.onclick = () => { draw(users[b.dataset.u]); scrollTo(0, 0); }));
    if (u) $('#cancel').onclick = () => draw();
    onSubmit($('form', view), async fd => {
      users = await api('saveUser', { userId: u && u.userId, name: fd.get('name'), email: fd.get('email'), department: fd.get('department'), status: fd.get('status'), resetGoogleLink: fd.get('reset') === 'on' });
      toast(t('saved')); draw();
    });
  };
  draw();
}

async function categoriesPage() {
  const draw = c => {
    view.innerHTML = `<h1>${t('categories')}</h1><form class="card"><h2>${c ? t('edit') : t('addCategory')}</h2><div class="row">
      <label>${t('nameBn')}<input name="nameBn" required value="${esc(c && c.nameBn)}"></label><label>${t('nameEn')}<input name="nameEn" required value="${esc(c && c.nameEn)}"></label>
      <label>${t('department')}<input name="department" value="${esc(c && c.department)}"></label><label>${t('sortOrder')}<input name="sortOrder" type="number" value="${esc(c ? c.sortOrder : S.cats.length + 1)}"></label>
      <label>${t('status')}<select name="active">${opt('1', t('active'), c && !c.active ? '0' : '1')}${opt('0', t('inactive'), c && !c.active ? '0' : '1')}</select></label></div>
      <button type="submit">${c ? t('save') : t('add')}</button> ${c ? `<button type="button" class="ghost" id="cancel">${t('cancel')}</button>` : ''}</form>
      <div class="card scroll"><table><thead><tr>${['sortOrder', 'nameBn', 'nameEn', 'department', 'status'].map(k => `<th>${t(k)}</th>`).join('')}<th></th></tr></thead><tbody>
      ${S.cats.map((r, i) => `<tr><td>${r.sortOrder}</td><td>${esc(r.nameBn)}</td><td>${esc(r.nameEn)}</td><td>${esc(r.department)}</td><td>${t(r.active ? 'active' : 'inactive')}</td><td><button class="ghost" data-c="${i}">${t('edit')}</button></td></tr>`).join('')}</tbody></table></div>`;
    view.querySelectorAll('[data-c]').forEach(b => (b.onclick = () => { draw(S.cats[b.dataset.c]); scrollTo(0, 0); }));
    if (c) $('#cancel').onclick = () => draw();
    onSubmit($('form', view), async fd => {
      S.cats = await api('saveCategory', { categoryId: c && c.categoryId, nameBn: fd.get('nameBn'), nameEn: fd.get('nameEn'), department: fd.get('department'), sortOrder: fd.get('sortOrder'), active: fd.get('active') === '1' });
      toast(t('saved')); draw();
    });
  };
  draw();
}

async function logsPage(alive) {
  view.innerHTML = `<h1>${t('logs')}</h1><form class="card row"><input name="q" type="search" style="flex:1" placeholder="${t('ticketId')} / ${t('actor')} / ${t('action')}"><button type="submit">${t('refresh')}</button></form><div class="card scroll" id="logs"></div>`;
  const load = async q => { const l = await api('listLogs', { query: q, limit: 300 }); if (alive()) $('#logs').innerHTML = logTable(l, true); };
  onSubmit($('form', view), fd => load(fd.get('q')));
  await load('');
}

if (S.token) start().catch(e => { toast(e.message, true); if (S.token) renderLogin(); });
else renderLogin();
})();
