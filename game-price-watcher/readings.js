// A game's latest prices, even when a source doesn't answer. Each check stores what it read in seen[key].last; when
// the ticket source answered, that reading is also kept as seen[key].good. If Gametime (and TickPick) fail for a game,
// the board, "watch list" and price graphs show the last good prices with their age ("as of 6:40 AM") instead of "n/a",
// tell "nothing listed for 4 together" apart from "couldn't read", and the morning board waits for a working source.
//   reading(st)  → { all, lower, status, at, gone }   status: 'ok' | 'none' (read fine, no 4-together seats) | 'stale' | 'unread'
//                  gone: the source said the game isn't listed any more (a 404, or off the schedule with nothing listed)
//   logTier(...)  → one tier of the calendar log row (the morning brief reads it), with the same last-good-price rules
'use strict';
const TZ = 'America/Denver';
const STALE_HOURS = 48;   // older than this, a last-good price is no longer shown

/** Store one check's result for a game. answered: a source replied (even with zero listings). gone: the source no longer
 *  lists the game – stored like a failed read (answered false), so the last good price is kept and shown with its age. */
function record(st, { at, all = null, lower = null, answered = true, error = '', gone = false }) {
  if (gone) answered = false;
  const prev = st.last;   // state from before `good` existed: its last reading is the last good one
  if (!st.good && prev && !prev.unread && (prev.all || prev.lower) && prev.at) st.good = { at: prev.at, all: prev.all || null, lower: prev.lower || null };
  st.last = { at, all, lower, ...(answered ? {} : { unread: true, error: String(error || 'no reply').slice(0, 100) }), ...(gone ? { gone: true } : {}) };
  if (answered) st.good = { at, all, lower };
  return st;
}

/** The prices to show for a game right now. Older state (only `last`, no `good`) reads as a fresh reading. */
function reading(st, { now = Date.now(), maxHours = STALE_HOURS } = {}) {
  const last = (st && st.last) || null, good = (st && st.good) || null;
  if (last && !last.unread) {
    const all = last.all || null, lower = last.lower || null;
    return { all, lower, at: last.at, status: all || lower ? 'ok' : 'none' };
  }
  const gone = last && last.gone ? { gone: true } : {};
  if (good && (good.all || good.lower) && now - Date.parse(good.at) <= maxHours * 3600e3)
    return { all: good.all || null, lower: good.lower || null, at: good.at, status: 'stale', error: last && last.error, ...gone };
  return { all: null, lower: null, at: last && last.at, status: 'unread', error: last && last.error, ...gone };
}

/** "6:40 AM" today, else "Dec 11 9:55 PM". */
function asOf(at, { now = Date.now(), tz = TZ } = {}) {
  const d = new Date(at), day = x => x.toLocaleDateString('en-CA', { timeZone: tz });
  const time = d.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return day(d) === day(new Date(now)) ? time : `${d.toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric' })} ${time}`;
}
/** The note after a game's prices: '' when fresh, else why the prices are old or missing. */
function note(r, opts) {
  if (r.gone) return r.status === 'stale' ? ` _(no longer listed on the source – last seen as of ${asOf(r.at, opts)})_` : ' _(no longer listed on the source)_';
  if (r.status === 'stale') return ` _(as of ${asOf(r.at, opts)} – source didn't answer)_`;
  if (r.status === 'unread') return /^no listing/.test(r.error || '') ? ' _(no ticket listing found yet)_' : " _(couldn't read prices – will retry)_";
  return '';
}
/** Board footer when some games weren't read this time ('' when all were). */
function footer(rs) {
  const bad = rs.filter(r => r.status === 'stale' || r.status === 'unread').length;
  if (!bad) return '';
  return `⚠️ ${bad} of ${rs.length} game${rs.length === 1 ? '' : 's'} couldn't be read this time${rs.some(r => r.status === 'stale') ? ' – showing the last prices seen' : ''}. The 5-minute checks keep trying.`;
}
/** The daily board waits (the next tick retries) while no game could be read, until noon; after that it goes out anyway. */
function holdDaily(rs, hour) {
  return rs.length > 0 && hour < 12 && !rs.some(r => r.status === 'ok' || r.status === 'none');
}
/** One tier ('all' | 'lower') of a game's row in the calendar log ("Price watch: … (log)"), which the morning brief reads.
 *  r: reading(st); t: st.all / st.lower (low, lowDate, alerted). A source that didn't answer shows the last good price
 *  with its age instead of "n/a", and "nothing listed for 4" is told apart from "couldn't read". */
function logTier(r, tier, t = {}, { today, qty = 4, ...opts } = {}) {
  const v = r[tier], $ = n => '$' + Math.round(n);
  const hist = v ? ` low ${$(t.low || v.price)} on ${t.lowDate || today} alerted ${t.alerted ? $(t.alerted) : 'none'}` : '';
  const sec = v && tier === 'lower' ? ' sec ' + v.section : '';
  if (v && r.status === 'ok') return `today ${$(v.price)} confirmed${sec}${hist}`;
  const why = `as of ${asOf(r.at, opts)} (${r.gone ? 'no longer listed on the source' : "source didn't answer"})`;
  if (r.status === 'stale') return v ? `last good ${$(v.price)}${sec} ${why}${hist}` : `none listed for ${qty} together ${why}`;   // the last good read had the other tier only
  if (r.gone) return 'no longer listed on the source';
  if (r.status === 'none' || r.status === 'ok') return `none listed for ${qty} together`;
  return /^no listing/.test(r.error || '') ? 'no ticket listing found yet' : "couldn't read (will retry)";
}
module.exports = { record, reading, asOf, note, footer, holdDaily, logTier, STALE_HOURS };
