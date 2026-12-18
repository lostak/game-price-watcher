// Off-desktop alarm for the always-on desktop PC, run by .github/workflows/desktop-pulse.yml in
// this PUBLIC repo, whose Actions minutes are free (the private repos' hosted Actions stopped in Dec 2026, billing).
// The desktop sets the repo variable DESKTOP_PULSE to the UTC time it last checked in (every 30 minutes). When
// that's 3+ hours old the run fails, and GitHub emails the repo owner "Run failed" (no secrets, no Discord token needed
// here). Prints only the age: no job names or anything personal goes into this public repo's logs.
'use strict';
const MAX_HOURS = 3;

// value: "<UTC ISO>" (anything after a "|" is ignored). Returns { ok, hours, text }.
function verdict(value, nowMs, maxHours = MAX_HOURS) {
  const v = String(value || '').trim();
  if (!v) return { ok: true, hours: null, text: 'desktop pulse: not set up yet (DESKTOP_PULSE is empty)' };
  const at = Date.parse(v.split('|')[0].trim());
  if (!Number.isFinite(at)) return { ok: false, hours: null, text: 'desktop pulse: DESKTOP_PULSE is not a time, so the desktop check-in is broken' };
  const hours = Math.max(0, (nowMs - at) / 3600000);
  const h = hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`;
  if (hours >= maxHours) return { ok: false, hours, text: `DESKTOP PC OFFLINE: last check-in ${h} ago (alarm after ${maxHours} h)` };
  return { ok: true, hours, text: `desktop pulse: last check-in ${h} ago` };
}

module.exports = { verdict, MAX_HOURS };

if (require.main === module) {
  const r = verdict(process.env.DESKTOP_PULSE, Date.now());
  console.log(r.text);
  process.exit(r.ok ? 0 : 1);
}
