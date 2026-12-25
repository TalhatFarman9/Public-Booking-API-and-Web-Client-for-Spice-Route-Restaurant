import { api, toApiError } from './api.js';
import { h, fmtDate, timeRange, time12, todayStr, addDaysStr, loadingBlock, emptyBlock, errorBlock, setBusy, toast, copyText, confirmDialog, installGlobalErrorToast } from './ui.js';
installGlobalErrorToast();

const $ = id => document.getElementById(id);
const state = { date: '', party: 2, slots: [], slot: null, abort: null };
const NAME_RE = /^.{2,80}$/, PHONE_RE = /^(\+92|0)3\d{9}$/, EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- step 1: date and party ----------
const dateInput = $('date'), partySel = $('party');
dateInput.min = todayStr(); dateInput.max = addDaysStr(todayStr(), 60); dateInput.value = state.date = todayStr();
for (let i = 1; i <= 12; i++) partySel.append(h('option', { value: i }, i === 1 ? '1 guest' : `${i} guests`));
partySel.value = String(state.party);
dateInput.addEventListener('change', () => {
  if (!dateInput.value || dateInput.value < dateInput.min || dateInput.value > dateInput.max) { showSlots(emptyBlock('Pick a date in the next 60 days', 'Bookings open from today up to 60 days ahead.')); return; }
  state.date = dateInput.value; loadSlots();
});
partySel.addEventListener('change', () => { state.party = Number(partySel.value); loadSlots(); });

// ---------- step 2: free seatings ----------
function showSlots(node) { const box = $('slots'); box.setAttribute('aria-busy', 'false'); box.replaceChildren(node); }
function level(left) { return left >= 20 ? 3 : left >= 8 ? 2 : left > 0 ? 1 : 0; }
const LEVEL_TEXT = ['Fully booked', 'Last few tables', 'Filling up', 'Plenty of space'];

async function loadSlots() {
  if (state.abort) state.abort.abort();                       // a newer date/party choice replaces the old request
  const ctl = state.abort = new AbortController();
  state.slot = null; updateSummary(); $('err-slot').hidden = true;
  $('slots').setAttribute('aria-busy', 'true'); $('slots').replaceChildren(loadingBlock('Checking free seatings…'));
  try {
    const data = await api(`/availability?date=${state.date}&party_size=${state.party}`, { signal: ctl.signal });
    if (ctl !== state.abort) return;
    state.slots = data.slots; renderSlots();
  } catch (e) {
    if (e.name === 'AbortError') return;
    showSlots(errorBlock(toApiError(e), { title: "Couldn't load seatings", onRetry: loadSlots }));
  }
}

function renderSlots() {
  if (!state.slots.length) {
    const tomorrow = state.date === todayStr() ? h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => { dateInput.value = state.date = addDaysStr(todayStr(), 1); loadSlots(); } }, 'See tomorrow') : null;
    showSlots(emptyBlock('No seatings for this day', `There is no free seating for ${state.party} ${state.party === 1 ? 'guest' : 'guests'} on ${fmtDate(state.date)}. Try another date or a smaller party.`, tomorrow));
    return;
  }
  const groups = [['Lunch', s => s.start_time < '17:00'], ['Dinner', s => s.start_time >= '17:00']];
  const out = [];
  for (const [label, test] of groups) {
    const list = state.slots.filter(test); if (!list.length) continue;
    out.push(h('p', { class: 'meal' }, label), h('div', { class: 'slots', role: 'radiogroup', 'aria-label': label + ' seatings' }, list.map(slotEl)));
  }
  showSlots(h('div', {}, out));
}

function slotEl(s) {
  const lv = level(s.seats_left), off = !s.available;
  const meta = off ? (s.seats_left > 0 ? 'Too close to start. Please phone us.' : LEVEL_TEXT[0]) : `${LEVEL_TEXT[lv]} · ${s.seats_left} seats left`;
  const input = h('input', { type: 'radio', name: 'slot', value: s.slot_id, disabled: off, 'aria-label': `${timeRange(s.start_time, s.end_time)}, ${meta}`,
    onchange: () => { state.slot = s; $('err-slot').hidden = true; updateSummary(); } });
  return h('label', { class: 'slot' + (off ? ' is-off' : '') }, input,
    h('div', { class: 'slot-card' }, h('span', { class: 'slot-time' }, timeRange(s.start_time, s.end_time)), h('span', { class: 'slot-meta' }, meta),
      h('span', { class: 'meter', 'data-level': String(off ? 0 : lv), 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))));
}

// ---------- ticket + summary ----------
function updateSummary(booked) {
  const rows = $('ticket-rows'); rows.replaceChildren();
  const add = (k, v) => rows.append(h('dt', {}, k), h('dd', {}, v));
  const ticket = $('ticket');
  ticket.classList.toggle('is-booked', !!booked);
  $('ticket-title').textContent = booked ? 'Table booked' : 'Your table';
  add('Date', fmtDate(state.date)); add('Guests', String(state.party));
  add('Seating', state.slot ? timeRange(state.slot.start_time, state.slot.end_time) : 'Not chosen yet');
  $('ticket-foot').replaceChildren(booked ? h('span', { class: 'ticket-code' }, booked) : 'Pick a seating and we will hold it once you confirm.');
  $('summary-line').textContent = state.slot ? `${time12(state.slot.start_time)} · ${fmtDate(state.date)} · ${state.party} ${state.party === 1 ? 'guest' : 'guests'}` : 'Pick a seating to continue.';
  $('submit').disabled = !state.slot;
}

// ---------- step 3: form ----------
const form = $('booking-form');
$('special_requests').addEventListener('input', e => { $('notes-count').textContent = `${e.target.value.length} / 300`; });
const FIELD_BOX = { guest_name: 'f-name', guest_phone: 'f-phone', guest_email: 'f-email', special_requests: 'f-notes' };
function fieldError(boxId, message) {
  const box = $(boxId), p = box.querySelector('.err');
  box.classList.toggle('has-error', !!message); p.hidden = !message; p.textContent = message || '';
  const input = box.querySelector('input,textarea'); if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
}
// An error disappears as soon as the person starts fixing that field.
for (const [name, box] of Object.entries(FIELD_BOX)) form.elements[name].addEventListener('input', () => fieldError(box, ''));
function clearErrors() { Object.values(FIELD_BOX).forEach(b => fieldError(b, '')); $('err-slot').hidden = true; $('form-error').hidden = true; }
function validate() {
  const e = {}, v = n => form.elements[n].value.trim();
  if (!state.slot) e.slot = 'Choose a seating first.';
  if (!NAME_RE.test(v('guest_name'))) e.guest_name = 'Enter your name (2 to 80 characters).';
  if (!PHONE_RE.test(v('guest_phone').replace(/[\s-]/g, ''))) e.guest_phone = 'Enter a Pakistani mobile number like 0300 1234567.';
  if (v('guest_email') && !EMAIL_RE.test(v('guest_email'))) e.guest_email = 'Enter a valid email or leave it empty.';
  return e;
}
function showFieldErrors(e) {
  for (const [k, b] of Object.entries(FIELD_BOX)) fieldError(b, e[k] || '');
  if (e.slot) { $('err-slot').textContent = e.slot; $('err-slot').hidden = false; }
  const first = e.slot ? $('slots') : Object.keys(FIELD_BOX).find(k => e[k]);
  if (first) (typeof first === 'string' ? form.elements[first] : first).scrollIntoView({ block: 'center' });
  if (typeof first === 'string') form.elements[first].focus();
}

form.addEventListener('submit', async ev => {
  ev.preventDefault(); clearErrors();
  const errs = validate(); if (Object.keys(errs).length) { showFieldErrors(errs); return; }
  const body = { slot_id: state.slot.slot_id, party_size: state.party, guest_name: form.elements.guest_name.value.trim(), guest_phone: form.elements.guest_phone.value.trim() };
  if (form.elements.guest_email.value.trim()) body.guest_email = form.elements.guest_email.value.trim();
  if (form.elements.special_requests.value.trim()) body.special_requests = form.elements.special_requests.value.trim();
  const btn = $('submit'); setBusy(btn, true, 'Booking…');
  try {
    const b = await api('/bookings', { method: 'POST', body });
    const saved = { booking: b, token: b.manage_token };
    sessionStorage.setItem('sr_last_booking', JSON.stringify(saved));
    showConfirmation(saved);
  } catch (e) {
    const err = toApiError(e); setBusy(btn, false); btn.disabled = !state.slot;
    if (err.status === 422 && Array.isArray(err.details)) {
      const map = {}; let other = [];
      for (const d of err.details) { if (FIELD_BOX[d.field]) map[d.field] = d.issue; else if (d.field === 'slot_id') map.slot = 'Choose a seating first.'; else other.push(`${d.field}: ${d.issue}`); }
      showFieldErrors(map); if (other.length) banner(other.join('. '));
    } else if (['SLOT_FULL', 'SLOT_CLOSED', 'BOOKING_CUTOFF_PASSED'].includes(err.code)) {
      banner(err.code === 'SLOT_FULL' ? 'That seating just filled up. Choose another time.' : err.message); loadSlots();
    } else banner(err.message + (err.requestId ? ` (ref ${err.requestId})` : ''));
  }
});
function banner(text) { const b = $('form-error'); b.textContent = text; b.hidden = false; b.scrollIntoView({ block: 'center' }); }

// ---------- confirmation ----------
function detailList(b) {
  return h('dl', { class: 'details' },
    h('dt', {}, 'Date'), h('dd', {}, fmtDate(b.slot.date)), h('dt', {}, 'Seating'), h('dd', {}, timeRange(b.slot.start_time, b.slot.end_time)),
    h('dt', {}, 'Guests'), h('dd', {}, String(b.party_size)), h('dt', {}, 'Name'), h('dd', {}, b.guest_name), h('dt', {}, 'Mobile'), h('dd', {}, b.guest_phone),
    b.special_requests && [h('dt', {}, 'Requests'), h('dd', {}, b.special_requests)]);
}
function showConfirmation({ booking: b, token }) {
  $('booking-view').hidden = true;
  const view = $('confirm-view'); view.hidden = false;
  view.replaceChildren(
    h('h1', { id: 'h-done' }, 'Table booked'),
    h('p', { class: 'lede' }, `We are holding your table, ${b.guest_name.split(' ')[0]}. Show this code when you arrive.`),
    h('div', { class: 'code-box' }, h('div', {}, h('span', { class: 'label' }, 'Booking code'), h('span', { class: 'code', id: 'conf-code' }, b.reference_code)),
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => copyText(b.reference_code, 'Booking code copied') }, 'Copy code')),
    detailList(b),
    token && h('div', { class: 'token-box' }, h('strong', {}, 'Keep your booking token'), h('code', {}, token),
      h('p', { class: 'fine' }, 'You need this token with your code to change or cancel the booking. We cannot show it again.'),
      h('button', { type: 'button', class: 'btn btn-secondary btn-small', onclick: () => copyText(token, 'Token copied') }, 'Copy token')),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn btn-danger', onclick: () => cancelBooking(b.reference_code, token, () => { sessionStorage.removeItem('sr_last_booking'); toast('Booking cancelled'); resetFlow(); }) }, 'Cancel this booking'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: resetFlow }, 'Book another table')));
  window.scrollTo(0, 0); $('h-done').tabIndex = -1; $('h-done').focus();
}
function resetFlow() {
  $('confirm-view').hidden = true; $('booking-view').hidden = false; form.reset(); $('notes-count').textContent = '0 / 300'; clearErrors();
  sessionStorage.removeItem('sr_last_booking'); loadSlots();
}
function cancelBooking(ref, token, after) {
  return confirmDialog({ title: 'Cancel this booking?', text: `Booking ${ref} will be cancelled and the table released.`, confirmLabel: 'Cancel booking', reasonLabel: 'Reason',
    onConfirm: reason => api(`/bookings/${ref}/cancel`, { method: 'POST', manageToken: token, body: reason ? { reason } : {} }) }).then(done => { if (done) after(); });
}

// ---------- find / cancel an existing booking ----------
$('manage-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const ref = $('m-ref').value.trim().toUpperCase(), token = $('m-token').value.trim(), out = $('manage-result');
  if (!ref || !token) { out.replaceChildren(errorBlock({ message: 'Enter both your booking code and your booking token.' }, { title: 'Missing details' })); return; }
  const btn = $('m-find'); setBusy(btn, true, 'Searching…'); out.replaceChildren(loadingBlock('Looking for your booking…'));
  try {
    const b = await api(`/bookings/${encodeURIComponent(ref)}`, { manageToken: token });
    const card = h('div', { class: 'found' }, h('p', {}, h('strong', {}, b.reference_code), ' ', h('span', { class: 'badge st-' + b.status }, b.status.replace('_', '-'))), detailList(b),
      b.status === 'confirmed' && h('button', { type: 'button', class: 'btn btn-danger', onclick: () => cancelBooking(ref, token, () => { toast('Booking cancelled'); $('manage-form').requestSubmit(); }) }, 'Cancel this booking'));
    out.replaceChildren(card);
  } catch (e) {
    const err = toApiError(e);
    out.replaceChildren(errorBlock(err.status === 404 ? { message: "We couldn't find a booking with that code and token. Check both and try again." } : err.status === 401 ? { message: 'Enter your booking token.' } : err, { title: err.status === 404 || err.status === 401 ? 'No booking found' : "Couldn't look up the booking" }));
  } finally { setBusy(btn, false); }
});

// ---------- start ----------
updateSummary();
try {
  const saved = JSON.parse(sessionStorage.getItem('sr_last_booking') || 'null');
  if (saved && saved.booking) showConfirmation(saved); else loadSlots();
} catch { loadSlots(); }
