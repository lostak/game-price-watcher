// game-price-watcher: watches resale ticket prices (4 seats together) for Bradley's teams' home games, plus any
// NBA, NFL or NHL game he asks for (home or away, any team), and posts to Discord when a price drops. Runs on GitHub Actions every 5 minutes while there is a
// home game within `daysAhead`; pauses itself otherwise (see .github/workflows/game-prices.yml).
//
// Sources: TickPick (all-in prices, no fees) and SeatGeek (with fees shown). Both are read by opening the
// public event page in Chrome and capturing the listings JSON the page itself loads. Nothing is bought,
// nobody signs in.
//
// Usage: node watch.js [--dry] [--debug] [--discover]
//   --dry       read prices, print, but post nothing and save nothing
//   --debug     verbose log (URLs seen, sample listing objects) – use this when a site changes
//   --discover  refresh the home-game schedule even if the cached one is fresh
'use strict';
const fs = require('fs');
const path = require('path');
const Teams = require('./teams');   // every NBA/NFL/NHL team: manual watches can be any game, home or away
const Mutes = require('./mutes');   // "stop Nuggets" / "stop all" silence the automatic games too
const { findGame } = require('./gt');
const { chunks } = require('./chunks');   // Discord's 2,000-character limit: split at line breaks
const { renderCharts } = require('./charts');   // price-history PNGs attached to Discord posts
const Elsewhere = require('./elsewhere');   // hourly "from" prices on TickPick/SeatGeek/Vivid (single tickets) for comparison + charts
const { lowNote, trendNote, buyHint, gameHint } = require('./lows');   // "⭐ lowest yet" / "low $85 Dec 9", "↓ $22 in 3 days" and a buy-or-wait hint from the game's own price history
const Readings = require('./readings');   // last good prices (with their age) when a source doesn't answer; 'nothing listed' vs 'couldn't read'
const Seats = require('./seats');   // "sold out for 4" / "4 together are back" / "no longer listed" alerts, confirmed on 2 checks
const WatchLine = require('./watchline');   // WATCH: lines (game, targets, min move) – shared with commands.js
const gcal = require('./gcal');   // Bradley's calendar: TEAMS from "Personal: life settings", manual games from "Personal: ticket watch", log + alert events

const DRY = process.argv.includes('--dry');
const DEBUG = process.argv.includes('--debug') || process.env.DEBUG === '1';
const FORCE_DISCOVER = process.argv.includes('--discover');
const DAILY = process.argv.includes('--daily');     // with --report: only post if today's board hasn't gone out yet
const REPORT = process.argv.includes('--report') || DAILY;   // also post the daily price report (every game, both tiers, change since last report)
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'wants.json'), 'utf8'));
const STATE_DIR = path.join(__dirname, 'state');
const SEEN_FILE = path.join(STATE_DIR, 'seen.json');
const HIST_FILE = path.join(STATE_DIR, 'history.json');   // { 'date team vs opp': [[unixSec, anywhere|null, lower|null, cheapest single elsewhere|null], ...] } since watching started
const GAMES_FILE = path.join(STATE_DIR, 'games.json');
const TZ = CFG.timezone || 'America/Denver';
const QTY = CFG.quantity || 4;
const dbg = (...a) => { if (DEBUG) console.log('  [debug]', ...a); };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function readJson(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } }
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); }
function localDate(d = new Date()) { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); }
function addDays(dateStr, n) { const d = new Date(dateStr + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function niceDate(dateStr) { const d = new Date(dateStr + 'T12:00:00Z'); return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); }
function money(n) { return '$' + Math.round(n); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A Discord post that fails (after notify's retry) is logged, not thrown: the run still saves prices, history and the alert
// state of everything that WAS posted (the workflow only commits state when the run succeeds), so one bad post never makes
// earlier alerts repeat every 5 minutes. The caller puts back what the failed post would have marked as told.
const postFailures = [];
async function tryPost(what, fn) {
  try { await fn(); return true; }
  catch (e) { postFailures.push(what); console.log(`Discord ${what} failed – will try again next check: ${e.message.slice(0, 160)}`); return false; }
}

// ---------- schedule discovery (home games from the public team pages) ----------
// TickPick event URLs look like /buy-denver-nuggets-vs-phoenix-suns-tickets-ball-arena-11-20-26-7pm/6512345/ (home team first)
// SeatGeek event URLs look like /phoenix-suns-at-denver-nuggets-tickets/11-20-2026-denver-co-ball-arena/nba/17123456
function parseTickPick(href, team) {
  const m = href.match(/\/buy-(.+?)-vs-(.+?)-tickets-.*?-(\d{1,2})-(\d{1,2})-(\d{2})-(\d{1,2})(\d{2})?(am|pm)[^/]*\/(\d+)\/?/i);
  if (!m) return null;
  if (!m[1].startsWith(team.homeSlug)) return null;                               // only home games (home team is listed first)
  const date = `20${m[5]}-${m[3].padStart(2, '0')}-${m[4].padStart(2, '0')}`;
  let h = +m[6] % 12; if (m[8].toLowerCase() === 'pm') h += 12;
  const opp = m[2].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  return { opponent: opp, date, time: `${String(h).padStart(2, '0')}:${m[7] || '00'}`, tickpick: href.replace(/\?.*$/, '') };
}
function parseSeatGeek(href, team) {
  const m = href.match(/\/(.+?)-at-(.+?)-tickets\/(\d{1,2})-(\d{1,2})-(\d{4})-[^/]+\/[^/]+\/(\d+)/i);
  if (!m) return null;
  if (!m[2].startsWith(team.homeSlug)) return null;
  const date = `${m[5]}-${m[3].padStart(2, '0')}-${m[4].padStart(2, '0')}`;
  return { opponent: m[1].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' '), date, seatgeek: href };
}
async function discoverTeam(browser, team) {
  const games = {};                                                                // date -> game
  let answered = false;                                                            // Gametime sent this team's schedule (with games in it)
  try { for (const g of await gtHomeGames(team)) games[g.date] = g; answered = Object.keys(games).length > 0; console.log(`  ${team.name} on gametime: ${Object.keys(games).length} home game(s)`); }
  catch (e) { console.log(`  ${team.name} on gametime: ${e.message.split('\n')[0]}`); }
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  for (const [site, parse] of [['tickpick', parseTickPick]]) {           // SeatGeek's team pages don't render for bots; skipped
    const url = team[site]; if (!url) continue;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(4000);
      for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 4000); await sleep(700); }
      for (const sel of ['button:has-text("Show more")', 'button:has-text("Load more")', 'a:has-text("See all")']) { try { const b = await page.$(sel); if (b) { await b.click(); await sleep(1500); } } catch {} }   // lazy-loaded lists
      const hrefs = await page.$$eval('a[href]', as => as.map(a => a.href));
      const uniq = [...new Set(hrefs)];
      dbg(site, team.name, 'anchors:', uniq.length, 'sample:', uniq.filter(h => /\/buy-/.test(h)).slice(0, 4));
      let n = 0;
      for (const h of uniq) {
        const g = parse(h, team); if (!g) continue;
        n++;
        games[g.date] = Object.assign(games[g.date] || { team: team.name, venue: team.venue }, g, { opponent: games[g.date]?.opponent || g.opponent });
      }
      console.log(`  ${team.name} on ${site}: ${n} home game link(s)`);
    } catch (e) { console.log(`  ${team.name} on ${site}: ${e.message.split('\n')[0]}`); }
  }
  await ctx.close();
  return { games: Object.values(games).sort((a, b) => a.date.localeCompare(b.date)), answered };
}

// ---------- Gametime (mobile.gametime.co, open JSON API: schedule + listings with section/row/all-in price) ----------
const GT = 'https://mobile.gametime.co/v1';
const { fetchJson } = require('./http');   // timeout + retries on 429/5xx/network errors
const gtJson = url => fetchJson(url, { 'User-Agent': UA, Accept: 'application/json' }, { label: 'gametime', log: m => console.log('  ' + m) });
/** One page of Gametime's /events reply → this team's home games (away games, and names that aren't "X at Y", are skipped). */
function parseGtHomeEvents(j, team) {
  const out = [];
  const venues = Object.fromEntries(((j && j.venues) || []).map(v => [v.id, v]));
  for (const e of (j && j.events) || []) {
    const x = e.event || e, venue = (e.venue && e.venue.name) || (venues[x.venue_id] || {}).name || '';
    if (!x.datetime_local) continue;
    const m = (x.name || '').match(/^(?:.*?:\s*|.*? - )?(.+?) at (.+)$/i);
    const full = (team.full || '').toLowerCase();
    const home = m && full ? m[2].toLowerCase().includes(full) : team.venue && venue && venue.toLowerCase().includes(team.venue.toLowerCase().split(' ')[0]);
    if (!home) continue;
    const opponent = m ? m[1].trim() : (x.name || '').replace(new RegExp(team.full || 'denver nuggets|colorado avalanche|denver broncos', 'i'), '').replace(/\b(at|vs\.?)\b/i, '').trim();
    out.push({ team: team.name, venue, opponent, date: x.datetime_local.slice(0, 10), time: x.datetime_local.slice(11, 16), gametimeId: x.id, gametime: x.seo_url, name: x.name });
  }
  return out;
}
async function gtHomeGames(team) {
  if (!team.gametime) return [];
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const j = await gtJson(`${GT}/events?performer_slug=${team.gametime}&page=${page}&per_page=50`);
    out.push(...parseGtHomeEvents(j, team));
    if (!j.more) break;
  }
  return out;
}
/** Gametime /listings reply → { count, all, lower }: the cheapest real seats for QTY together anywhere and in the lower bowl.
 *  Prices are all-in cents; parking, suites, loge, hospitality and standing-room listings are dropped. */
function gametimeBest(j, team) {
  const ls = ((j && j.listings) || []).map(l => ({ price: (l.price && (l.price.total || l.price.prefee) || 0) / 100, section: String(l.section || ''), row: l.row, group: l.section_group, lots: l.lots || [], seats: (l.seats || []).length, raw: l }))
    .filter(l => l.price > 0 && !/parking|suite|loge|hospitality/i.test(l.section + ' ' + (l.group || '')) && !/sro|standing/i.test(String(l.row || '') + ' ' + ((l.raw.disclosures || []).join(' '))));
  const four = ls.filter(l => l.lots.includes(QTY) || (!l.lots.length && l.seats >= QTY));
  const pool = four.length ? four : ls;                                   // if lots are absent the API already filtered by quantity
  const cheapest = arr => arr.length ? arr.reduce((a, b) => (b.price < a.price ? b : a)) : null;
  const lower = cheapest(pool.filter(l => isLower(l.section, team)));           // lower bowl = the venue's 100-level sections only
  const any = cheapest(pool);
  return { count: pool.length, all: any && { price: any.price, section: any.section, row: any.row }, lower: lower && { price: lower.price, section: lower.section, row: lower.row } };
}
async function readGametime(game, team) {
  if (!game.gametimeId) return null;
  try {
    const j = await gtJson(`${GT}/listings?event_id=${game.gametimeId}&quantity=${QTY}`);
    if (DEBUG) dbg('gametime', game.team, game.opponent, 'listings:', (j.listings || []).length, 'sample:', JSON.stringify((j.listings || [])[0]).slice(0, 500));
    if (!Array.isArray(j.listings)) return { site: 'gametime', error: 'reply has no listings array (did the API change?)' };
    const url = game.gametime || `https://gametime.co/events/${game.gametimeId}`;
    return { site: 'gametime', url, ...gametimeBest(j, team) };
  } catch (e) { return { site: 'gametime', error: e.message.slice(0, 100), ...(/^gametime 404\b/.test(e.message) ? { notFound: true } : {}) }; }
}

// ---------- listings ----------
const PRICE_KEYS = ['pf', 'dp', 'p', 'price', 'displayPrice', 'priceWithFees'];
const SECTION_KEYS = ['sn', 's', 'section', 'sectionName', 'sec'];
const ROW_KEYS = ['r', 'row', 'rowName'];
const QTY_KEYS = ['q', 'quantity', 'availableQuantity', 'qty'];
const SPLIT_KEYS = ['sp', 'splits', 'sv', 'validSplits'];
const num = v => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? +v : null);
function pick(o, keys) { for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; }
// Walk any JSON and pull out things that look like ticket listings.
function extractListings(json, out = [], depth = 0) {
  if (!json || depth > 8) return out;
  if (Array.isArray(json)) { for (const x of json) extractListings(x, out, depth + 1); return out; }
  if (typeof json !== 'object') return out;
  const price = num(pick(json, PRICE_KEYS)), section = pick(json, SECTION_KEYS);
  if (price && price > 0 && section !== undefined) {
    const q = num(pick(json, QTY_KEYS)); const sp = pick(json, SPLIT_KEYS);
    const splits = Array.isArray(sp) ? sp.map(num).filter(x => x) : null;
    out.push({ price, section: String(section), row: pick(json, ROW_KEYS), qty: q, splits, raw: json });
  }
  for (const v of Object.values(json)) if (v && typeof v === 'object') extractListings(v, out, depth + 1);
  return out;
}
function seatsFour(l) {
  if (l.splits && l.splits.length) return l.splits.includes(QTY);
  if (l.qty !== null && l.qty !== undefined) return l.qty >= QTY;
  return true;                                                                     // page was already filtered to quantity=4
}
const PREMIUM = /suite|loge|club|box|premium|vip|lounge|terrace|hospitality|parking/i;
function isLower(section, team) {
  if (PREMIUM.test(section)) return false;
  const m = String(section).match(/\d{3}/); if (!m) return /lower|100 level|plaza/i.test(section);
  const n = +m[0]; const lb = team.lowerBowl || { min: 100, max: 199 };
  return n >= lb.min && n <= lb.max;
}
async function capture(page, url, re, label) {
  let body = null, seenReq = null;
  const seen = [];
  const onResp = async r => {
    if (!re.test(r.url())) return;
    if (DEBUG) seen.push(`${r.status()} ${r.url().slice(0, 140)}`);
    if (body) return;
    try { const txt = await r.text(); const j = JSON.parse(txt); if (extractListings(j).length) body = j; else dbg(label, 'JSON without listings:', txt.slice(0, 300)); } catch (e) { dbg(label, 'response not JSON:', e.message.slice(0, 80)); }
  };
  const onReq = r => { if (re.test(r.url())) seenReq = r; };
  page.on('response', onResp); page.on('request', onReq);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    for (let i = 0; i < 40 && !body; i++) await sleep(500);                       // up to 20 s for the listings call
    if (!body) {                                                                   // fall back: ask for the listings from inside the page
      const apiUrl = seenReq ? seenReq.url() : (label === 'tickpick' && url.match(/\/(\d+)\/?(?:\?|$)/) ? `https://api.tickpick.com/1.0/listings/internal/event-v2/${url.match(/\/(\d+)\/?(?:\?|$)/)[1]}?trackView=false` : null);
      if (apiUrl) {
        const res = await page.evaluate(async u => { try { const r = await fetch(u, { credentials: 'include' }); return { status: r.status, text: await r.text() }; } catch (e) { return { status: 0, text: String(e) }; } }, apiUrl);
        dbg(label, 'in-page fetch', apiUrl.slice(0, 120), '→', res.status, (res.text || '').slice(0, 300));
        try { const j = JSON.parse(res.text); if (extractListings(j).length) body = j; } catch {}
      }
    }
  } finally { page.off('response', onResp); page.off('request', onReq); }
  if (DEBUG && !body) {
    dbg(label, 'no listings captured; API responses seen:', seen.slice(0, 10));
    try {
      const html = await page.content();
      const hits = [...html.matchAll(/.{0,80}(lowestPrice|minPrice|"price"|__NEXT_DATA__|__INITIAL_STATE__|listings)[^]{0,120}/g)].slice(0, 6).map(m => m[0].replace(/\s+/g, ' '));
      dbg(label, 'page title:', await page.title(), '| embedded hints:', hits);
      await sleep(4000);
      const panel = await page.evaluate(() => { const p = document.querySelector('#panel-event-listings') || document.body; const first = p.querySelector('[data-listing-id], [data-testid*="listing"], li, article');
        return { text: p.innerText.slice(0, 1500), firstHtml: first ? first.outerHTML.slice(0, 1200) : null, counts: { li: p.querySelectorAll('li').length, article: p.querySelectorAll('article').length, buttons: p.querySelectorAll('button').length } }; });
      dbg(label, 'listings panel:', JSON.stringify(panel).slice(0, 3000));
    } catch {}
  }
  return body;
}
async function readSite(ctx, site, game, team) {
  const page = await ctx.newPage();
  try {
    let url = site === 'tickpick' ? game.tickpick : game.seatgeek;
    if (!url) return null;
    if (site === 'seatgeek') url += (url.includes('?') ? '&' : '?') + `quantity=${QTY}`;
    if (site === 'tickpick') url += (url.includes('?') ? '&' : '?') + `qty=${QTY}`;
    const re = site === 'tickpick' ? /api\.tickpick\.com.*listings|\/listings\//i : /event_listings|\/api\/.*listings/i;
    const j = await capture(page, url, re, site);
    if (!j) return { site, error: 'no listings data' };
    const all = extractListings(j);
    if (DEBUG) dbg(site, 'listing sample:', JSON.stringify(all[0] && all[0].raw).slice(0, 600));
    const ok = all.filter(seatsFour).filter(l => !/parking|suite|loge|hospitality/i.test(l.section));   // real seats only
    const cheapest = arr => arr.length ? arr.reduce((a, b) => (b.price < a.price ? b : a)) : null;
    const lower = cheapest(ok.filter(l => isLower(l.section, team)));
    const any = cheapest(ok);
    return { site, url, count: ok.length, all: any && { price: any.price, section: any.section, row: any.row }, lower: lower && { price: lower.price, section: lower.section, row: lower.row } };
  } catch (e) { return { site, error: e.message.split('\n')[0] }; }
  finally { await page.close(); }
}

// ---------- alerts ----------
// embeds: [{ text, name, png }] – a game's lines with its price sparkline inside the same Discord embed (10 per message).
const discordMd = t => t.replace(/\*([^*\n]+)\*/g, '**$1**');
// One retry for a Discord hiccup (rate limit 429, 5xx, network error), waiting what Discord asks for (capped at 10 s).
const RETRY_MS = +process.env.DISCORD_RETRY_MS || 2000;
async function send(url, opts) {
  for (let i = 0; ; i++) {
    let r = null, err = null;
    try { r = await fetch(url, opts); } catch (e) { err = e; }
    if (r && (r.ok || (r.status !== 429 && r.status < 500))) return r;
    if (i >= 1) { if (r) return r; throw err; }
    const ra = r && +(r.headers && r.headers.get && r.headers.get('retry-after'));
    await sleep(Math.min(10000, ra > 0 ? ra * 1000 : RETRY_MS));
  }
}
async function notify(text, embeds = []) {
  const discord = process.env.DISCORD_WEBHOOK_URL;
  if (!discord) throw new Error('DISCORD_WEBHOOK_URL not set');
  const post = async (url, body, name) => { if (!url) return; const r = await send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(name + ' post failed ' + r.status); };
  const parts = chunks(discordMd(text)), content = parts.pop();   // a long board goes out as several messages, never cut off
  for (const p of parts) await post(discord, { content: p }, 'Discord');
  if (!embeds.length) return post(discord, { content }, 'Discord');
  for (let i = 0; i < embeds.length; i += 10) {
    const batch = embeds.slice(i, i + 10), withImg = batch.filter(x => x.png), fd = new FormData();
    fd.append('payload_json', JSON.stringify({ content: i ? '' : content, embeds: batch.map(x => ({ description: discordMd(x.text).slice(0, 4000), color: 0x3987e5, ...(x.png ? { image: { url: 'attachment://' + x.name } } : {}) })),
      attachments: withImg.map((x, j) => ({ id: j, filename: x.name })) }));
    withImg.forEach((x, j) => fd.append(`files[${j}]`, new Blob([x.png], { type: 'image/png' }), x.name));
    const r = await send(discord, { method: 'POST', body: fd });
    if (!r.ok) { console.log('Discord embed post failed ' + r.status + ' ' + (await r.text()).slice(0, 200)); if (!i) for (const p of chunks([content, ...embeds.map(x => discordMd(x.text))].join('\n'))) await post(discord, { content: p }, 'Discord'); return; }
  }
}
const gameKey = g => `${g.date} ${g.team} vs ${g.opponent}`;
const chartName = g => `${g.date}-${g.team}-vs-${g.opponent}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 80) + '.png';
const asked = g => !!(g.manual || g.watched);      // games he asked for get graphs; the automatic home games don't (unless he asks with "graph …")
/** One embed per game: its text plus a sparkline (sparklines only render when there is a browser). */
async function gameEmbeds(browser, items, hist) {
  let pngs = [];
  try { pngs = await renderCharts(browser, items.map(it => ({ points: hist[gameKey(it.g)] || [], target: it.g.target || {}, name: chartName(it.g),
    title: `${it.g.team} vs ${it.g.opponent} – ${it.g.date.slice(5, 7)}/${it.g.date.slice(8, 10)}` }))); }
  catch (e) { console.log('Chart render failed: ' + e.message.slice(0, 160)); }
  return items.map((it, i) => ({ text: it.text, name: chartName(it.g), png: pngs[i] && pngs[i].png }));
}
function saveCharts(embeds) { for (const x of embeds) if (x.png) { fs.mkdirSync('charts', { recursive: true }); fs.writeFileSync(path.join('charts', x.name), x.png); } }
// After the first drop alert for a game/tier, it follows that price without flip-flopping:
//   down 3%+ from the last price posted → a post ("⭐ new low" when it's under every price seen),
//   up 10%+ from the last price posted  → one post that those seats are gone (3%+ is enough when it goes back over the target),
//   anything smaller (two listings trading places, cents-level wobble) → nothing.
// Every move (the first drop too) must also be at least `minMove` dollars per ticket (wants.json, default $5; a watch's own
// "min $X" wins; "min 0" turns it off), so a 20% drop on a $14 ticket ($2.80) stays quiet. Crossing the target is never held
// back by the floor or the 3%: a price that reaches the target always alerts, and one that goes back over it (3%+) says so.
// A target already met on the very first check alerts at once (a price that's gone by the next check would never be told).
const FOLLOW = 0.03, GONE = 0.10, MIN_MOVE = 5;
const minMoveFor = g => [g && g.min, CFG.minMove, MIN_MOVE].find(v => v != null && v !== '' && isFinite(v)) * 1;
function judge(tier, price, target, now, minMove = minMoveFor()) {
  // tier = state for this tier: { first, low, lowDate, alerted, sent }
  const drop = (CFG.dropPct || 20) / 100, r = Math.round, floor = Math.max(0, +minMove || 0);
  const need = (ref, pct) => Math.max(ref * pct, floor);                           // a move has to clear the % and the $ floor
  if (!tier.first) {
    Object.assign(tier, { first: price, low: price, lowDate: now, alerted: null });
    if (!(target && price <= target)) return null;                                  // the baseline, silently
    tier.alerted = price; tier.sent = price;
    return { kind: 'drop', why: `at or under your $${target} target` };
  }
  const prevLow = tier.low;
  if (price < tier.low) { tier.low = price; tier.lowDate = now; }
  if (tier.alerted) {                                                               // already alerted: follow it
    const last = tier.sent || tier.alerted;
    const met = target && price <= target, tgt = met ? ` – at or under your $${target} target` : '';
    const reached = met && last > target;                                           // just crossed under the target: always told, however small the move
    if (reached || price <= last - need(last, FOLLOW)) {
      tier.sent = price;
      return { kind: 'update', dir: 'down', why: `${price < prevLow ? '⭐ new low – ' : '↓ '}down $${r(last - price)} from $${r(last)}${tgt}` };
    }
    const overTarget = target && last <= target && price > target;
    if (price >= last + (overTarget ? last * FOLLOW : need(last, GONE))) {
      tier.sent = price;
      return { kind: 'update', dir: 'up', why: `↑ up $${r(price - last)} from $${r(last)} – those seats are gone${overTarget ? `, back over your $${target} target` : ''}` };
    }
    return null;                                                                    // small move or the same price – stay quiet
  }
  let why = null;
  if (target && price <= target) why = `at or under your $${target} target`;
  else if (price <= prevLow - need(prevLow, drop)) why = `${r((1 - price / prevLow) * 100)}% below the $${r(prevLow)} low ($${r(prevLow - price)} less)`;
  if (!why) return null;
  tier.alerted = price; tier.sent = price;
  return { kind: 'drop', why };
}
async function launch() {
  const { chromium } = require('playwright');   // loaded here so the pure helpers above can be tested without a browser
  const args = ['--disable-blink-features=AutomationControlled'];
  const headless = process.env.HEADFUL !== '1';                                    // the workflow runs under xvfb so a real (headed) Chrome can be used
  try { return await chromium.launch({ channel: 'chrome', args, headless }); }     // GitHub runners ship Google Chrome
  catch (e) { dbg('system Chrome not available (' + e.message.split('\n')[0] + '), using Playwright Chromium'); return chromium.launch({ args, headless }); }
}

if (require.main !== module) { module.exports = { parseTickPick, parseSeatGeek, parseGtHomeEvents, gametimeBest, extractListings, seatsFour, isLower, judge, minMoveFor, CFG }; return; }

(async () => {
  const today = localDate(), until = addDays(today, CFG.daysAhead || 14), nowIso = new Date().toISOString();
  const seen = readJson(SEEN_FILE, {});
  const hist = readJson(HIST_FILE, {});
  for (const k of Object.keys(hist)) if (k.slice(0, 10) < localDate()) delete hist[k];   // games that are over
  for (const k of Object.keys(seen)) if (/^\d{4}-\d{2}-\d{2} /.test(k) && k.slice(0, 10) < today) delete seen[k];   // finished games' prices and alert state
  let cache = readJson(GAMES_FILE, { updated: null, games: [] });
  const stale = FORCE_DISCOVER || !cache.updated || Date.now() - Date.parse(cache.updated) > 24 * 3600e3;
  const browser = await launch();
  const errors = [];
  // Calendar: which teams (TEAMS line of "Personal: life settings") and any games/targets asked for ("Personal: ticket watch", WATCH: lines)
  let watchEv = null;
  if (gcal.ready) {
    try {
      const settings = await gcal.findByTitle('Personal: life settings', 'life settings', { back: 730 });
      const teamsLine = settings && ((settings.description || '').match(/^\s*TEAMS:\s*(.+)$/m) || [])[1];
      if (teamsLine) {
        const names = teamsLine.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
        // any NBA/NFL/NHL team on the TEAMS line gets its home games auto-watched; the Denver teams keep their extra config from wants.json
        const picked = [], unknown = [];
        for (const n of names) {
          const local = CFG.teams.find(t => (t.aliases || [t.name.toLowerCase()]).some(a => n.includes(a)));
          const hit = Teams.parse(n)[0], any = hit && hit.teams.length === 1 ? hit.teams[0] : null;
          const t = local ? { ...(any || {}), ...local, gametime: local.gametime || (any && any.slug) } : any ? { name: any.name, full: any.full, league: any.league, gametime: any.slug, aliases: any.aliases } : null;
          if (t && !picked.some(p => p.name === t.name)) picked.push(t); else if (!t) unknown.push(n);
        }
        if (picked.length) { CFG.teams = picked; console.log(`Teams from calendar settings: ${picked.map(t => t.name).join(', ')}${unknown.length ? ' (no config yet for: ' + unknown.join(', ') + ')' : ''}`); }
      }
      watchEv = await gcal.findByTitle('Personal: ticket watch', 'ticket watch');
      const d = watchEv ? watchEv.description || '' : '';
      CFG.muted = Mutes.parse(d);
      CFG.games.push(...WatchLine.parse(d));   // WATCH: date team vs opp | all $80 | lower $150 | min $10
    } catch (e) { console.log('Calendar read failed: ' + e.message.slice(0, 120)); }
  }
  try {
    if (stale) {
      console.log('Refreshing home-game schedule…');
      const games = [], answered = [];
      for (const team of CFG.teams) { const d = await discoverTeam(browser, team); games.push(...d.games); if (d.answered) answered.push(team.name); }
      // a game the refreshed schedule no longer lists stays checked (flagged `unlisted`), so a pulled game alerts instead of vanishing
      if (games.length) cache = { updated: nowIso, games: Seats.mergeSchedule(cache.games, games, { today, teams: CFG.teams.map(t => t.name), answered }) };
      else errors.push('schedule discovery found no games');
    }
    // manual games (calendar WATCH lines / wants.json): any NBA/NFL/NHL team, home or away – found on that team's Gametime schedule
    cache.games = cache.games.filter(g => !g.manual).map(({ target, watched, min, ...g }) => g);   // manual watches are rebuilt every run, so a "stop" sticks
    for (const g of CFG.games || []) {
      const hit = cache.games.find(x => x.team === g.team && x.date === g.date);
      if (hit) { Object.assign(hit, { target: g.target, min: g.min, opponent: g.opponent && g.opponent !== 'TBD' ? g.opponent : hit.opponent, watched: true }); continue; }
      const entry = Object.assign({ venue: (CFG.teams.find(t => t.name === g.team) || {}).venue, manual: true }, g);
      const t = Teams.byName(g.team) || ((Teams.parse(g.team)[0] || {}).teams || [])[0];
      if (t) try {
        const found = await findGame(t, { date: g.date, oppText: g.opponent && g.opponent !== 'TBD' ? g.opponent : null });
        const was = (seen[gameKey(entry)] || {}).gt;                                // its Gametime event from earlier checks
        if (found) Object.assign(entry, { time: found.time, venue: found.venue, gametimeId: found.gametimeId, gametime: found.gametime, opponent: g.opponent && g.opponent !== 'TBD' ? g.opponent : found.opponent, away: !found.home });
        else if (was && was.id) { Object.assign(entry, { gametimeId: was.id, gametime: was.url, time: was.time, unlisted: true }); console.log(`  ${g.team} on ${g.date} is no longer on Gametime's schedule – checking its old listing`); }
        else console.log(`  no Gametime listing yet for ${g.team} on ${g.date}`);
      } catch (e) { errors.push(`${g.team} schedule: ${e.message.slice(0, 80)}`); }
      cache.games.push(entry);
    }
    const upcoming = cache.games.filter(g => g.date >= today && (g.date <= until || g.manual || g.watched) && !Mutes.isMuted(g, CFG.muted)).sort((a, b) => a.date.localeCompare(b.date));
    if ((CFG.muted || []).length) console.log(`Muted: ${CFG.muted.map(Mutes.describe).join(', ')}`);
    console.log(`${cache.games.filter(g => g.date >= today).length} home game(s) known, ${upcoming.length} within ${CFG.daysAhead || 14} days.`);
    let EW = { games: {} };
    try { EW = await Elsewhere.refresh(browser, upcoming); } catch (e) { console.log('Elsewhere failed: ' + e.message.slice(0, 120)); }
    const ewLine = g => Elsewhere.line(EW.games[gameKey(g)]);
    const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: 'en-US' });
    const alerts = [], checks = [];
    for (const g of upcoming) {
      const team = CFG.teams.find(t => t.name === g.team) || Teams.byName(g.team) || {};
      const key = `${g.date} ${g.team} vs ${g.opponent}`;
      const results = [];
      const gt = await readGametime(g, team); if (gt) results.push(gt);
      if ((!gt || gt.error || !gt.all) && team.tickpick) for (const site of ['tickpick']) { const r = await readSite(ctx, site, g, team); if (r) results.push(r); }
      const okRes = results.filter(r => !r.error);
      results.filter(r => r.error).forEach(r => errors.push(`${key} ${r.site}: ${r.error}`));
      const best = tier => okRes.filter(r => r[tier]).map(r => ({ ...r[tier], site: r.site, url: r.url })).sort((a, b) => a.price - b.price)[0] || null;
      const all = best('all'), lower = best('lower');
      console.log(`  ${key}: all ${all ? money(all.price) + ' ' + all.site + ' sec ' + all.section : 'n/a'} | lower ${lower ? money(lower.price) + ' ' + lower.site + ' sec ' + lower.section : 'n/a'}` + (okRes.length ? '' : '  (no data)'));
      const st = seen[key] || (seen[key] = { all: {}, lower: {} });
      if (!hist[key] && st.last && st.last.at && (st.last.all || st.last.lower))   // start the chart from the last reading before charts existed
        hist[key] = [[Math.floor(Date.parse(st.last.at) / 1000), st.last.all ? Math.round(st.last.all.price) : null, st.last.lower ? Math.round(st.last.lower.price) : null]];
      if (g.gametimeId) st.gt = { id: g.gametimeId, url: g.gametime, time: g.time };   // so a manual watch dropped from the schedule can still be checked
      checks.push({ g, st, all, lower, answered: okRes.length > 0, url: (all && all.url) || g.gametime || g.tickpick || null,
        ev: Seats.evidence({ answered: okRes.length > 0, all, notFound: !!(gt && gt.notFound), unlisted: !!g.unlisted }),
        error: results.length ? results.filter(r => r.error).map(r => `${r.site}: ${r.error}`).join('; ') : 'no listing yet' });
      const ew = Elsewhere.lowest(EW.games[key]);
      if (all || lower || ew != null) {                             // price history for the charts: keep a point on every change, else one every 30 min
        const h = hist[key] || (hist[key] = []), pt = [Math.floor(Date.now() / 1000), all ? Math.round(all.price) : null, lower ? Math.round(lower.price) : null, ew], prev = h[h.length - 1];
        if (!prev || prev[1] !== pt[1] || prev[2] !== pt[2] || (prev[3] ?? null) !== pt[3] || pt[0] - prev[0] >= 1800) h.push(pt);
      }
      for (const [tier, val] of [['all', all], ['lower', lower]]) {
        if (!val) continue;
        const before = JSON.stringify(st[tier] || {});                 // put back if the post fails, so the next check alerts again
        const j = judge(st[tier], val.price, g.target && g.target[tier], today, minMoveFor(g));
        if (j) alerts.push({ g, tier, val, why: j.why, kind: j.kind, other: tier === 'all' ? lower : all, undo: () => { st[tier] = JSON.parse(before); } });
      }
    }
    await ctx.close();
    // seat alerts: sold out for 4 / back / no longer listed / listed again – each confirmed on 2 checks; a failed read is no evidence
    const odd = Seats.suspicious(checks.map(c => c.ev));
    if (odd) console.log('Every game read as sold out or gone at once – treating it as a source problem: no seat alerts this check.');
    const seatAlerts = [];
    for (const c of checks) {
      const ev = odd ? null : c.ev, gone = ev === 'gone';
      Readings.record(c.st, { at: nowIso, all: c.all, lower: c.lower, answered: c.answered, gone, error: gone ? 'no longer listed on the source' : c.error });   // the board still says what the source said
      const before = JSON.stringify(c.st.seats || null);
      const a = Seats.observe(c.st, ev, { at: nowIso, all: c.all, lower: c.lower, url: c.url });
      if (a) seatAlerts.push({ g: c.g, ...a, undo: () => { const b = JSON.parse(before); if (b) c.st.seats = b; else delete c.st.seats; } });
    }
    if (seatAlerts.length) {
      const text = Seats.message(seatAlerts, { qty: QTY, niceDate });
      console.log('\n' + text);
      if (!DRY && !await tryPost('seat alert', () => notify(text))) seatAlerts.forEach(a => a.undo());
    }
    if (alerts.length) {
      const lines = [alerts.some(a => a.kind === 'drop') ? '🚨 *TICKET DROP*' : '🎟 *Ticket price update*'], mine = [];
      for (const a of alerts) {
        const when = `${niceDate(a.g.date)}${a.g.time ? ' ' + a.g.time : ''}`;
        const block = [];
        block.push(`*${a.g.team} vs ${a.g.opponent} ${when} – ${money(a.val.price)}/ticket for ${QTY} (${money(a.val.price * QTY)}) ${a.tier === 'lower' ? 'lower bowl' : 'anywhere'} – sec ${a.val.section}${a.val.row ? ' row ' + a.val.row : ''} on ${a.val.site === 'tickpick' ? 'TickPick (all-in)' : a.val.site === 'gametime' ? 'Gametime (all-in)' : a.val.site}*`);
        block.push(a.val.url);
        if (ewLine(a.g)) block.push(ewLine(a.g));
        const ti = a.tier === 'lower' ? 2 : 1, ln = lowNote(hist[gameKey(a.g)], ti, a.val.price);
        const hint = buyHint(hist[gameKey(a.g)], ti, a.val.price, { date: a.g.date, target: a.g.target && a.g.target[a.tier] });
        block.push(`${a.why}${ln ? ' · ' + ln : ''}${hint && !/target/.test(hint) ? ' · 💡 ' + hint : ''}${a.other ? `; ${a.tier === 'lower' ? 'anywhere' : 'lower bowl'} ${money(a.other.price)} (${a.other.site} sec ${a.other.section})` : ''}`);
        if (asked(a.g)) mine.push({ g: a.g, text: block.join('\n') }); else lines.push(...block);
      }
      lines.push('Prices move – confirm before buying.');
      const embeds = await gameEmbeds(browser, mine, hist);
      const text = lines.join('\n');
      console.log('\n' + text + (mine.length ? '\n' + mine.map(m => m.text).join('\n') : ''));
      const posted = DRY ? (saveCharts(embeds), true) : await tryPost('price alert', () => notify(text, embeds));
      if (!posted) alerts.forEach(a => a.undo());                     // not told: the next check alerts again instead of going quiet
      if (posted && !DRY && gcal.ready) for (const a of alerts.filter(x => x.kind === 'drop')) {   // calendar gets the drop, not every follow-up
        try { await gcal.insert({ summary: `Personal: ticket drop – ${a.g.team} vs ${a.g.opponent} ${niceDate(a.g.date)} – ${money(a.val.price)}/ticket for ${QTY}${a.tier === 'lower' ? ' (lower bowl)' : ''}`, when: gcal.nextQuarter(),
          description: `${money(a.val.price)}/ticket, ${money(a.val.price * QTY)} for ${QTY} (all-in) – ${a.tier === 'lower' ? 'lower bowl' : 'anywhere'} sec ${a.val.section}${a.val.row ? ' row ' + a.val.row : ''} on ${a.val.site}\n${a.why}\n${a.other ? (a.tier === 'lower' ? 'Anywhere' : 'Lower bowl') + ': ' + money(a.other.price) + ' (sec ' + a.other.section + ')\n' : ''}${a.val.url}\nPrices move – confirm before buying.` }); }
        catch (e) { console.log('Calendar alert event failed: ' + e.message.slice(0, 120)); }
      }
    } else console.log('No drops.');
    if (!DRY && gcal.ready && upcoming.length) {                   // the log event the morning brief / Sunday reset read
      try {
        const logEv = await gcal.ensureSilent('Price watch: Broncos & Avs tickets (log)', ['Ticket prices for 4 together, kept current by the game-price-watcher (GitHub Actions). All-in prices from TickPick.'], 'TICKET-WATCH-LOG');
        const rows = upcoming.map(g => { const k = gameKey(g), st = seen[k] || { all: {}, lower: {} }, r = Readings.reading(st);   // last good price + age when a source fails
          const tier = t => Readings.logTier(r, t, st[t], { today, qty: QTY });
          const seats = st.seats && st.seats.state === 'none' ? ` | SOLD OUT for ${QTY} together` : '';
          return `${g.date} ${g.team} vs ${g.opponent} | ALL ${tier('all')} | LOWER ${tier('lower')}${seats}`; });
        const keep = (logEv.description || '').split('\n').filter(l => /^(Ticket prices|Notes:)/.test(l));
        await gcal.patch(logEv.id, { description: [...keep, ...rows, 'TICKET-WATCH-LOG'].join('\n') });
      } catch (e) { console.log('Calendar log failed: ' + e.message.slice(0, 120)); }
    }
    const REPORT_FILE = path.join(STATE_DIR, 'report.json');
    const alreadyToday = DAILY && readJson(REPORT_FILE, {})._date === today;
    if (alreadyToday) console.log("Daily board already posted today.");
    const readings = upcoming.map(g => Readings.reading(seen[gameKey(g)]));
    const hour = +new Date().toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });
    const held = DAILY && !alreadyToday && Readings.holdDaily(readings, hour);   // every source down: the next tick tries again (until noon)
    if (held) console.log('Daily board held: no game could be read this run; the next tick retries.');
    if (REPORT && upcoming.length && !alreadyToday && !held) {
      const prev = readJson(REPORT_FILE, {});
      const arrow = (now, old) => !now ? '' : !old ? '' : now < old * 0.97 ? ' ↓' : now > old * 1.03 ? ' ↑' : ' =';
      const lines = [`🎟 *Ticket prices – ${niceDate(today)}* (${QTY} together, all-in prices)`];
      const cur = {};
      let bestAll = null, bestLower = null;
      const mine = [];
      upcoming.forEach((g, gi) => {
        const key = `${g.date} ${g.team} vs ${g.opponent}`, r = readings[gi], l = r;
        const p = prev[key] || {};
        cur[key] = r.status === 'unread' ? { all: p.all, lower: p.lower } : { all: l.all && l.all.price, lower: l.lower && l.lower.price };   // tomorrow's arrows still compare with a real price
        const why = Readings.note(r);
        const note = (i, v) => { const n = v ? lowNote(hist[key], i, v.price) : ''; return !n ? '' : n.startsWith('⭐') ? ' ' + n : ' – ' + n; };
        const trendTxt = (i, v) => { const t = v ? trendNote(hist[key], i, v.price) : ''; return t ? ' · ' + t : ''; };
        const hint = gameHint(hist[key], l, { date: g.date, target: g.target });
        const none = r.status === 'none' || (r.status === 'ok' && !l.all);
        const anyTxt = l.all ? money(l.all.price) + ' anywhere (sec ' + l.all.section + ')' + arrow(l.all.price, p.all) + note(1, l.all) : none ? `no ${QTY} together listed` : 'n/a';
        const lowTxt = l.lower ? money(l.lower.price) + ' lower bowl (sec ' + l.lower.section + ')' + arrow(l.lower.price, p.lower) + note(2, l.lower) : r.status === 'ok' || none ? `lower bowl: none for ${QTY}` : 'lower bowl n/a';
        const tgtTxt = g.target ? [g.target.all && money(g.target.all), g.target.lower && money(g.target.lower) + ' lower'].filter(Boolean).join(' / ') : '';
        const ewMin = Elsewhere.lowest(EW.games[key]);
        if (asked(g)) mine.push({ g, text: [`*${niceDate(g.date)} ${g.team} vs ${g.opponent}*`, '🔵 ' + anyTxt + trendTxt(1, l.all), '🟠 ' + lowTxt + trendTxt(2, l.lower), ewLine(g) && '🟢 ' + ewLine(g), tgtTxt && '🎯 target ' + tgtTxt, hint && '💡 ' + hint, why.trim()].filter(Boolean).join('\n') });
        else lines.push(`${niceDate(g.date)} ${g.team} vs ${g.opponent} – ${anyTxt} · ${lowTxt}${ewMin != null ? ' · 1 ticket elsewhere from ' + money(ewMin) : ''}${tgtTxt ? ' · target ' + tgtTxt : ''}${hint ? ' · 💡 ' + hint : ''}${why}`);
        if (r.status !== 'ok') return;                                  // best value only from prices read this run
        if (l.all && (!bestAll || l.all.price < bestAll.price)) bestAll = { ...l.all, g };
        if (l.lower && (!bestLower || l.lower.price < bestLower.price)) bestLower = { ...l.lower, g };
      });
      if (bestAll) lines.push(`BEST VALUE: ${bestAll.g.team} vs ${bestAll.g.opponent} ${niceDate(bestAll.g.date)} ${money(bestAll.price)}` + (bestLower ? ` · lower bowl: ${bestLower.g.team} vs ${bestLower.g.opponent} ${niceDate(bestLower.g.date)} ${money(bestLower.price)}` : ''));
      if (Readings.footer(readings)) lines.push(Readings.footer(readings));
      lines.push(`Set a target here: "watch Nuggets vs Suns Nov 20 under 80 lower under 150". Alerts fire on ${CFG.dropPct || 20}%+ drops (and at least ${money(minMoveFor())}/ticket) anyway.`);
      if (mine.length) lines.push('*Your watches:*');
      const embeds = await gameEmbeds(browser, mine, hist);
      const text = lines.join('\n');
      console.log('\n' + text + (mine.length ? '\n' + mine.map(m => m.text).join('\n') : ''));
      if (!DRY) { if (await tryPost('price board', () => notify(text, embeds))) writeJson(REPORT_FILE, { ...cur, _date: today }); } else saveCharts(embeds);   // not marked sent: the next tick tries again
    }
    // "price graph …" requests from Discord/Pocket (files written by commands.js): sparklines for any tracked game, asked for or not
    const GR_DIR = path.join(STATE_DIR, 'graph-requests');
    const reqs = fs.existsSync(GR_DIR) ? fs.readdirSync(GR_DIR).filter(f => f.endsWith('.json')) : [];
    if (reqs.length) {
      const keys = [...new Set(reqs.flatMap(f => readJson(path.join(GR_DIR, f), {}).keys || []))].slice(0, 20);
      const items = keys.map(k => {
        const m = k.match(/^(\d{4}-\d{2}-\d{2}) (.+?) vs (.+)$/) || [];
        const g = cache.games.find(x => gameKey(x) === k) || { date: m[1], team: m[2], opponent: m[3] };
        const l = Readings.reading(seen[k]), h = hist[k] || [];
        const low = i => { const v = h.map(p => p[i]).filter(x => x != null); return v.length ? money(Math.min(...v)) : null; };
        const since = h.length ? new Date(h[0][0] * 1000).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }) : null;
        const tr = (i, v) => { const t = v ? trendNote(h, i, v.price) : ''; return t ? ' · ' + t : ''; }, hint = gameHint(h, l, { date: g.date, target: g.target });
        return { g, text: [`*${niceDate(g.date)} ${g.team} vs ${g.opponent}*`,
          `🔵 ${l.all ? money(l.all.price) + ' anywhere' : 'anywhere n/a'}${low(1) ? ' · low ' + low(1) : ''}${tr(1, l.all)}`,
          `🟠 ${l.lower ? money(l.lower.price) + ' lower bowl' : 'lower bowl n/a'}${low(2) ? ' · low ' + low(2) : ''}${tr(2, l.lower)}`,
          ewLine(g) && `🟢 ${ewLine(g)}${low(3) ? ' · low ' + low(3) : ''}`,
          hint && '💡 ' + hint,
          Readings.note(l).trim(),
          since ? `since ${since}` : ''].filter(Boolean).join('\n') };
      });
      const embeds = await gameEmbeds(browser, items, hist);
      console.log(`Graph request(s): ${keys.join(', ')}`);
      const note = reqs.map(f => readJson(path.join(GR_DIR, f), {}).note).find(Boolean);   // optional custom header
      if (!DRY) { if (await tryPost('price graphs', () => notify(note || '📈 *Price graphs*', embeds))) for (const f of reqs) fs.unlinkSync(path.join(GR_DIR, f)); } else saveCharts(embeds);   // kept for the next check
    }
    if (errors.length) console.log('errors: ' + errors.join('; '));
    if (!DRY) {
      // tell him once a day if nothing could be read at all
      const allFailed = upcoming.length && !Object.values(seen).some(s => s.last && s.last.at === nowIso && (s.last.all || s.last.lower));
      if (allFailed && (!seen._failNotified || Date.now() - Date.parse(seen._failNotified) > 24 * 3600e3)) {
        if (await tryPost('read-failure notice', () => notify('⚠️ Game price watcher could not read any ticket listings: ' + errors.slice(0, 4).join('; ')))) seen._failNotified = nowIso;
      }
      writeJson(SEEN_FILE, seen); writeJson(HIST_FILE, hist); if (EW.at) Elsewhere.write(EW); writeJson(GAMES_FILE, { ...cache, games: cache.games.filter(g => !g.manual).map(({ target, watched, min, ...g }) => g) });
    }
    console.log(`\nDone: ${upcoming.length} game(s) checked, ${alerts.length} alert(s); errors: ${errors.length ? errors.length : 'none'}${postFailures.length ? '; Discord posts that failed (retried next check): ' + postFailures.join(', ') : ''}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
