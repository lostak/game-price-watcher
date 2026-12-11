// Idea watcher (replaces a Claude scheduled task). Bradley jots ideas as Google Calendar events titled "claude …"
// (often while driving). Every 15 minutes (.github/workflows/ideawatch.yml) this lists events from the last 30 days
// with "claude" in the title and posts each new one as a comment on the "Idea inbox (do not merge)" PR, where Claude
// picks it up: "NEW IDEA: <title> | <date> | event <id>". The PR's own comments are the record of what was posted,
// so there's no state file to lose: an id already in a comment is never posted again.
// Env: GCAL_SA_KEY, GCAL_CALENDAR_ID, GITHUB_TOKEN, GITHUB_REPOSITORY, IDEA_PR. --dry prints instead of posting.
'use strict';
const cal = require('./gcal');
const DRY = process.argv.includes('--dry');
const repo = process.env.GITHUB_REPOSITORY || 'lostak/game-price-watcher', pr = process.env.IDEA_PR, gh = process.env.GITHUB_TOKEN;

const isIdea = e => /\bclaude\b/i.test(e.summary || '') && !/^(✅\s*)?Claude:\s*personal\b/i.test(e.summary || '');   // app/Pocket command notes are not ideas
const when = e => { const s = e.start?.dateTime || e.start?.date || ''; return s.slice(0, 10); };
const line = e => `NEW IDEA: ${String(e.summary || '').replace(/\s+/g, ' ').trim()} | ${when(e)} | event ${e.id}`;
const seenIds = bodies => new Set(bodies.flatMap(b => [...String(b).matchAll(/\| event (\S+)/g)].map(m => m[1])));

async function github(method, path, body) {
  const r = await fetch(`https://api.github.com/repos/${repo}${path}`, { method, headers: { Authorization: `Bearer ${gh}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ideawatch' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`GitHub ${method} ${path}: ${r.status}`);
  return r.json();
}
async function comments() {
  const out = [];
  for (let page = 1; page < 50; page++) {
    const c = await github('GET', `/issues/${pr}/comments?per_page=100&page=${page}`);
    out.push(...c.map(x => x.body)); if (c.length < 100) break;
  }
  return out;
}

async function main() {
  if (!cal.ready) { console.log('ideawatch: calendar not configured'); return; }
  if (!DRY && (!pr || !gh)) throw new Error('IDEA_PR and GITHUB_TOKEN are required');
  const from = new Date(Date.now() - 30 * 864e5), to = new Date(Date.now() + 2 * 864e5);
  const items = [];
  for (let pageToken; ;) {
    const j = await cal.api('GET', '/events', null, { q: 'claude', timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: 250, pageToken });
    items.push(...(j.items || [])); if (!(pageToken = j.nextPageToken)) break;
  }
  const ideas = items.filter(isIdea);
  const seen = DRY && !pr ? new Set() : seenIds(await comments());
  const fresh = ideas.filter(e => !seen.has(e.id));
  for (const e of fresh) { if (DRY) console.log('(dry) ' + line(e)); else await github('POST', `/issues/${pr}/comments`, { body: line(e) }); }
  console.log(`ideawatch: ${ideas.length} idea event(s) in the last 30 days, ${fresh.length} new`);
}
if (require.main === module) main().catch(e => { console.error('ideawatch:', e.message); process.exit(1); });
module.exports = { isIdea, line, seenIds };
