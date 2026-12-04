// What every online source adapter shares: the error a failure becomes (its code is what the interface names), and a
// request with a time limit and the listener's cancel, answered as JSON or bytes.
class SourceError extends Error {
  /** code: signed-out | cooldown | locked | preview | gone | network | service | canceled | verify | region */
  constructor(code, detail) {
    super(code + (detail ? ': ' + detail : ''));
    this.code = code;
  }
}

/** a request that has not answered by then has failed */
const TIMEOUT_MS = 15000;

/** One request. Network failures and the listener's cancel become SourceErrors; any HTTP status is returned. */
async function send(fetch, url, init = {}, signal) {
  try {
    return await fetch(url, {
      redirect: 'error',
      ...init,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (signal?.aborted) throw new SourceError('canceled');
    throw new SourceError('network', error?.name);
  }
}
/** The answer's JSON (a body that is not JSON is the service failing). */
async function jsonOf(response, signal) {
  try {
    return await response.json();
  } catch {
    if (signal?.aborted) throw new SourceError('canceled');
    throw new SourceError('service', 'body ' + response.status);
  }
}
/** the cookies an answer set, by name */
function setCookies(response) {
  const out = {};
  for (const line of response.headers.getSetCookie?.() ?? []) {
    const pair = line.split(';', 1)[0];
    const at = pair.indexOf('=');
    if (at > 0) {
      const value = pair.slice(at + 1).trim();
      if (value) out[pair.slice(0, at).trim()] = value;
    }
  }
  return out;
}
/** a picture address the page may load: https only, on one of the hosts given */
function safeImageOn(u, hosts) {
  if (typeof u !== 'string' || !u) return '';
  try {
    const url = new URL(u.startsWith('//') ? 'https:' + u : u.replace(/^http:/, 'https:'));
    if (url.protocol !== 'https:' || !hosts.test(url.hostname)) return '';
    return url.href;
  } catch {
    return '';
  }
}
/** the first of `keys` that `o` has a value for */
function pick(o, ...keys) {
  for (const k of keys) {
    const v = o?.[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

module.exports = { SourceError, TIMEOUT_MS, send, jsonOf, setCookies, safeImageOn, pick };
