// Where a price sits in the game's own history (state/history.json), so a post answers "is this a good price?":
//   "⭐ lowest yet"            – at or under every price seen since watching started (and it has been higher)
//   "low $85 Dec 9"            – above the low; the low and the last day it was seen ("earlier today" when it was today)
// History points: [unixSec, anywhere|null, lower bowl|null, cheapest single elsewhere|null]; tier index 1, 2 or 3.
// Used by the drop alerts and the daily board (watch.js) and the "watch list" reply (commands.js).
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

module.exports = { lowNote };
