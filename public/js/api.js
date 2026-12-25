// The only place the client talks to the server. Every failure becomes an ApiError with a message a guest can read.
const BASE = '/api/v1';

export class ApiError extends Error {
  constructor({ status = 0, code = 'ERROR', message = 'Something went wrong.', details = null, requestId = null } = {}) {
    super(message);
    Object.assign(this, { status, code, details, requestId });
  }
}
export function toApiError(e) {
  return e instanceof ApiError ? e : new ApiError({ code: 'CLIENT_BUG', message: 'Something unexpected went wrong on this page. Reload and try again.' });
}

export async function api(path, { method = 'GET', body, token, manageToken, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (manageToken) headers['X-Manage-Token'] = manageToken;

  let res;
  try {
    res = await fetch(BASE + path, { method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    if (e.name === 'AbortError') throw e;                       // caller cancelled on purpose
    throw new ApiError({ code: 'NETWORK', message: "Can't reach the booking server. Check that it is running and that you are online, then try again." });
  }
  const requestId = res.headers.get('X-Request-Id');
  let data = null;
  if (res.status !== 204) { try { data = await res.json(); } catch { data = null; } }

  if (res.ok) {
    if (res.status !== 204 && data === null) throw new ApiError({ status: res.status, code: 'BAD_RESPONSE', message: 'The server sent an answer this page cannot read. Try again.', requestId });
    return data;
  }
  const err = data && data.error;
  if (res.status >= 500 || !err) {
    throw new ApiError({ status: res.status, code: err ? err.code : 'BAD_RESPONSE', requestId: (err && err.request_id) || requestId,
      message: res.status >= 500 ? 'The booking system had a problem. Try again in a moment.' : `Unexpected answer from the server (${res.status}).` });
  }
  throw new ApiError({ status: res.status, code: err.code, details: err.details || null, requestId: err.request_id || requestId,
    message: res.status === 429 ? 'Too many requests. Wait a minute and try again.' : err.message });
}
