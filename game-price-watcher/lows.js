// Where a price sits in the game's own history (state/history.json), so a post answers "is this a good price?":
//   "⭐ lowest yet"            – at or under every price seen since watching started (and it has been higher)
//   "low $85 Dec 9"            – above the low; the low and the last day it was seen ("earlier today" when it was today)
// …and which way it is heading, so a post also answers "buy now or wait?":
//   trendNote: "↓ $22 in 3 days" / "↑ $8 since yesterday" / "steady for 3 days" – today's price vs ~3 days ago
//   buyHint:   one short, data-only hint from the low, the trend, the days left and the target (or '' when nothing stands out)
// History points: [unixSec, anywhere|null, lower bowl|null, cheapest single elsewhere|null]; tier index 1, 2 or 3.
// Used by the drop alerts, the daily board and price graphs (watch.js) and the "watch list" reply (commands.js).
'use strict';
const TZ = 'America/Denver';
const day = (t, tz) => new Date(t * 1000).toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric' });

/** points: history for one game; i: tier index; price: today's price (dollars). Returns '' when there's nothing to say. */
function lowNote(points, i, price, { now = Math.floor(Date.now() / 1000), tz = TZ } = {}) {
  if (price == null || !Number.isFinite(+price)) return '';
  const cur = Math.round(price);
  const pts = (points || []).filter(p => Array.isArray(p) && p[i] != null && Number.isFinite(p[i]) && Number.isFinite(p[0]));
  if (pts.length < 2) return '';                                  // one reading is no history yet
  let low = pts[0];
  for (const p of pts) if (p[i] <= low[i]) low = p;               // the latest time it sat at its low
  if (cur <= low[i]) return pts.some(p => p[i] > cur) ? '⭐ lowest yet' : '';   // never moved: nothing to say
  return `low $${low[i]} ${day(low[0], tz) === day(now, tz) ? 'earlier today' : day(low[0], tz)}`;
}

const DAY = 86400, WINDOW = 3 * DAY;                              // the trend looks back 3 days (or as far as history goes, at least a day)
const clean = (points, i) => (points || []).filter(p => Array.isArray(p) && p[i] != null && Number.isFinite(p[i]) && Number.isFinite(p[0]));
const ymd = (t, tz) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: tz });

/** Change vs ~3 days ago: { delta, pct, days } (dollars, whole percent, whole days back), or null with under a day of history. */
function trend(points, i, price, { now = Math.floor(Date.now() / 1000) } = {}) {
  if (price == null || !Number.isFinite(+price)) return null;
  const pts = clean(points, i).filter(p => p[0] <= now);
  if (pts.length < 2) return null;
  let ref = null;
  for (const p of pts) if (p[0] <= now - WINDOW) ref = p;         // the last reading at least 3 days old…
  if (!ref) ref = pts[0];                                          // …else the oldest one,
  if (now - ref[0] < DAY - 3600) return null;                     // if it's about a day old (a check can run a bit early)
  const cur = Math.round(price), delta = cur - ref[i];
  return { delta, pct: ref[i] ? Math.round(delta / ref[i] * 100) : 0, days: Math.max(1, Math.round((now - ref[0]) / DAY)) };
}

/** "↓ $22 in 3 days" · "↑ $8 since yesterday" · "steady for 3 days" (moves under 3% are steady); '' with too little history. */
function trendNote(points, i, price, opts = {}) {
  const t = trend(points, i, price, opts);
  if (!t) return '';
  const span = t.days === 1 ? 'since yesterday' : `in ${t.days} days`;
  if (Math.abs(t.pct) < 3) return t.days === 1 ? 'steady since yesterday' : `steady for ${t.days} days`;
  return `${t.delta < 0 ? '↓' : '↑'} $${Math.abs(t.delta)} ${span}`;
}

/** One "buy now or wait?" hint from the game's own history – never a forecast, only what the numbers say:
 *  at/under target → buy · near the low with ≤3 days left → good time · falling with 4+ days left → waiting may pay ·
 *  rising off its low → don't wait · 25%+ over the low with 4+ days left → no rush. '' when nothing stands out. */
function buyHint(points, i, price, { date, target, now = Math.floor(Date.now() / 1000), tz = TZ } = {}) {
  if (price == null || !Number.isFinite(+price)) return '';
  const cur = Math.round(price);
  if (target && cur <= target) return 'at your target – buy';
  const pts = clean(points, i);
  if (pts.length < 2 || now - pts[0][0] < 12 * 3600) return '';    // half a day of readings before saying anything
  const low = Math.min(...pts.map(p => p[i]), cur);
  const left = date ? Math.round((Date.parse(date) - Date.parse(ymd(now, tz))) / (DAY * 1000)) : null;
  if (left != null && left < 0) return '';
  const days = left == null ? '' : left === 0 ? ', game day' : left === 1 ? ', 1 day left' : `, ${left} days left`;
  const t = trend(points, i, price, { now });
  if (left != null && left <= 3 && cur <= low * 1.05) return `near its low${days} – good time to buy`;
  if (t && t.pct <= -5 && (left == null || left >= 4)) return `falling${days} – waiting may pay`;
  if (t && t.pct >= 5 && cur <= low * 1.10) return 'rising off its low – don\'t wait long';
  if (cur >= low * 1.25 && (left == null || left >= 4)) return `${Math.round((cur / low - 1) * 100)}% over its $${low} low – no rush`;
  return '';
}

/** The hint for a whole game (last = { all, lower } latest readings): anywhere, or the lower bowl when only it has a
 *  target or there's no anywhere price – then it says "lower bowl: …". */
function gameHint(points, last, { date, target = {}, now, tz } = {}) {
  const l = last || {}, t = target || {};
  const useLower = l.lower && (!l.all || (t.lower && !t.all));
  const v = useLower ? l.lower : l.all;
  if (!v) return '';
  const h = buyHint(points, useLower ? 2 : 1, v.price, { date, target: useLower ? t.lower : t.all, now, tz });
  return h && useLower ? 'lower bowl: ' + h : h;
}

module.exports = { lowNote, trend, trendNote, buyHint, gameHint };
