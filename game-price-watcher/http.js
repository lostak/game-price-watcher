// JSON fetch with a timeout and a few retries, so one slow or rate-limited Gametime response doesn't blank a whole check.
// Retries network errors, timeouts, 408, 429 and 5xx (backing off 1 s, 2 s, …; a Retry-After header up to 10 s wins).
// Other statuses (404, 403, …) fail at once: retrying won't change them.
'use strict';
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** opts: { tries = 3, timeoutMs = 20000, backoffMs = 1000, label, fetchImpl = fetch, wait = sleep, log } */
async function fetchJson(url, headers = {}, opts = {}) {
  const { tries = 3, timeoutMs = 20000, backoffMs = 1000, label = 'fetch', fetchImpl = fetch, wait = sleep, log = () => {} } = opts;
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    let delay = backoffMs * 2 ** (attempt - 1);
    try {
      const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok) return await r.json();
      lastErr = new Error(`${label} ${r.status} ${String(url).slice(0, 80)}`);
      if (!RETRY_STATUS.has(r.status)) throw Object.assign(lastErr, { final: true });
      const ra = Number(r.headers && r.headers.get && r.headers.get('retry-after'));
      if (ra > 0) delay = Math.min(ra * 1000, 10000);
    } catch (e) {
      if (e.final) throw e;
      lastErr = e.name === 'TimeoutError' ? new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s ${String(url).slice(0, 80)}`) : e;
      if (e instanceof SyntaxError) throw new Error(`${label} sent a non-JSON reply ${String(url).slice(0, 80)}`);
    }
    if (attempt < tries) { log(`${lastErr.message} – retry ${attempt}/${tries - 1} in ${delay} ms`); await wait(delay); }
  }
  throw lastErr;
}
module.exports = { fetchJson, RETRY_STATUS };
