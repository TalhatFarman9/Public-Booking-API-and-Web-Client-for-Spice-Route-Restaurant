// Small DOM helpers. Text is always inserted with textContent, never innerHTML, so API data cannot inject markup.
import { ApiError, toApiError } from './api.js';

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const pad = n => String(n).padStart(2, '0');
export const dateToStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = () => dateToStr(new Date());
export const addDaysStr = (s, n) => { const [y, m, d] = s.split('-').map(Number); return dateToStr(new Date(y, m - 1, d + n)); };
export function fmtDate(s, long = true) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', long ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
}
function parts(t) { const hh = Number(t.slice(0, 2)); return { h: hh % 12 || 12, m: t.slice(3, 5), s: hh >= 12 ? 'pm' : 'am' }; }
export function timeRange(a, b) {
  const x = parts(a), y = parts(b);
  return `${x.h}:${x.m}${x.s === y.s ? '' : ' ' + x.s} – ${y.h}:${y.m} ${y.s}`;
}
export const time12 = t => { const x = parts(t); return `${x.h}:${x.m} ${x.s}`; };

// ----- states: every API call shows one of these, so the page is never blank -----
export const loadingBlock = label => h('div', { class: 'state state-loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', {}, label));
export const emptyBlock = (title, text, action) => h('div', { class: 'state state-empty' }, h('p', { class: 'state-title' }, title), text && h('p', {}, text), action);
export function errorBlock(err, { title = 'Something went wrong', onRetry } = {}) {
  return h('div', { class: 'state state-error', role: 'alert' },
    h('p', { class: 'state-title' }, title),
    h('p', {}, err.message),
    err.requestId && h('p', { class: 'fine' }, 'Reference for the restaurant: ', h('code', {}, err.requestId)),
    onRetry && h('button', { type: 'button', class: 'btn btn-secondary', onclick: onRetry }, 'Try again'));
}

export function setBusy(btn, busy, busyLabel) {
  if (busy) { btn.dataset.label = btn.textContent; btn.disabled = true; btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), busyLabel); }
  else { btn.disabled = false; btn.textContent = btn.dataset.label || btn.textContent; }
}

export function toast(message, kind = 'ok') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: 'toast' + (kind === 'bad' ? ' bad' : ''), role: kind === 'bad' ? 'alert' : 'status' }, message);
  box.append(t);
  setTimeout(() => t.remove(), 5500);
}

export async function copyText(text, okMsg = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch {
    const ta = h('textarea', { 'aria-hidden': 'true' }); ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast(okMsg); } catch { toast('Could not copy. Select the text and copy it by hand.', 'bad'); }
    ta.remove();
  }
}

// A modal that runs an async action. If the action fails, the error shows inside the dialog and the person can retry.
export function confirmDialog({ title, text, confirmLabel, cancelLabel = 'Keep booking', reasonLabel, onConfirm }) {
  return new Promise(resolve => {
    const reason = reasonLabel && h('input', { id: 'dlg-reason', type: 'text', maxlength: '200', autocomplete: 'off' });
    const msg = h('p', { class: 'err', role: 'alert', hidden: true });
    const keep = h('button', { type: 'button', class: 'btn btn-secondary' }, cancelLabel);
    const go = h('button', { type: 'button', class: 'btn btn-danger' }, confirmLabel);
    const dlg = h('dialog', { 'aria-labelledby': 'dlg-title' },
      h('h2', { id: 'dlg-title' }, title), h('p', {}, text),
      reasonLabel && h('div', { class: 'field' }, h('label', { for: 'dlg-reason' }, reasonLabel, ' ', h('span', { class: 'opt' }, '(optional)')), reason),
      msg, h('div', { class: 'actions' }, keep, go));
    let done = false;
    keep.addEventListener('click', () => dlg.close());
    dlg.addEventListener('cancel', e => { if (go.disabled) e.preventDefault(); });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(done); });
    go.addEventListener('click', async () => {
      msg.hidden = true; keep.disabled = true; setBusy(go, true, 'Cancelling…');
      try { await onConfirm(reason ? reason.value.trim() : undefined); done = true; dlg.close(); }
      catch (e) { const err = toApiError(e); msg.textContent = err.message + (err.requestId ? ` (ref ${err.requestId})` : ''); msg.hidden = false; keep.disabled = false; setBusy(go, false); }
    });
    document.body.append(dlg); dlg.showModal();
  });
}

// Last safety net: if any script error slips through, tell the person instead of failing silently.
export function installGlobalErrorToast() {
  window.addEventListener('error', () => toast('Something broke on this page. Reload it and try again.', 'bad'));
  window.addEventListener('unhandledrejection', e => { if (!(e.reason && e.reason.name === 'AbortError')) toast('Something broke on this page. Reload it and try again.', 'bad'); });
}
export { ApiError };
