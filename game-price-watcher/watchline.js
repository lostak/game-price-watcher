// WATCH: lines on the "Personal: ticket watch" calendar event – one game Bradley asked for, with its options:
//   WATCH: 2026-11-20 Nuggets vs Suns | all $80 | lower $150 | min $10
// all / lower = price targets per ticket; min = the smallest move (per ticket) worth a post for this game (see watch.js judge).
// Read by watch.js and commands.js, written by commands.js – one parser so the two can never disagree.
'use strict';
const RE = /^\s*WATCH:\s*(\d{4}-\d{2}-\d{2})\s+(.+?)\s+(?:vs\.?|@|at)\s+(.+?)\s*(?:\|(.*))?$/gim;
function parse(desc) {
  const out = [];
  for (const m of String(desc || '').matchAll(RE)) {
    const opts = m[4] || '', target = {};
    const a = opts.match(/\ball\s*\$?(\d+)/i), l = opts.match(/\blower\s*\$?(\d+)/i), mn = opts.match(/\bmin\s*\$?(\d+(?:\.\d+)?)/i);
    if (a) target.all = +a[1]; if (l) target.lower = +l[1];
    const g = { team: m[2], opponent: m[3].trim(), date: m[1], target: Object.keys(target).length ? target : undefined };
    if (mn) g.min = +mn[1];
    out.push(g);
  }
  return out;
}
function line(g) {
  const opts = [g.target && g.target.all && 'all $' + g.target.all, g.target && g.target.lower && 'lower $' + g.target.lower, g.min != null && 'min $' + g.min].filter(Boolean);
  return `WATCH: ${g.date} ${g.team} vs ${g.opponent}${opts.length ? ' | ' + opts.join(' | ') : ''}`;
}
// "watch Broncos Dec 20 min 10" / "min $15" / "min move 8" → 10 (null when absent). "min 0" turns the floor off for that game.
function parseMin(text) { const m = String(text || '').match(/\bmin(?:imum)?(?: move| drop)?\s*\$?(\d+(?:\.\d+)?)/i); return m ? +m[1] : null; }
const stripMin = text => String(text || '').replace(/\bmin(?:imum)?(?: move| drop)?\s*\$?\d+(?:\.\d+)?/ig, ' ');
module.exports = { parse, line, parseMin, stripMin };
