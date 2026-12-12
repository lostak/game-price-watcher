// Seat alerts: a Discord post when a game sells out for a group of 4 (it had 4 seats together, now none), when 4 together
// come back, when a game disappears from the ticket source entirely (postponed, moved or pulled), and when it is listed again.
// Debounced: a change counts only after CONFIRM successful checks in a row agree. A failed read (timeout, 5xx, rate limit,
// every source down) is no evidence either way – it neither counts nor resets the count – so a flaky read never alerts.
//   evidence(x)          → 'avail' | 'none' | 'gone' | null (null = couldn't read: no evidence)
//   observe(st, ev, x)   → null, or { kind: 'soldout' | 'back' | 'gone' | 'relisted', last, now } once a change is confirmed
//   message(alerts)      → the Discord text
// State lives in seen[key].seats = { state, had (4 together seen once), pending: { kind, n, since }, last: { price, section, row, site, url, at } }.
'use strict';
const Readings = require('./readings');
const CONFIRM = 2;

/** One check of one game → what it says about the game's seats.
 *  x: { answered (a source replied), all (cheapest 4-together, or null), notFound (Gametime said the event doesn't exist: 404),
 *       unlisted (the game is no longer on the team's Gametime schedule) } */
function evidence({ answered, all, notFound, unlisted }) {
  if (answered && all) return 'avail';                        // any source with 4 together: the game is clearly there
  if (answered) return unlisted ? 'gone' : 'none';            // off the schedule and nothing listed: gone, not just sold out
  return notFound ? 'gone' : null;                            // no source answered: only a 404 says anything
}

/** A source change, not a real one: every game (3+) says "nothing for 4" or "gone" in the same check. Treat it as a failed read. */
function suspicious(evs) {
  const read = evs.filter(e => e !== null);
  return read.length >= 3 && read.every(e => e === 'none' || e === 'gone');
}

const pick = (v, at) => v && { price: v.price, section: v.section, row: v.row, site: v.site, url: v.url, at };

/** Feed one check's evidence into a game's state. now: { all, lower, url } of this check (for "back" posts). */
function observe(st, ev, { at, all = null, lower = null, url = null } = {}) {
  const s = st.seats || (st.seats = {});
  if (!s.last && st.good && st.good.all) s.last = pick(st.good.all, st.good.at);    // state from before seat alerts: last good price
  if (ev === 'avail' && all) s.last = pick({ ...all, url: all.url || url }, at);
  if (!ev) return null;                                                             // failed read: no evidence, count kept
  if (!s.state) { if (ev !== 'gone') s.state = ev; if (ev === 'avail') s.had = true; return null; }   // first reading: the baseline, silently
  if (ev === s.state) { delete s.pending; return null; }
  s.pending = s.pending && s.pending.kind === ev ? { kind: ev, n: s.pending.n + 1, since: s.pending.since } : { kind: ev, n: 1, since: at };
  if (s.pending.n < CONFIRM) return null;
  const from = s.state, since = s.pending.since, first = ev === 'avail' && !s.had;
  s.state = ev; delete s.pending; if (ev === 'avail') s.had = true;
  const kind = ev === 'gone' ? 'gone' : from === 'gone' ? 'relisted' : ev === 'none' ? 'soldout' : 'back';
  return { kind, from, since, first, last: s.last || null, now: ev === 'avail' ? { all, lower } : null, url: url || (s.last && s.last.url) || null };
}

const money = n => '$' + Math.round(n);
const SITE = { gametime: 'Gametime', tickpick: 'TickPick' };
function seatTxt(v, qty) { return `${money(v.price)}/ticket (${money(v.price * qty)} for ${qty}), sec ${v.section}${v.row ? ' row ' + v.row : ''}`; }

/** alerts: [{ g: { team, opponent, date, time }, kind, last, now, url, since }] → one Discord post ('' when none). */
function message(alerts, { qty = 4, now = Date.now(), niceDate = d => d } = {}) {
  if (!alerts.length) return '';
  const lines = [];
  for (const a of alerts) {
    const name = `${a.g.team} vs ${a.g.opponent} ${niceDate(a.g.date)}${a.g.time ? ' ' + a.g.time : ''}`;
    const lastTxt = a.last ? `last seen ${seatTxt(a.last, qty)}${a.last.site ? ' on ' + (SITE[a.last.site] || a.last.site) : ''} (as of ${Readings.asOf(a.last.at, { now })})` : 'no 4-together price seen yet';
    const link = a.url || (a.last && a.last.url);
    if (a.kind === 'soldout') lines.push(`🚫 *Sold out for ${qty} together – ${name}*`, `No ${qty} seats together on the last ${CONFIRM} checks; ${lastTxt}.`);
    else if (a.kind === 'gone') lines.push(`❓ *No longer listed – ${name}*`, `The ticket source no longer lists this game (postponed, moved or pulled?) – confirmed on ${CONFIRM} checks; ${lastTxt}.`);
    else {
      const head = a.kind === 'relisted' ? `📅 *Listed again – ${name}*` : a.first ? `✅ *${qty} together now listed – ${name}*` : `✅ *${qty} together are back – ${name}*`;
      const cur = a.now && a.now.all ? `${seatTxt(a.now.all, qty)} anywhere${a.now.lower ? `; lower bowl ${money(a.now.lower.price)} (sec ${a.now.lower.section})` : ''}` : `listed, but no ${qty} seats together yet`;
      lines.push(head, `${cur} – on the last ${CONFIRM} checks.`);
    }
    if (link) lines.push(link);
  }
  lines.push('Seats move fast – confirm before buying.');
  return lines.join('\n');
}

/** A refreshed home-game schedule, keeping what a partial or odd refresh would lose. Old future games are kept as they were
 *  when their team's schedule didn't come back (or came back empty), and kept flagged `unlisted` when the team's schedule
 *  came back without them – so they stay checked and a game pulled from the source is noticed instead of silently dropped.
 *  A game whose Gametime id now shows up on another date moved: the fresh entry replaces it. Teams no longer followed drop off. */
function mergeSchedule(oldGames, freshGames, { today, teams, answered }) {
  const out = [...freshGames];
  for (const o of oldGames || []) {
    if (o.manual || o.date < today || !teams.includes(o.team)) continue;
    if (freshGames.some(f => f.team === o.team && f.date === o.date)) continue;
    if (o.gametimeId && freshGames.some(f => f.gametimeId === o.gametimeId)) continue;
    if (answered.includes(o.team)) { if (o.gametimeId) out.push({ ...o, unlisted: true }); }   // without a Gametime id there's nothing to re-check
    else out.push(o);                                                                        // schedule didn't answer: keep as it was
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

module.exports = { evidence, suspicious, observe, message, mergeSchedule, CONFIRM };
