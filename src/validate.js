// Small hand-written validation helpers. Each rule returns {ok: value} or {bad: "message"}.
const { ApiError } = require('./errors');
const ok = value => ({ ok: value }), bad = msg => ({ bad: msg });
// Control characters (NUL, bell, escape...) have no place in names or notes. NUL in particular ends a string early in the SQLite C code.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const hasControl = v => CONTROL.test(v);

const int = (min, max) => v => {
  if (typeof v !== 'number' || !Number.isInteger(v)) return bad('must be an integer');
  return v < min || v > max ? bad(`must be between ${min} and ${max}`) : ok(v);
};
const str = (min, max) => v => {
  if (typeof v !== 'string') return bad('must be a string');
  if (hasControl(v)) return bad('must not contain control characters');
  const t = v.trim();
  return t.length < min || t.length > max ? bad(min ? `must be ${min}-${max} characters` : `must be at most ${max} characters`) : ok(t);
};
// Like str() but without trimming: used for passwords, where spaces are part of the secret.
const raw = (min, max) => v => typeof v !== 'string' ? bad('must be a string') : v.length < min || v.length > max ? bad(`must be ${min}-${max} characters`) : ok(v);
const phone = () => v => {
  if (typeof v !== 'string') return bad('must be a string');
  if (hasControl(v)) return bad('must not contain control characters');
  const c = v.replace(/[\s-]/g, '');
  if (!/^(\+92|0)3\d{9}$/.test(c)) return bad('must be a Pakistani mobile number like 03001234567 or +923001234567');
  return ok('+92' + c.replace(/^(\+92|0)/, ''));
};
const email = () => v => {
  if (typeof v !== 'string') return bad('must be a string');
  if (hasControl(v)) return bad('must not contain control characters');
  const t = v.trim();
  return t.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? bad('must be a valid email address (max 120 characters)') : ok(t);
};
const oneOf = vals => v => vals.includes(v) ? ok(v) : bad(`must be one of: ${vals.join(', ')}`);

function validationError(details) { return new ApiError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', details); }

// rules: { field: { rule, required?, nullable?, emptyToNull? } }
function parseBody(input, rules, { partial = false } = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw validationError([{ field: 'body', issue: 'must be a JSON object' }]);
  const details = [], out = {};
  // Object.hasOwn, not `in`: `in` also finds inherited names such as constructor and __proto__, which would slip through as "known" fields.
  for (const k of Object.keys(input)) if (!Object.hasOwn(rules, k)) details.push({ field: k, issue: 'unknown or not allowed field' });
  for (const [k, r] of Object.entries(rules)) {
    const v = input[k];
    if (v === undefined) { if (r.required && !partial) details.push({ field: k, issue: 'is required' }); continue; }
    if (v === null) { if (r.nullable) out[k] = null; else details.push({ field: k, issue: 'must not be null' }); continue; }
    const res = r.rule(v);
    if (res.bad) { details.push({ field: k, issue: res.bad }); continue; }
    out[k] = r.emptyToNull && res.ok === '' ? null : res.ok;
  }
  if (partial && !details.length && !Object.keys(out).length)
    details.push({ field: 'body', issue: 'send at least one field to change' });
  if (details.length) throw validationError(details);
  return out;
}

// Query-string values arrive as strings; problems are 400 (bad request), not 422.
function queryError(details) { return new ApiError(400, 'INVALID_QUERY', 'One or more query parameters are invalid', details); }

module.exports = { hasControl, int, str, raw, phone, email, oneOf, parseBody, validationError, queryError };
