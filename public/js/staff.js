import { api, toApiError } from './api.js';
import { h, fmtDate, timeRange, todayStr, loadingBlock, emptyBlock, errorBlock, setBusy, toast, confirmDialog, installGlobalErrorToast } from './ui.js';
installGlobalErrorToast();

const $ = id => document.getElementById(id);
const SESSION_KEY = 'sr_staff';
// sessionStorage: the login ends when the tab closes. (Trade-off: any script on this page could read it, which is why the page loads no third-party scripts.)
const session = {
  get() { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; } },
  set(v) { sessionStorage.setItem(SESSION_KEY, JSON.stringify(v)); },
  clear() { sessionStorage.removeItem(SESSION_KEY); },
};
const STATUS = { confirmed: 'Confirmed', seated: 'Seated', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show' };
const SOURCE = { online: 'Online', phone: 'Phone', walk_in: 'Walk-in' };
const filters = { q: '', date: todayStr(), status: '', per_page: 20, page: 1 };
let abort = null, firstLoad = true;

// ---------- views ----------
function showLogin(note, isError) {
  $('dash-view').hidden = true; $('login-view').hidden = false;
  $('who').hidden = $('signout').hidden = true;
  const n = $('login-note'); n.textContent = note || 'Sign in to see and manage bookings.'; n.style.removeProperty('color');
  if (isError) n.className = 'err'; else n.className = 'hint';
  $('email').focus();
}
function showDash(s) {
  $('login-view').hidden = true; $('dash-view').hidden = false;
  $('who').hidden = $('signout').hidden = false; $('who').textContent = `${s.name} (${s.role})`;
  firstLoad = true; loadBookings();
}
function endSession(message) { session.clear(); if (abort) abort.abort(); showLogin(message, !!message); }

// ---------- login ----------
const lf = $('login-form');
function lErr(boxId, msg) { const b = $(boxId); b.classList.toggle('has-error', !!msg); const p = b.querySelector('.err'); p.hidden = !msg; p.textContent = msg || ''; }
lf.addEventListener('submit', async ev => {
  ev.preventDefault();
  const email = $('email').value.trim(), password = $('password').value;
  lErr('l-email', ''); lErr('l-pass', ''); $('login-error').hidden = true;
  let bad = false;
  if (!email) { lErr('l-email', 'Enter your email.'); bad = true; }
  if (!password) { lErr('l-pass', 'Enter your password.'); bad = true; }
  if (bad) return;
  const btn = $('login-btn'); setBusy(btn, true, 'Signing in…');
  try {
    const r = await api('/staff/auth/login', { method: 'POST', body: { email, password } });
    session.set({ token: r.token, name: r.user.name, role: r.user.role });
    $('password').value = ''; showDash(session.get());
  } catch (e) {
    const err = toApiError(e);
    const text = err.status === 401 ? 'Wrong email or password.' : err.message + (err.requestId ? ` (ref ${err.requestId})` : '');
    const box = $('login-error'); box.textContent = text; box.hidden = false;
  } finally { setBusy(btn, false); }
});
$('signout').addEventListener('click', async () => {
  const s = session.get();
  if (s) { try { await api('/staff/auth/logout', { method: 'POST', token: s.token }); } catch { /* token is dropped locally either way */ } }
  endSession(); toast('Signed out');
});

// ---------- filters ----------
const dateEl = $('f-date'); dateEl.value = filters.date;
let timer;
$('q').addEventListener('input', e => { clearTimeout(timer); timer = setTimeout(() => { filters.q = e.target.value.trim(); filters.page = 1; loadBookings(); }, 300); });
dateEl.addEventListener('change', () => { filters.date = dateEl.value; filters.page = 1; loadBookings(); });
$('f-status').addEventListener('change', e => { filters.status = e.target.value; filters.page = 1; loadBookings(); });
$('f-per').addEventListener('change', e => { filters.per_page = Number(e.target.value); filters.page = 1; loadBookings(); });
$('btn-today').addEventListener('click', () => { dateEl.value = filters.date = todayStr(); filters.page = 1; loadBookings(); });
$('btn-clear').addEventListener('click', () => { dateEl.value = filters.date = ''; filters.page = 1; loadBookings(); });
$('filters').addEventListener('submit', e => e.preventDefault());
function resetAll() {
  Object.assign(filters, { q: '', date: '', status: '', page: 1 }); $('q').value = ''; dateEl.value = ''; $('f-status').value = ''; loadBookings();
}

// ---------- bookings table ----------
async function loadBookings() {
  const s = session.get(); if (!s) return showLogin();
  if (abort) abort.abort();
  const ctl = abort = new AbortController();
  const box = $('results');
  $('h-dash').textContent = filters.date ? `Bookings for ${fmtDate(filters.date)}` : 'All bookings';
  if (firstLoad || !box.querySelector('.tablewrap')) box.replaceChildren(loadingBlock('Loading bookings…')); else box.classList.add('is-loading');
  box.setAttribute('aria-busy', 'true');
  const p = new URLSearchParams({ page: filters.page, per_page: filters.per_page });
  for (const k of ['q', 'date', 'status']) if (filters[k]) p.set(k, filters[k]);
  try {
    const r = await api('/staff/bookings?' + p, { token: s.token, signal: ctl.signal });
    if (ctl !== abort) return;
    firstLoad = false; box.classList.remove('is-loading'); box.setAttribute('aria-busy', 'false');
    const pages = Math.max(1, Math.ceil(r.meta.total / r.meta.per_page));
    if (r.meta.total > 0 && r.data.length === 0 && filters.page > 1) { filters.page = pages; return loadBookings(); }   // e.g. last row of the last page was cancelled
    render(r, pages);
  } catch (e) {
    if (e.name === 'AbortError') return;
    box.classList.remove('is-loading'); box.setAttribute('aria-busy', 'false');
    const err = toApiError(e);
    if (err.status === 401) return endSession('Your session ended. Sign in again.');
    $('count-line').textContent = '';
    box.replaceChildren(errorBlock(err, { title: "Couldn't load bookings", onRetry: loadBookings }));
  }
}

function render(r, pages) {
  const box = $('results'), { total, page, per_page } = r.meta;
  if (!total) {
    $('count-line').textContent = '0 bookings';
    const filtered = filters.q || filters.date || filters.status;
    box.replaceChildren(emptyBlock(filtered ? 'No bookings match these filters' : 'No bookings yet', filtered ? 'Try another date, clear the search, or look at all dates.' : 'Bookings will appear here as guests book.',
      filtered ? h('button', { type: 'button', class: 'btn btn-secondary', onclick: resetAll }, 'Clear filters') : null));
    return;
  }
  const from = (page - 1) * per_page + 1, to = from + r.data.length - 1;
  $('count-line').textContent = `Showing ${from}–${to} of ${total}`;
  const showDate = !filters.date;
  const head = h('tr', {}, showDate && h('th', { scope: 'col' }, 'Date'), ...['Seating', 'Guest', 'Party', 'Table', 'Source', 'Status', 'Code', ''].map(t => h('th', { scope: 'col' }, t)));
  const rows = r.data.map(b => h('tr', {},
    showDate && h('td', { class: 'num' }, fmtDate(b.date, false)),
    h('td', { class: 'num' }, timeRange(b.start_time, b.end_time)),
    h('td', {}, b.guest_name, h('span', { class: 'sub' }, b.guest_phone || 'No phone'), b.special_requests && h('span', { class: 'sub' }, '“' + b.special_requests + '”')),
    h('td', { class: 'num' }, String(b.party_size)),
    h('td', {}, b.table ? b.table.label : '—'),
    h('td', { class: 'src' }, SOURCE[b.source] || b.source),
    h('td', {}, h('span', { class: 'badge st-' + b.status }, STATUS[b.status] || b.status)),
    h('td', { class: 'refcode' }, b.reference_code),
    h('td', {}, b.status === 'confirmed' && h('button', { type: 'button', class: 'btn btn-secondary btn-small', 'aria-label': `Cancel booking for ${b.guest_name}`, onclick: () => cancel(b) }, 'Cancel'))));
  const table = h('div', { class: 'tablewrap' }, h('table', {}, h('caption', { class: 'sr-only' }, 'Bookings'), h('thead', {}, head), h('tbody', {}, rows)));
  const pager = h('div', { class: 'pager' }, h('span', { class: 'fine' }, `Page ${page} of ${pages}`),
    h('div', { class: 'btns' },
      h('button', { type: 'button', class: 'btn btn-secondary btn-small', disabled: page <= 1, onclick: () => { filters.page = page - 1; loadBookings(); } }, 'Previous'),
      h('button', { type: 'button', class: 'btn btn-secondary btn-small', disabled: page >= pages, onclick: () => { filters.page = page + 1; loadBookings(); } }, 'Next')));
  box.replaceChildren(table, pager);
}

function cancel(b) {
  const s = session.get();
  confirmDialog({ title: 'Cancel this booking?', text: `${b.guest_name}, party of ${b.party_size}, ${fmtDate(b.date)} at ${timeRange(b.start_time, b.end_time)} (${b.reference_code}). The table is released.`,
    confirmLabel: 'Cancel booking', reasonLabel: 'Reason',
    onConfirm: reason => api(`/staff/bookings/${b.id}/status`, { method: 'POST', token: s.token, body: reason ? { status: 'cancelled', reason } : { status: 'cancelled' } }) })
    .then(done => { if (done) { toast(`Booking ${b.reference_code} cancelled`); loadBookings(); } });
}

// ---------- start ----------
const s = session.get();
if (s) showDash(s); else showLogin();
