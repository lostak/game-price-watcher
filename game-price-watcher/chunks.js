// Discord caps a message at 2,000 characters. Long posts (a busy price board, a long "watch list") are split at line
// breaks into as many messages as it takes, instead of being cut off mid-line and losing the end (best value, footer).
// Used by the price board and alerts (watch.js), command replies (commands.js), DMs (forward.js) and the picks lineup (picks.js).
'use strict';
/** text → array of pieces, each at most max characters, split between lines (a single over-long line is hard-cut). */
function chunks(text, max = 1990) {
  const out = [];
  let cur = '';
  for (let line of String(text || '').split('\n')) {
    while (line.length > max) { if (cur) { out.push(cur); cur = ''; } out.push(line.slice(0, max)); line = line.slice(max); }
    if (cur && cur.length + 1 + line.length > max) { out.push(cur); cur = line; }
    else cur = cur ? cur + '\n' + line : line;
  }
  if (cur.trim()) out.push(cur);
  return out.length ? out : [''];
}
/** Send text as one or more messages, in order: send(piece, i) for each chunk. Returns what each send returned. */
async function sendChunks(text, send, max) {
  const out = [], parts = chunks(text, max);
  for (let i = 0; i < parts.length; i++) out.push(await send(parts[i], i));
  return out;
}
module.exports = { chunks, sendChunks };
