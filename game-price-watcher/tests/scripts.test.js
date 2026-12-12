// Tests for the background scripts, on real picks-log / slate text (tests/fixtures). Run: node --test tests/
// CI: .github/workflows/test.yml on every push; failures are reported to "Personal: app check" for the App doctor.
// Each test pins down something that actually broke (or nearly did) – keep adding one per bug.
'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const F = n => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const LOG = F('log.txt'), ARCH = F('archive.txt'), SLATE = F('slate.txt'), NFL = F('nfl-slate.txt');

const info = require('../pickinfo');
const { build } = require('../picks');
const nfl = require('../nflparlay');
const bank = require('../bankroll');
const { grade, withLine } = require('../grade');
const { markPlaced } = require('../forward');
const { checkLineup, checkNfl, nflPosts } = require('../outcheck');

test('picks log lines give each pick its sport and game time', () => {
  const rows = info.fromLog(LOG, '2026-11-13').filter(r => !r.parlay);
  assert.deepStrictEqual(rows.map(r => [r.sport, r.time]), [['CFB', '5:00 PM'], ['NHL', '7:00 PM'], ['CFB', '8:15 PM']]);
});
test('Discord time stamps follow Denver time, DST included', () => {
  assert.strictEqual(new Date(info.epoch('2026-11-13', '5:00 PM') * 1000).toISOString(), '2026-11-14T00:00:00.000Z');   // MST
  assert.strictEqual(new Date(info.epoch('2026-07-04', '7:10 PM') * 1000).toISOString(), '2026-07-05T01:10:00.000Z');   // MDT
});
test('#general lineup: every pick has sport + time, no dollars, parlay kept', () => {
  const ctx = { date: '2026-11-13', discord: true, log: info.fromLog(LOG, '2026-11-13'), slate: info.fromSlate(SLATE) };
  const text = build(SLATE, 'Fri Nov 13', ctx);
  assert.ok(text && !/\$\s?\d/.test(text), 'no dollar amounts in the shared channel');
  assert.deepStrictEqual(checkLineup(text, SLATE), []);
});
test('an NFL Sunday block in the slate does not leak into the daily lineup', () => {
  const ctx = { date: '2026-11-15', discord: true, log: [], slate: [] };
  const text = build(NFL, 'Sun Nov 15', ctx);
  assert.strictEqual(text.split('\n').filter(l => /^•/.test(l) && !/Parlay/.test(l)).length, 1);
});
test('NFL Sunday parlay: legs, upset flag, 3 reasons each, posts fit Discord, no dollars', () => {
  const p = nfl.parse(NFL);
  assert.strictEqual(p.legs.length, 3);
  assert.deepStrictEqual(p.legs.map(l => l.upset), [false, true, false]);
  assert.ok(p.legs.every(l => l.reasons.length === 3));
  const msgs = nfl.messages(p, '2026-11-15', 'Sun Nov 15');
  assert.ok(msgs.every(m => m.length <= 1900 && !/\$\s?\d/.test(m)));
  assert.deepStrictEqual(checkNfl(msgs, NFL), []);
  assert.match(checkNfl(msgs, NFL.replace('- UPSET: ', '- ')).join(), /no upset/);
});
test('two bankrolls from the real log + archive', () => {
  const c = bank.compute(LOG, [ARCH]);
  assert.strictEqual(c.current, 117.88, 'picks bankroll');
  assert.strictEqual(c.placed.current, 99.4, 'placed bankroll');
});
test('bankroll line: repairs the garbled part, stays stable on re-run, keeps "$" amounts intact', () => {
  const c = bank.compute(LOG, [ARCH]);
  const once = bank.withCurrent(LOG, c, 'now'), twice = bank.withCurrent(once, c, 'now');
  const line = once.split('\n')[0];
  assert.strictEqual(once, twice);
  assert.strictEqual((line.match(/\| current \$/g) || []).length, 1);
  assert.ok(!/\| current (?!\$)/.test(line));
  assert.match(line, /current \$117\.88 .*placed bankroll \$99\.40/);
});
test('"placed: not yet" is never read as "no"', () => {
  const l = '2026-11-13 | Rangers -1.5 puck line @ Canucks (NHL) | +114 | DraftKings | Low | 1u ($2, returns $4.28) | 7:00 PM MT | placed: not yet | result: pending';
  assert.strictEqual((l.match(/placed:\s*(not yet|yes|slip|no)/i) || [])[1], 'not yet');
  for (const f of fs.readdirSync(path.join(__dirname, '..')).filter(f => f.endsWith('.js')))
    assert.ok(!/yes\|slip\|no\|not yet/.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')), `${f} has the alternation that reads "not yet" as "no"`);
});
test('your line swaps into spreads and totals', () => {
  assert.strictEqual(withLine('Pittsburgh -3.5 vs Florida State', '-4'), 'Pittsburgh -4 vs Florida State');
  assert.strictEqual(withLine('Bills @ Vikings Under 43.5', '44.5'), 'Bills @ Vikings Under 44.5');
});
test('grading moneyline, spread push and totals', () => {
  const g = (a, as, b, bs) => ({ done: true, teams: [{ abbr: a, score: as, names: [a === 'PIT' ? 'Pittsburgh' : 'Florida State', a] }, { abbr: b, score: bs, names: [b === 'FSU' ? 'Florida State' : 'Pittsburgh', b] }] });
  assert.strictEqual(grade('Pittsburgh ML', g('PIT', 24, 'FSU', 20)).res, 'W');
  assert.strictEqual(grade('Pittsburgh -4 vs Florida State', g('PIT', 24, 'FSU', 20)).res, 'P');
  assert.strictEqual(grade('Pittsburgh -3.5 vs Florida State', g('PIT', 24, 'FSU', 21)).res, 'L');
  assert.strictEqual(grade('Pittsburgh vs Florida State Over 44.5', g('PIT', 24, 'FSU', 21)).res, 'W');
});
test('Discord "placed" back-fills earlier days', () => {
  assert.strictEqual(markPlaced(LOG, '11/12 wild').day, '2026-11-12');
  assert.ok(markPlaced(LOG, 'nov 12 all').hit.length >= 3);
});
test('recording bets placed at his odds, plus his own 2-leg parlay of the picks', () => {
  const { apply } = require('../record');
  const r = apply(F('nov14.txt'), '2026-11-14', [{ word: 'Wild', odds: '-130' }, { word: 'Oilers', odds: '-148' }], { legs: ['Wild', 'Oilers'], odds: '+196', stake: 2 });
  assert.match(r.desc, /Wild ML @ Bruins.*placed: yes \(your odds -130\).*yours: W \+\$1\.53/);
  assert.match(r.desc, /Oilers ML @ Maple Leafs.*placed: yes \(your odds -148\).*yours: W \+\$1\.35/);
  assert.match(r.desc, /SLIP: 2026-11-14 \| Parlay: Wild ML \/ Oilers ML \| \+196 \| \$2\.00 to win \$3\.92 \| DraftKings \| won \+\$3\.92/);
  assert.strictEqual(bank.compute(r.desc, []).placed.current, 106.8);   // $100 + 1.53 + 1.35 + 3.92 (DraftKings' payouts)
  assert.strictEqual(bank.compute(r.desc, []).current, bank.compute(F('nov14.txt'), []).current, 'recording his bets must not move the picks bankroll');
  assert.strictEqual(apply(r.desc, '2026-11-14', [], { legs: ['Wild', 'Oilers'], odds: '+196', stake: 2 }).desc.split('SLIP: 2026-11-14').length, 2, 'no duplicate slip on a re-run');
});
test('CLV line is counted in code: Wake Forest -104 that closed +115 did NOT beat the close (Nov 15 miscount 16 vs 15)', () => {
  const log = F('nov15-clv.txt'), arch = F('archives-nov15.txt');
  assert.strictEqual(bank.clvVerdict(log.split('\n').find(l => /^2026-11-14 \| Wake Forest/.test(l))), false);
  const c = bank.clv(log, [arch]);
  assert.strictEqual(c.line, 'CLV: 15 of 25 known beat the close (Nov 14: Wild beat the close; Wake Forest and Oilers did not)');
  const once = bank.withClv(log, c);
  assert.strictEqual(bank.withClv(once, bank.clv(once, [arch])), once, 'stable on re-run');
  assert.strictEqual(once.split('\n').filter(l => /^CLV:/.test(l)).length, 1);
  assert.strictEqual(once.replace(/^CLV:.*$/m, ''), log.replace(/^CLV:.*$/m, ''), 'only the CLV line changes');
});

test('price message dots match the chart lines: 🔵 anywhere, 🟠 lower bowl, 🟢 1 ticket elsewhere (Nov 17: was ⚪)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'watch.js'), 'utf8');
  assert.ok(!src.includes('⚪'), 'no white dot');
  assert.ok(/'🟢 ' \+ ewLine/.test(src) && /`🟢 \$\{ewLine/.test(src), 'green dot on both "elsewhere" lines');
  const C = require('fs').readFileSync(require('path').join(__dirname, '..', 'charts.js'), 'utf8');
  assert.match(C, /all: '#3987e5', lower: '#d95926', ew: '#199e70'/, 'chart: blue, orange, green');
});

test('a morning tick of his own line on an already-graded pick is graded by "grade.js --yours" (Nov 17 Vikings +3)', () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, ['-r', path.join(__dirname, 'fake-grade-env.js'), path.join(__dirname, '..', 'grade.js'), '--yours'],
    { encoding: 'utf8', env: { ...process.env, FAKE_LOG: path.join(__dirname, 'fixtures', 'nov15-yours.txt') } });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = r.stdout.split('PATCHED\n')[1] || '';
  assert.match(out, /Vikings \+2\.5 @ Packers .*result: W \(MIN 30-10\) \+0\.91u, yours: W \+\$1\.96 \(auto-graded\)/, r.stdout);
  assert.match(out, /Predators ML @ Wild .*result: pending/, 'today\'s ungraded pick is left for the main grading window');
  assert.ok(!/nhl/.test(r.stdout), '--yours does not look up games for lines it leaves alone');
});
test('PICKS RECORD is counted in code: Nov 20 line was stuck at Nov 18 (24-15 / 3-11 instead of 25-17 / 3-12)', () => {
  const log = F('nov20-log.txt'), arch = F('archives-nov20.txt');
  const r = bank.record(log, [arch]);
  assert.strictEqual(r.text, 'singles 25-17-0, +7.03u | parlays 3-12, +1.49u | combined +8.52u on 51u risked');
  const once = bank.withRecord(log, r);
  assert.strictEqual(once.split('\n')[3], 'PICKS RECORD (every recommendation, placed or not; units only): singles 25-17-0, +7.03u | parlays 3-12, +1.49u | combined +8.52u on 51u risked (log started Fri Nov 6, 2026)');
  assert.strictEqual(bank.withRecord(once, bank.record(once, [arch])), once, 'stable on re-run');
  assert.strictEqual(once.replace(/^PICKS RECORD.*$/m, ''), log.replace(/^PICKS RECORD.*$/m, ''), 'only the PICKS RECORD line changes');
  assert.strictEqual(bank.record('2026-11-18 | Bruins ML | +102 | DraftKings | Low | 1u ($2.50) | placed: yes (your odds -110) | result: W (BOS 4-1) +1.02u, yours: W +$2.27').su, 1.02, 'units come from the pick, not "yours:"');
});

// Nov 21: "Watch stop nuggets" STARTED a Nuggets watch, and stopping never silenced the automatic home-game posts.
test('ticket commands: any stop wording stops (and mutes automatic games), never starts a watch; resume turns it back on', () => {
  const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
  const dir = path.join(__dirname, '..'), W = path.join(dir, 'wants.json'), orig = fs.readFileSync(W, 'utf8');
  const run = text => {
    const r = spawnSync('node', ['commands.js', '--text', text], { cwd: dir, env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: '' } });
    assert.ok([0, 3].includes(r.status), String(r.stderr)); return { out: String(r.stdout), c: JSON.parse(fs.readFileSync(W, 'utf8')) };
  };
  const reset = () => { const c = JSON.parse(orig); c.games = [{ team: 'Nuggets', opponent: 'Houston Rockets', date: '2099-11-20' }, { team: 'Broncos', opponent: 'Las Vegas Raiders', date: '2099-11-22' }]; c.muted = []; fs.writeFileSync(W, JSON.stringify(c)); };
  try {
    for (const [text, games, muted] of [['Watch stop nuggets', 1, [{ team: 'Nuggets' }]], ['watch stop all', 0, [{ all: true }]], ['stop', 0, [{ all: true }]],
      ['cancel the avs', 2, [{ team: 'Avs' }]], ['no more broncos games', 1, [{ team: 'Broncos' }]], ['mute everything', 0, [{ all: true }]], ['stop watching', 0, [{ all: true }]]]) {
      reset(); const r = run(text);
      assert.ok(!/Got it – watching/.test(r.out), `"${text}" must not start a watch`);
      assert.strictEqual(r.c.games.length, games, text); assert.deepStrictEqual(r.c.muted, muted, text);
    }
    reset(); run('stop nuggets'); assert.deepStrictEqual(run('resume nuggets').c.muted, []);
    reset(); run('stop all'); assert.deepStrictEqual(run('resume all').c.muted, []);
    const M = require('../mutes');
    assert.ok(M.isMuted({ team: 'Nuggets', date: '2099-11-25' }, [{ team: 'Nuggets' }]));
    assert.ok(!M.isMuted({ team: 'Nuggets', date: '2099-11-25', manual: true }, [{ all: true }]), 'a game he asked for is never muted');
    assert.deepStrictEqual(M.parse('x\nMUTE: all\nMUTE: 2099-11-20 Avalanche'), [{ all: true }, { date: '2099-11-20', team: 'Avalanche' }]);
  } finally { fs.writeFileSync(W, orig); }
});

test('ticket commands: "target" changes or clears a watched game\'s target, keeping the other tier', () => {
  const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
  const dir = path.join(__dirname, '..'), W = path.join(dir, 'wants.json'), orig = fs.readFileSync(W, 'utf8');
  const run = text => { const r = spawnSync('node', ['commands.js', '--text', text], { cwd: dir, env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: '' } });
    assert.ok([0, 3].includes(r.status), String(r.stderr)); return { out: String(r.stdout), c: JSON.parse(fs.readFileSync(W, 'utf8')) }; };
  const tg = (c, team) => c.games.find(g => g.team === team).target;
  const x = new Date(Date.now() + 20 * 864e5), d = x.toLocaleDateString('en-CA', { timeZone: 'America/Denver' }), md = +d.slice(5, 7) + '/' + +d.slice(8);
  const reset = () => { const c = JSON.parse(orig); c.games = [{ team: 'Seahawks', opponent: 'New York Giants', date: d, target: { all: 200 } }, { team: 'Broncos', opponent: 'Las Vegas Raiders', date: '2099-11-22' }]; c.muted = []; fs.writeFileSync(W, JSON.stringify(c)); };
  try {
    reset(); assert.deepStrictEqual(tg(run('target Seahawks 150').c, 'Seahawks'), { all: 150 });
    assert.deepStrictEqual(tg(run('change the seahawks target to lower 300').c, 'Seahawks'), { all: 150, lower: 300 });
    assert.deepStrictEqual(tg(run(`Seahawks ${md} target $120`).c, 'Seahawks'), { all: 120, lower: 300 });
    assert.deepStrictEqual(tg(run('price target broncos 90 lower 180').c, 'Broncos'), { all: 90, lower: 180 });
    assert.deepStrictEqual(tg(run('clear lower target broncos').c, 'Broncos'), { all: 90 });
    assert.strictEqual(tg(run('remove target broncos').c, 'Broncos'), undefined);
    const r = run('target Broncos'); assert.match(r.out, /What price/); assert.strictEqual(r.c.games.length, 2);
    assert.deepStrictEqual(tg(run('watch Seahawks ' + md).c, 'Seahawks'), { all: 120, lower: 300 }, 're-watching keeps the target');
  } finally { fs.writeFileSync(W, orig); }
});

test('ticket commands: "watch … min 10" sets a per-game $ floor, kept on re-watch; "min 0" posts every move', () => {
  const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
  const dir = path.join(__dirname, '..'), W = path.join(dir, 'wants.json'), orig = fs.readFileSync(W, 'utf8');
  const run = text => { const r = spawnSync('node', ['commands.js', '--text', text], { cwd: dir, env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: '' } });
    assert.ok([0, 3].includes(r.status), String(r.stderr)); return { out: String(r.stdout), c: JSON.parse(fs.readFileSync(W, 'utf8')) }; };
  const x = new Date(Date.now() + 20 * 864e5), d = x.toLocaleDateString('en-CA', { timeZone: 'America/Denver' }), md = +d.slice(5, 7) + '/' + +d.slice(8);
  const game = c => c.games.find(g => g.team === 'Seahawks' && g.date === d);
  try {
    const c0 = JSON.parse(orig); c0.games = [{ team: 'Seahawks', opponent: 'New York Giants', date: d, target: { all: 200 } }]; c0.muted = []; fs.writeFileSync(W, JSON.stringify(c0));
    let r = run(`watch Seahawks ${md} min 10`);
    assert.strictEqual(game(r.c).min, 10); assert.deepStrictEqual(game(r.c).target, { all: 200 }, 'the 10 is not a target');
    assert.match(r.out, /ignoring moves under \$10\/ticket/); assert.match(r.out, /\(moves under \$10 ignored\)/);
    r = run(`watch Seahawks ${md} lower 300`);
    assert.strictEqual(game(r.c).min, 10, 're-watching keeps the floor'); assert.deepStrictEqual(game(r.c).target, { all: 200, lower: 300 });
    r = run(`watch Seahawks ${md} min 0`);
    assert.strictEqual(game(r.c).min, 0); assert.match(r.out, /on any move \(no \$ minimum\)/); assert.match(r.out, /every move posts/);
  } finally { fs.writeFileSync(W, orig); }
});

test('DM commands: flexible "done" / "placed" wording, but ordinary chat stays a note', () => {
  const F = require('../forward');
  for (const t of ['ok done', 'I did it', 'yep, finished', 'done', '✅', 'all done'])
    assert.ok(F.DONE.test(F.normalize(t)), t);
  for (const t of ['I placed the parlay', 'placed all', 'put in wild', 'just placed oilers'])
    assert.ok(F.PLACED(F.normalize(t)), t);
  for (const t of ['did you see the game', 'bet on the broncos tonight?', 'doneness of steak'])
    assert.ok(!F.DONE.test(F.normalize(t)) && !F.PLACED(F.normalize(t)), t);
});

test('totals follow the grades in the same grade.js run (Nov 21: app check at 1:41 PM saw Navy ML graded but PICKS RECORD/bankroll still at the old numbers)', () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, ['-r', path.join(__dirname, 'fake-grade-env.js'), path.join(__dirname, '..', 'grade.js')],
    { encoding: 'utf8', env: { ...process.env, FAKE_LOG: path.join(__dirname, 'fixtures', 'nov21-pending.txt'), FAKE_TODAY: '2026-11-21' } });
  assert.strictEqual(r.status, 0, r.stderr);
  const parts = r.stdout.split('PATCHED\n'), last = parts[parts.length - 1].split('\nPICKS-LOG')[0] + '\nPICKS-LOG';
  assert.ok(parts.length >= 3, 'grade.js wrote the grades and then the totals: ' + r.stdout);
  assert.match(last, /Navy ML vs Memphis .*result: W \(NAVY 38-34\) \+1\.42u/);
  assert.match(last, /PARLAY: Army ML .*result: L \(a leg lost\) -0\.5u/);
  assert.match(last, /^PICKS RECORD.*singles 2-1-0, \+1\.56u \| parlays 0-1, -0\.50u/m);
  assert.strictEqual(+(last.match(/\| current \$([\d.]+)/) || [])[1], bank.compute(last, []).current);
  assert.strictEqual(bank.compute(last, []).current, 102.4);
});
test('NFL post check reads only today\'s post (Nov 22: last Sunday\'s "(cont.)" message was counted too – 16 legs vs 11)', () => {
  const slate = n => 'NFL SUNDAY ML PARLAY: ' + n + ' legs @ DraftKings +3763 – 0.5u ($1.50, wins ~$56) – hits roughly 1 in 40\n' +
    Array.from({ length: n }, (_, i) => `- ${i === 1 ? 'UPSET: ' : ''}Team${i} ML -150 vs Other${i} – 11:00 AM MT\n` +
      [1, 2, 3].map(k => `  • reason ${k} for leg ${i}: ${'a long explanation of the matchup and recent form '.repeat(2)}`).join('\n')).join('\n') + '\n';
  const S15 = slate(12), S22 = slate(11);
  const old = nfl.messages(nfl.parse(S15), '2026-11-15', 'Sun Nov 15').map(m => m.replace(/ \(cont\.\) – Sun Nov 15/, ' (cont.)'));  // posted before continuations carried the date
  const now = nfl.messages(nfl.parse(S22), '2026-11-22', 'Sun Nov 22');
  assert.ok(old.length > 1 && now.length > 1, 'both posts span several messages');
  assert.ok(now.slice(1).every(m => m.includes('(cont.) – Sun Nov 22')), 'continuations carry the date');
  const channel = [...now.slice().reverse(), '**Picks of the day** Sun Nov 22', ...old.slice().reverse(), '**Picks of the day** Sun Nov 15'];   // newest first
  const mine = nflPosts(channel, 'Sun Nov 22');
  assert.deepStrictEqual(mine, now);
  assert.deepStrictEqual(checkNfl(mine, S22), []);
  const oldChan = channel.map(m => m.replace(/ \(cont\.\) – Sun Nov 22/, ' (cont.)'));   // old-style continuations today too
  assert.deepStrictEqual(checkNfl(nflPosts(oldChan, 'Sun Nov 22'), S22), []);
});

// Nov 25: Bradley's bet size can differ from the pick's ("your stake $5.00" from the app's Bet size box)
test('your stake: parsed, and a pending placed pick rides at your size', () => {
  assert.deepStrictEqual(bank.yours('x | placed: yes (your odds -115, your stake $5.00) | result: pending'), { line: null, odds: '-115', stake: 5 });
  assert.strictEqual(bank.yours('x | placed: yes | result: pending').stake, null);
  const l = '2026-11-25 | Sharks ML @ Ducks (NHL) | +124 | DraftKings | Low | 1u ($2.50, returns $5.60) | 8:00 PM MT | placed: yes (your stake $5.00) | close: pending | result: pending';
  assert.strictEqual(bank.compute(l, []).placed.pending, 5);
});

test('NFL parlay with indented legs (Nov 29: "  - leg" / "    • reason" read as 1 leg with 39 reasons, no upset)', () => {
  const S29 = F('nov29-nfl-slate.txt');
  const p = nfl.parse(S29);
  assert.strictEqual(p.legs.length, 10);
  assert.ok(p.legs.every(l => l.reasons.length === 3));
  assert.deepStrictEqual(p.legs.filter(l => l.upset).map(l => l.text), ['49ers ML +104 vs Seahawks']);
  assert.strictEqual(p.legs[9].time, '6:20 PM');
  const msgs = nfl.messages(p, '2026-11-29', 'Sun Nov 29');
  assert.deepStrictEqual(checkNfl(msgs, S29), []);
  // a 1-leg post (what went out with the old parser) is caught against the fixed parse
  assert.match(checkNfl([msgs[0].split('\n\n').slice(0, 2).join('\n\n')], S29).join(), /shows 1 NFL legs but the slate has 10/);
  // the header's leg count guards against any future parse/format drift
  assert.match(checkNfl(msgs, S29.replace('10 legs', '11 legs')).join(), /header says 11 legs but 10/);
});

// Pool focus and ski workout sat on "1 of 6" for weeks because they only moved on a spoken "practiced pool" /
// "did ski workout". After two showings of the same focus they now advance by themselves.
test('rotations auto-advance after two unlogged showings, and a logged session resets the count', () => {
  const { pick, shown, setCounter } = require('../rotations');
  let rot;
  const day = (logN) => { const p = pick(rot, logN); rot = shown(rot, p.n); return p; };
  assert.deepStrictEqual(day(1), { n: 1, advanced: false });   // night 1
  assert.deepStrictEqual(day(1), { n: 1, advanced: false });   // night 2
  assert.deepStrictEqual(day(1), { n: 2, advanced: true });    // night 3: moves on
  assert.deepStrictEqual(day(2), { n: 2, advanced: false });   // the log now says 2
  assert.deepStrictEqual(day(3), { n: 3, advanced: false });   // he logged it: count starts over
  rot = { n: 6, shows: 2 };
  assert.deepStrictEqual(pick(rot, 6), { n: 1, advanced: true }, 'wraps from 6 to 1');
  assert.strictEqual(setCounter('POOL-DAY: 1\nPOOL-NIGHTS: any', 'POOL-DAY:', 2), 'POOL-DAY: 2\nPOOL-NIGHTS: any');
  assert.strictEqual(setCounter('2026-12-01: practiced', 'SKI-DAY:', 3), 'SKI-DAY: 3\n2026-12-01: practiced');
});

// Discord command parsing (commands.js), pinned to a fixed "today" (Fri Dec 11, 2026) so dates never drift. Synthetic messages only.
test('ticket commands: dates, opponents and price targets parse from free-form messages', () => {
  const C = require('../commands'), T = '2026-12-11';
  const d = s => C.parseDate(s, T);
  assert.strictEqual(d('watch Avs Sat'), '2026-12-12');
  assert.strictEqual(d('watch Avs fri'), '2026-12-11', 'a bare weekday that is today means today');
  assert.strictEqual(d('watch Avs next fri'), '2026-12-18');
  assert.strictEqual(d('watch Nuggets tomorrow'), '2026-12-12');
  assert.strictEqual(d('watch Lakers vs Celtics Dec 25'), '2026-12-25');
  assert.strictEqual(d('watch Nuggets Jan 3rd'), '2027-01-03', 'a month already past rolls to next year');
  assert.strictEqual(d('watch Nuggets 12/20 under $90'), '2026-12-20');
  assert.strictEqual(d('watch Nuggets 2027-02-01'), '2027-02-01');
  assert.strictEqual(d('watch Nuggets vs Suns'), null, '"Suns" is not Sunday');
  assert.strictEqual(C.parseOpponent('watch Nuggets vs Trail Blazers on Dec 4'), 'Trail Blazers');
  assert.strictEqual(C.parseOpponent('watch Broncos against Raiders'), 'Raiders');
  assert.strictEqual(C.parseOpponent('watch Maple Leafs'), null);
  assert.deepStrictEqual(C.parseTargets('watch Nuggets vs Suns Nov 20 under 80 lower under 150'), { lower: 150, all: 80 });
  assert.deepStrictEqual(C.parseTargets('watch nuggets lower bowl under $200'), { lower: 200 });
  assert.strictEqual(C.parseTargets('watch Avs Sat'), null);
  assert.deepStrictEqual(C.targetAmounts('target Seahawks Dec 13 lower 300'), { all: null, lower: 300 }, 'the date is not a price');
  assert.deepStrictEqual(C.targetAmounts('target 49ers 150'), { all: 150, lower: null }, '"49ers" is not a price');
  assert.deepStrictEqual(C.targetAmounts('change the nuggets target to 90 lower 180'), { all: 90, lower: 180 });
  assert.deepStrictEqual(C.targetAmounts('target broncos 12/20 $75'), { all: 75, lower: null });
});

test('ticket commands: shared nicknames settle from the other team, a league word or a city; otherwise ask', () => {
  const { parse } = require('../teams');
  const names = s => parse(s).map(h => h.teams.map(t => t.full).join(' / '));
  assert.deepStrictEqual(names('watch Kings vs Lakers'), ['Sacramento Kings', 'Los Angeles Lakers']);
  assert.deepStrictEqual(names('watch Avs vs Kings'), ['Colorado Avalanche', 'Los Angeles Kings']);
  assert.deepStrictEqual(names('watch NHL Kings'), ['Los Angeles Kings']);
  assert.deepStrictEqual(names('watch LA Kings'), ['Los Angeles Kings']);
  assert.deepStrictEqual(names('watch panthers vs hurricanes'), ['Florida Panthers', 'Carolina Hurricanes']);
  assert.strictEqual(parse('watch Jets')[0].teams.length, 2, 'bare "Jets" stays ambiguous so the bot asks which');
});

test('ticket commands: typed "help" lists the commands and changes nothing', () => {
  const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
  const C = require('../commands');
  for (const s of ['help', 'Help', 'commands', '?', 'what can you do']) assert.ok(C.isHelp(s), s);
  for (const s of ['watch Nuggets', 'stop all', 'helpful Nuggets']) assert.ok(!C.isHelp(s), s);
  for (const cmd of ['watch ', 'target ', 'stop all', 'resume ', 'watch list', 'report', 'price graph']) assert.ok(C.HELP.includes(cmd), `help mentions "${cmd}"`);
  assert.ok(C.HELP.length < 1990, 'fits in one Discord message');
  const dir = path.join(__dirname, '..'), W = path.join(dir, 'wants.json'), orig = fs.readFileSync(W, 'utf8');
  try {
    const r = spawnSync('node', ['commands.js', '--text', 'help'], { cwd: dir, env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: '' } });
    assert.strictEqual(r.status, 0, String(r.stderr));
    assert.match(String(r.stdout), /reply: .*Ticket watcher/);
    assert.ok(!/Didn't catch a team/.test(String(r.stdout)));
    assert.strictEqual(fs.readFileSync(W, 'utf8'), orig, 'wants.json untouched');
  } finally { fs.writeFileSync(W, orig); }
});

// The morning brief's PERSONAL section filled up with ~13 "picks review – <date> – overdue" lines going back weeks.
test('brief: old picks reviews and recaps collapse into one count line; real to-dos stay', () => {
  const { personalItems } = require('../brief');
  const t0 = new Date('2026-12-11T07:00:00Z'), t1 = new Date('2026-12-12T07:00:00Z');
  const ev = (summary, iso) => ({ summary, start: { dateTime: iso }, reminders: { useDefault: true } });
  const items = personalItems([
    ev('Personal: picks review – Nov 25', '2026-11-25T16:00:00Z'),
    ev('Personal: picks review – Dec 1', '2026-12-01T16:00:00Z'),
    ev('Personal: betting recap – week of Nov 30', '2026-12-06T02:00:00Z'),
    ev('Personal: picks review – Dec 10', '2026-12-10T16:00:00Z'),      // yesterday: still listed
    ev('Personal: renew registration', '2026-11-20T16:00:00Z'),          // a real task: still overdue
    ev('Personal: Powder morning – Steamboat', '2026-12-03T13:00:00Z'),
    ev('Personal: Powder morning – Steamboat', '2026-12-05T13:00:00Z'),
  ], t0, t1);
  assert.strictEqual(items.length, 5);
  assert.ok(items.some(x => /^picks review – Dec 10 – unread since/.test(x)));
  assert.ok(items.some(x => /^renew registration – overdue since/.test(x)));
  assert.ok(items.includes('2 older picks reviews unread (open My Life to read or clear them)'));
  assert.ok(items.includes('1 older weekly recap unread (open My Life to read or clear them)'));
  assert.ok(items.includes('2 older powder mornings unread (open My Life to read or clear them)'));
});

// Ticket watcher (watch.js): URL parsing, listing extraction, seat filters and the drop/follow alert rules.
test('watch: TickPick and SeatGeek event URLs parse to home games only', () => {
  const W = require('../watch');
  const nuggets = { homeSlug: 'denver-nuggets' };
  const tp = W.parseTickPick('https://www.tickpick.com/buy-denver-nuggets-vs-phoenix-suns-tickets-ball-arena-11-20-26-7pm/6512345/?q=4', nuggets);
  assert.deepStrictEqual({ ...tp, tickpick: undefined }, { opponent: 'Phoenix Suns', date: '2026-11-20', time: '19:00', tickpick: undefined });
  assert.ok(!tp.tickpick.includes('?'), 'query string dropped');
  assert.strictEqual(W.parseTickPick('/buy-phoenix-suns-vs-denver-nuggets-tickets-footprint-center-11-22-26-1230pm/6512399/', nuggets), null, 'away game skipped');
  const sg = W.parseSeatGeek('/phoenix-suns-at-denver-nuggets-tickets/12-5-2026-denver-colorado-ball-arena/nba/17123456', nuggets);
  assert.strictEqual(sg.opponent, 'Phoenix Suns'); assert.strictEqual(sg.date, '2026-12-05');
  assert.strictEqual(W.parseSeatGeek('/denver-nuggets-at-phoenix-suns-tickets/12-7-2026-phoenix-az/nba/1', nuggets), null);
});

test('watch: listings are pulled out of nested JSON; 4-seat and lower-bowl filters', () => {
  const W = require('../watch');
  const ls = W.extractListings({ data: { listings: [{ pf: 120, sn: '112', r: 'K', q: 6, sp: [2, 4, 6] }, { price: '80.50', section: 'Upper 334', quantity: 2 }, { name: 'not a listing', price: 10 }] } });
  assert.strictEqual(ls.length, 2);
  assert.strictEqual(ls[1].price, 80.5);
  assert.ok(W.seatsFour(ls[0]), 'splits include 4');
  assert.ok(!W.seatsFour(ls[1]), 'only 2 seats');
  assert.ok(!W.seatsFour({ splits: [2, 6], qty: 8 }), "can't buy exactly 4");
  const team = {};
  assert.ok(W.isLower('Section 112', team)); assert.ok(!W.isLower('334', team));
  assert.ok(!W.isLower('Club 120', team), 'premium sections never count as lower bowl');
  assert.ok(W.isLower('Lower Level Sideline', team)); assert.ok(W.isLower('208', { lowerBowl: { min: 100, max: 249 } }));
});

test('watch: first price sets the baseline, a 20% drop or target alerts once, then only real moves', () => {
  const { judge } = require('../watch');
  const t = {};
  assert.strictEqual(judge(t, 200, null, 'd1'), null, 'first sighting is the baseline');
  assert.strictEqual(judge(t, 190, null, 'd2'), null, '5% is not a drop');
  const a = judge(t, 150, null, 'd3');
  assert.strictEqual(a.kind, 'drop'); assert.match(a.why, /21% below the \$190 low/);
  assert.strictEqual(judge(t, 152, null, 'd4'), null, 'wobble under 3% stays quiet');
  const u = judge(t, 130, null, 'd5');
  assert.strictEqual(u.kind, 'update'); assert.match(u.why, /⭐ new low – down \$20 from \$150/);
  assert.match(judge(t, 160, null, 'd6').why, /↑ up \$30 from \$130 – those seats are gone/);
  const t2 = {}; judge(t2, 300, 250, 'd1');
  assert.match(judge(t2, 249, 250, 'd2').why, /at or under your \$250 target/);
});

test('watch: after an alert, two listings trading places don\'t flip-flop – down 3%+ or up 10%+ only', () => {
  const { judge } = require('../watch');
  const t = { first: 257, low: 192, lowDate: 'd0', alerted: 192, sent: 192 };   // prices like a real flip-flop (two listings trading places)
  const posts = [220, 208, 221, 208, 198, 209, 207].map(p => [p, judge(t, p, null, 'd1')]).filter(([, j]) => j);
  assert.deepStrictEqual(posts.map(([p, j]) => [p, j.dir]), [[220, 'up'], [208, 'down'], [198, 'down']], 'old rule: 6 posts; now 3');
  assert.match(posts[0][1].why, /^↑ up \$28 from \$192 – those seats are gone$/);
  assert.match(posts[1][1].why, /^↓ down \$12 from \$220$/, 'not a new low: no star');
  assert.strictEqual(judge(t, 185, null, 'd2').why, '⭐ new low – down $13 from $198');
  const g = { first: 230, low: 195, lowDate: 'd0', alerted: 195, sent: 195 };
  assert.strictEqual(judge(g, 198, 200, 'd1'), null, 'under 3%: quiet');
  assert.strictEqual(judge(g, 203, 200, 'd1').why, '↑ up $8 from $195 – those seats are gone, back over your $200 target', 'back over the target: 3% is enough');
  assert.strictEqual(judge(g, 196, 200, 'd1').why, '↓ down $7 from $203 – at or under your $200 target');
});

test('watch: a target already met on the first check alerts at once; no target, first check stays a silent baseline', () => {
  const { judge } = require('../watch');
  const t = {}, j = judge(t, 70, 80, 'd1');
  assert.deepStrictEqual([j.kind, j.why], ['drop', 'at or under your $80 target']);
  assert.strictEqual(judge(t, 90, 80, 'd2').kind, 'update', 'then it follows the price like any alert');
  assert.strictEqual(judge({}, 90, 80, 'd1'), null);
  assert.strictEqual(judge({}, 70, null, 'd1'), null);
});

test('watch: a $ floor (default $5/ticket) quiets tiny moves on cheap seats, but reaching the target always alerts', () => {
  const { judge, minMoveFor, CFG } = require('../watch');
  const t = {};
  assert.strictEqual(judge(t, 14, null, 'd1'), null, 'baseline');
  assert.strictEqual(judge(t, 11, null, 'd2'), null, '21% but only $3: quiet');
  assert.strictEqual(judge(t, 9, null, 'd3'), null, 'measured from the $11 low: $2, quiet');
  assert.strictEqual(judge(t, 4, null, 'd4').why, '56% below the $9 low ($5 less)');
  const c = {}; judge(c, 14, null, 'd1');
  assert.strictEqual(judge(c, 9, null, 'd2').why, '36% below the $14 low ($5 less)', 'a $5 move clears the floor');
  assert.strictEqual(judge({ first: 14, low: 14, alerted: null }, 11, null, 'd1', 0).kind, 'drop', 'min 0: the % alone decides');
  // following an alert: 3% of $40 is $1.20, so the $5 floor is what matters
  const f = { first: 60, low: 40, lowDate: 'd0', alerted: 40, sent: 40 };
  assert.strictEqual(judge(f, 37, null, 'd1'), null, '$3 down: quiet');
  assert.strictEqual(judge(f, 44, null, 'd1'), null, '+$4 (10%) up: quiet');
  assert.strictEqual(judge(f, 35, null, 'd1').why, '⭐ new low – down $5 from $40');
  assert.strictEqual(judge(f, 39, null, 'd1'), null, '+$4 from the $35 post: quiet');
  assert.strictEqual(judge(f, 40, null, 'd1').why, '↑ up $5 from $35 – those seats are gone', '+$5 and 14%: told');
  // expensive seats: the % is bigger than $5, so nothing changes for them
  const e = { first: 300, low: 200, lowDate: 'd0', alerted: 200, sent: 200 };
  assert.strictEqual(judge(e, 195, null, 'd1'), null, '$5 but 2.5%: quiet');
  assert.strictEqual(judge(e, 194, null, 'd1').why, '⭐ new low – down $6 from $200');
  // targets are never hidden by the floor (or the 3%)
  assert.strictEqual(judge({}, 49, 50, 'd1', 20).why, 'at or under your $50 target', 'first check');
  const n = {}; judge(n, 52, 50, 'd1', 20);
  assert.strictEqual(judge(n, 50, 50, 'd2', 20).why, 'at or under your $50 target', '$2 move, floor $20: still told');
  const a = { first: 90, low: 81, lowDate: 'd0', alerted: 81, sent: 81 };
  assert.strictEqual(judge(a, 80, 80, 'd1', 10).why, '⭐ new low – down $1 from $81 – at or under your $80 target', 'already alerted at $81: crossing the $80 target still posts');
  assert.strictEqual(judge(a, 79, 80, 'd1', 10), null, 'already under the target: back to the floor');
  assert.strictEqual(judge(a, 83, 80, 'd1', 10).why, '↑ up $3 from $80 – those seats are gone, back over your $80 target', 'going back over the target is told too');
  // which floor applies: the game's own "min", then wants.json minMove, then $5
  const was = CFG.minMove;
  try {
    delete CFG.minMove; assert.strictEqual(minMoveFor({}), 5); assert.strictEqual(minMoveFor({ min: 0 }), 0); assert.strictEqual(minMoveFor({ min: 12 }), 12);
    CFG.minMove = 8; assert.strictEqual(minMoveFor({}), 8); assert.strictEqual(minMoveFor(), 8); assert.strictEqual(minMoveFor({ min: 2 }), 2);
  } finally { if (was === undefined) delete CFG.minMove; else CFG.minMove = was; }
});

test('watch lines: "| min $X" round-trips; old lines without it still parse; commands strip it before reading prices', () => {
  const WL = require('../watchline'), C = require('../commands');
  const d = 'Games to watch\nWATCH: 2099-11-20 Nuggets vs Phoenix Suns | all $80 | lower $150 | min $10\nWATCH: 2099-11-22 Broncos @ Las Vegas Raiders\n  watch: 2099-11-23 Avs vs Wild | min $0\nTICKET-WATCH';
  const g = WL.parse(d);
  assert.deepStrictEqual(g, [{ team: 'Nuggets', opponent: 'Phoenix Suns', date: '2099-11-20', target: { all: 80, lower: 150 }, min: 10 },
    { team: 'Broncos', opponent: 'Las Vegas Raiders', date: '2099-11-22', target: undefined }, { team: 'Avs', opponent: 'Wild', date: '2099-11-23', target: undefined, min: 0 }]);
  assert.deepStrictEqual(g.map(WL.line), ['WATCH: 2099-11-20 Nuggets vs Phoenix Suns | all $80 | lower $150 | min $10', 'WATCH: 2099-11-22 Broncos vs Las Vegas Raiders', 'WATCH: 2099-11-23 Avs vs Wild | min $0']);
  assert.deepStrictEqual(WL.parse(g.map(WL.line).join('\n')), g, 'what commands.js writes, watch.js reads back the same');
  assert.strictEqual(WL.parseMin('watch Broncos Dec 20 min 10'), 10); assert.strictEqual(WL.parseMin('min $15'), 15); assert.strictEqual(WL.parseMin('minimum move 8'), 8);
  assert.strictEqual(WL.parseMin('watch Avs vs Minnesota Wild'), null, '"Minnesota" is not a min');
  assert.deepStrictEqual(C.parseTargets('watch Avs vs Wild Dec 20 min $15 under 90'), { all: 90 }, 'the 15 is not a price');
  assert.strictEqual(C.parseOpponent('watch Avs vs Wild min 15'), 'Wild');
  assert.deepStrictEqual(C.targetAmounts('target Broncos 150 min 10'), { all: 150, lower: null });
});

// Gametime (the watcher's main price source): synthetic API replies, never real account or calendar data.
test('watch: Gametime listings → cheapest 4-together anywhere and lower bowl; parking, suites and standing room dropped', () => {
  const W = require('../watch');
  const L = (cents, section, extra = {}) => ({ price: { total: cents }, section, row: 'A', lots: [2, 4], ...extra });
  const reply = { listings: [
    L(4500, 'Parking Lot C'), L(5000, '301', { section_group: 'Loge Box' }), L(5200, '336', { row: 'SRO' }), L(5400, '338', { disclosures: ['Standing room only'] }),
    L(6000, '330', { lots: [2] }),              // can't buy 4 together
    L(7150, '334', { row: '12' }), L(15000, '112'), L(9900, 'Club 120'), L(16000, '104', { price: { prefee: 16000 } }), L(0, '101'),
  ] };
  const r = W.gametimeBest(reply, {});
  assert.deepStrictEqual(r.all, { price: 71.5, section: '334', row: '12' }, 'cents become dollars; junk seats skipped');
  assert.deepStrictEqual(r.lower, { price: 150, section: '112', row: 'A' }, 'club 120 is not lower bowl');
  assert.strictEqual(r.count, 4);
  const noLots = W.gametimeBest({ listings: [{ price: { total: 8000 }, section: '220', seats: [1, 2] }] }, {});
  assert.strictEqual(noLots.all.price, 80, 'no lot info: the quantity=4 query already filtered, so keep the listing');
  assert.deepStrictEqual(W.gametimeBest({ listings: [] }, {}), { count: 0, all: null, lower: null });
  assert.deepStrictEqual(W.gametimeBest({}, {}), { count: 0, all: null, lower: null }, 'a reshaped reply never throws');
});

test('watch: Gametime schedule pages → home games only, venue from the venues list, odd events skipped', () => {
  const W = require('../watch');
  const team = { name: 'Nuggets', full: 'Denver Nuggets', venue: 'Ball Arena' };
  const page = { venues: [{ id: 'v1', name: 'Ball Arena' }, { id: 'v2', name: 'Footprint Center' }], events: [
    { event: { id: 'e1', name: 'NBA: Phoenix Suns at Denver Nuggets', datetime_local: '2026-11-20T19:00:00', venue_id: 'v1', seo_url: 'https://gametime.co/e1' } },
    { event: { id: 'e2', name: 'Denver Nuggets at Phoenix Suns', datetime_local: '2026-11-22T12:30:00', venue_id: 'v2' } },
    { id: 'e3', name: 'Los Angeles Lakers at Denver Nuggets', datetime_local: '2026-12-01T20:00:00', venue_id: 'v1' },
    { event: { id: 'e4', name: 'Utah Jazz at Denver Nuggets' }, venue: { name: 'Ball Arena' } },    // no date yet: skipped, not a crash
  ] };
  const g = W.parseGtHomeEvents(page, team);
  assert.deepStrictEqual(g.map(x => [x.opponent, x.date, x.time, x.venue]), [['Phoenix Suns', '2026-11-20', '19:00', 'Ball Arena'], ['Los Angeles Lakers', '2026-12-01', '20:00', 'Ball Arena']]);
  assert.strictEqual(g[0].gametimeId, 'e1'); assert.strictEqual(g[0].team, 'Nuggets');
  assert.deepStrictEqual(W.parseGtHomeEvents({}, team), [], 'empty or reshaped page');
});

test('http: Gametime calls retry 429/5xx and network errors with backoff, but not 404', async () => {
  const { fetchJson } = require('../http');
  const reply = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: k => headers[k.toLowerCase()] ?? null } });
  const run = async (seq, extra = {}) => {
    const calls = [], waits = [];
    const fetchImpl = async url => { calls.push(url); const x = seq[Math.min(calls.length - 1, seq.length - 1)]; if (x instanceof Error) throw x; return x; };
    let result, error;
    try { result = await fetchJson('https://api.example.test/x', {}, { fetchImpl, wait: async ms => { waits.push(ms); }, label: 'gametime', ...extra }); } catch (e) { error = e; }
    return { calls: calls.length, waits, result, error };
  };
  let r = await run([reply(503), reply(502), reply(200, { ok: 1 })]);
  assert.deepStrictEqual([r.calls, r.waits, r.result], [3, [1000, 2000], { ok: 1 }], 'two 5xx then success');
  r = await run([reply(404)]);
  assert.strictEqual(r.calls, 1, '404 is not retried'); assert.match(r.error.message, /gametime 404/);
  r = await run([reply(429, null, { 'retry-after': '3' }), reply(200, [])]);
  assert.deepStrictEqual(r.waits, [3000], 'Retry-After is honored');
  r = await run([new TypeError('fetch failed')]);
  assert.strictEqual(r.calls, 3); assert.match(r.error.message, /fetch failed/, 'gives up after 3 tries with the real reason');
  r = await run([Object.assign(new Error('aborted'), { name: 'TimeoutError' })], { tries: 2, timeoutMs: 5000 });
  assert.strictEqual(r.calls, 2); assert.match(r.error.message, /gametime timed out after 5s/);
  r = await run([{ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }]);
  assert.strictEqual(r.calls, 1); assert.match(r.error.message, /non-JSON reply/, 'an HTML error page fails clearly, no retries');
});

// "Is this a good price?" – each price on the board, the alerts and "watch list" says where it sits in the game's own history.
test('lows: "⭐ lowest yet" at a new low, else the low and the day it was seen; quiet with no history or a flat price', () => {
  const { lowNote } = require('../lows');
  const at = s => Math.floor(Date.parse(s) / 1000), now = at('2026-12-11T20:00:00Z');   // Dec 11, 1 PM Denver
  const h = [[at('2026-12-08T19:00:00Z'), 120, 210, 95], [at('2026-12-09T19:00:00Z'), 98, 200, null], [at('2026-12-10T03:00:00Z'), 98, 190, 90],   // Dec 9 evening, Denver
    [at('2026-12-10T19:00:00Z'), 110, 185, 92], [at('2026-12-11T19:00:00Z'), 104, 180, 92]];
  assert.strictEqual(lowNote(h, 1, 104.4, { now }), 'low $98 Dec 9', 'last day the low was seen, in Denver time');
  assert.strictEqual(lowNote(h, 2, 180, { now }), '⭐ lowest yet');
  assert.strictEqual(lowNote(h, 2, 175, { now }), '⭐ lowest yet', 'under every point so far');
  assert.strictEqual(lowNote(h, 3, 92, { now }), 'low $90 Dec 9', 'null points skipped');
  assert.strictEqual(lowNote([...h, [at('2026-12-11T16:00:00Z'), 90, null, null]], 1, 104, { now }), 'low $90 earlier today');
  assert.strictEqual(lowNote([[now, 100, null]], 1, 100, { now }), '', 'one reading is no history');
  assert.strictEqual(lowNote([[now - 3600, 100], [now, 100]], 1, 100, { now }), '', 'never moved');
  for (const bad of [undefined, null, [], [null, 'x', [1]]]) assert.strictEqual(lowNote(bad, 1, 100, { now }), '', 'odd history never throws');
  assert.strictEqual(lowNote(h, 1, null, { now }), '', 'no price today');
});

// "Buy now or wait?" – which way a price is heading over ~3 days, and one data-only hint per game.
test('lows: trendNote compares with ~3 days ago (or the oldest reading a day+ old); steady under 3%', () => {
  const { trendNote, trend } = require('../lows');
  const at = s => Math.floor(Date.parse(s) / 1000), now = at('2026-12-11T20:00:00Z');
  const h = [[at('2026-12-07T19:00:00Z'), 150, 260], [at('2026-12-08T19:00:00Z'), 120, 210], [at('2026-12-09T19:00:00Z'), 98, 200], [at('2026-12-11T19:00:00Z'), 104, 205]];
  assert.deepStrictEqual(trend(h, 1, 104, { now }), { delta: -16, pct: -13, days: 3 }, 'the last reading at least 3 days old (Dec 8), not the oldest');
  assert.strictEqual(trendNote(h, 1, 104, { now }), '↓ $16 in 3 days');
  assert.strictEqual(trendNote(h, 2, 216.6, { now }), '↑ $7 in 3 days', 'rounds today\'s price: $217 is +3%');
  assert.strictEqual(trendNote(h, 2, 212, { now }), 'steady for 3 days', '+1% is steady');
  const young = [[now - 30 * 3600, 100, null], [now - 60, 90, null]];
  assert.strictEqual(trendNote(young, 1, 90, { now }), '↓ $10 since yesterday', 'only a day of history: compares with the oldest');
  assert.strictEqual(trendNote([[now - 5 * 3600, 100], [now - 60, 80]], 1, 80, { now }), '', 'under a day of history says nothing');
  assert.strictEqual(trendNote([[now - 2 * 86400, 100, null]], 2, 100, { now }), '', 'no readings for that tier');
  for (const bad of [undefined, null, [], [null, 'x', [1]]]) assert.strictEqual(trendNote(bad, 1, 100, { now }), '', 'odd history never throws');
  assert.strictEqual(trendNote(h, 1, null, { now }), '');
});

test('lows: buyHint – target, near the low late, falling early, rising off the low, far over the low; quiet otherwise', () => {
  const { buyHint, gameHint } = require('../lows');
  const at = s => Math.floor(Date.parse(s) / 1000), now = at('2026-12-11T20:00:00Z');   // Dec 11 in Denver
  const falling = [[at('2026-12-07T19:00:00Z'), 160, 300], [at('2026-12-08T19:00:00Z'), 140, 280], [at('2026-12-10T19:00:00Z'), 125, 260], [at('2026-12-11T19:00:00Z'), 120, 250]];
  const hint = (pts, price, date, target) => buyHint(pts, 1, price, { now, date, target });
  assert.strictEqual(hint(falling, 120, '2026-12-25', 130), 'at your target – buy');
  assert.strictEqual(hint(falling, 120, '2026-12-25'), 'falling, 14 days left – waiting may pay');
  assert.strictEqual(hint(falling, 120, '2026-12-13'), 'near its low, 2 days left – good time to buy', 'late in the game\'s run, the low wins');
  assert.strictEqual(hint(falling, 120, '2026-12-12'), 'near its low, 1 day left – good time to buy');
  assert.strictEqual(hint(falling, 120, '2026-12-11'), 'near its low, game day – good time to buy');
  assert.strictEqual(hint(falling, 120, '2026-12-10'), '', 'game over: nothing');
  const rising = [[at('2026-12-07T19:00:00Z'), 100], [at('2026-12-08T19:00:00Z'), 100], [at('2026-12-10T19:00:00Z'), 104], [at('2026-12-11T19:00:00Z'), 108]];
  assert.strictEqual(hint(rising, 108, '2026-12-25'), 'rising off its low – don\'t wait long');
  const spiked = [[at('2026-12-01T19:00:00Z'), 100], [at('2026-12-02T19:00:00Z'), 130], [at('2026-12-08T19:00:00Z'), 130], [at('2026-12-11T19:00:00Z'), 130]];
  assert.strictEqual(hint(spiked, 130, '2026-12-25'), '30% over its $100 low – no rush');
  assert.strictEqual(hint(spiked, 130, '2026-12-13'), '', 'over the low but close to the game: no rush claim');
  const flat = [[at('2026-12-07T19:00:00Z'), 100], [at('2026-12-11T19:00:00Z'), 101]];
  assert.strictEqual(hint(flat, 101, '2026-12-25'), '', 'nothing stands out');
  assert.strictEqual(hint([[now - 3600, 200], [now - 60, 150]], 150, '2026-12-12'), '', 'under half a day of readings');
  assert.strictEqual(hint(undefined, 150, '2026-12-12'), '');
  assert.strictEqual(hint(falling, 120), 'falling – waiting may pay', 'no date: no days-left wording');
  // whole game: anywhere by default; the lower bowl when only it has a target (or there's no anywhere price)
  const last = { all: { price: 120 }, lower: { price: 250 } };
  assert.strictEqual(gameHint(falling, last, { now, date: '2026-12-25' }), 'falling, 14 days left – waiting may pay');
  assert.strictEqual(gameHint(falling, last, { now, date: '2026-12-25', target: { lower: 260 } }), 'lower bowl: at your target – buy');
  assert.strictEqual(gameHint(falling, { lower: { price: 250 } }, { now, date: '2026-12-13' }), 'lower bowl: near its low, 2 days left – good time to buy');
  assert.strictEqual(gameHint(falling, {}, { now, date: '2026-12-13' }), '');
});

test('chunks: long Discord posts split at line breaks under the 2,000-character cap, nothing lost', () => {
  const { chunks } = require('../chunks');
  assert.deepStrictEqual(chunks('short\npost'), ['short\npost']);
  assert.deepStrictEqual(chunks(''), ['']);
  const lines = Array.from({ length: 40 }, (_, i) => `Sat, Dec ${i % 28 + 1} Avs vs Team ${i} – $${100 + i} anywhere (sec 1${i}) · $${200 + i} lower bowl · 💡 falling, 9 days left – waiting may pay`);
  const parts = chunks(lines.join('\n'));
  assert.ok(parts.length > 1, 'split');
  assert.ok(parts.every(p => p.length <= 1990), 'each part fits');
  assert.strictEqual(parts.join('\n'), lines.join('\n'), 'every line kept, in order, none cut in half');
  const big = chunks('x'.repeat(4500), 2000);
  assert.deepStrictEqual(big.map(p => p.length), [2000, 2000, 500], 'one huge line is hard-cut');
  assert.deepStrictEqual(chunks('a\nbb\ncc', 4), ['a\nbb', 'cc']);
});

test('ticket commands: "watch list" shows each price with its low, from synthetic state', () => {
  const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpw-list-'));
  try {
    const day = n => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const mine = `${day(20)} Lakers vs Boston Celtics`, auto = `${day(3)} Nuggets vs Phoenix Suns`, t = Math.floor(Date.now() / 1000);
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'wants.json'), JSON.stringify({ games: [{ team: 'Lakers', opponent: 'Boston Celtics', date: day(20), target: { all: 150 } }] }));
    fs.writeFileSync(path.join(dir, 'state/games.json'), JSON.stringify({ games: [{ team: 'Nuggets', opponent: 'Phoenix Suns', date: day(3) }] }));
    fs.writeFileSync(path.join(dir, 'state/seen.json'), JSON.stringify({
      [mine]: { last: { all: { price: 180 }, lower: { price: 260 } } }, [auto]: { last: { all: { price: 72 } } } }));
    fs.writeFileSync(path.join(dir, 'state/history.json'), JSON.stringify({
      [mine]: [[t - 2 * 86400, 200, 300], [t - 86400, 165, 280], [t - 60, 180, 260]], [auto]: [[t - 86400, 90, null], [t - 60, 72, null]] }));
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'commands.js'), '--text', 'watch list'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: '' } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /Lakers vs Boston Celtics – \$180 anywhere \(low \$165 \w{3} \d+\) \/ \$260 lower \(⭐ lowest yet\) \(target \$150\)/);
    assert.match(r.stdout, /Nuggets vs Phoenix Suns – \$72 anywhere \(⭐ lowest yet\) – 💡 near its low, 3 days left – good time to buy/, 'buy-or-wait hint');
    assert.match(r.stdout, /\(target \$150\) – 💡 falling, 20 days left – waiting may pay/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ticket commands: a long "watch list" reaches Discord in several messages, none over the cap, nothing cut off', async () => {
  const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpw-long-')), got = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { got.push(JSON.parse(b).content); res.end('{}'); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const day = n => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const teams = ['Lakers', 'Celtics', 'Knicks', 'Bulls', 'Heat', 'Suns', 'Kings', 'Jazz', 'Magic', 'Hawks'];
    const games = Array.from({ length: 30 }, (_, i) => ({ team: teams[i % 10], opponent: 'Synthetic Opponent Number ' + i, date: day(i + 1), target: { all: 90, lower: 150 } }));
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'wants.json'), JSON.stringify({ games }));
    fs.writeFileSync(path.join(dir, 'state/games.json'), JSON.stringify({ games: [] }));
    fs.writeFileSync(path.join(dir, 'state/seen.json'), JSON.stringify(Object.fromEntries(games.map(g => [`${g.date} ${g.team} vs ${g.opponent}`, { last: { all: { price: 120 }, lower: { price: 210 } } }]))));
    const code = await new Promise(r => spawn(process.execPath, [path.join(__dirname, '..', 'commands.js'), '--text', 'watch list'], { cwd: dir, stdio: 'ignore',
      env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}/hook` } }).on('exit', r));
    assert.strictEqual(code, 0);
    assert.ok(got.length > 1, `split into ${got.length} message(s)`);
    assert.ok(got.every(c => c.length <= 1990));
    for (const g of games) assert.ok(got.some(c => c.includes(`vs ${g.opponent} –`)), 'every game listed: ' + g.opponent);
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('watchdog: Task guardian DM only after two missed runs, once per outage', () => {
  const { guardianAlert, GUARDIAN_STALE_H } = require('../watchdog');
  const last = Date.parse('2026-12-11T16:23:54Z');                       // Fri 9:23 AM Denver stamp
  assert.equal(guardianAlert(last, last + 13 * 36e5, undefined), null);   // normal 13-hour gap: quiet
  assert.equal(guardianAlert(last, last + 20 * 36e5, undefined), null);   // one missed run: Command Center's daily status covers it
  const a = guardianAlert(last, last + (GUARDIAN_STALE_H + 0.5) * 36e5, undefined);
  assert.ok(a && /hasn't run since Fri 9:23 AM/.test(a.text), a && a.text);
  assert.equal(guardianAlert(last, last + 30 * 36e5, a.key), null);       // same stale stamp: no repeat every tick
  assert.equal(guardianAlert(NaN, Date.now(), undefined), null);
});

test('watchdog: desktop heartbeat DMs once when it stops, once when back, once per new failure', () => {
  const { desktopAlerts } = require('../watchdog');
  const t = Date.parse('2026-12-12T16:00:00Z');
  const hb = (ago, failed = 'none') => `${new Date(t - ago * 36e5).toISOString()} | failed: ${failed}`;
  assert.deepEqual(desktopAlerts('', t, {}, true).msgs, []);                       // not set up yet
  assert.deepEqual(desktopAlerts(hb(0.5), t, {}, true).msgs, []);                   // healthy
  let r = desktopAlerts(hb(4), t, {}, false); assert.deepEqual(r.msgs, []);         // stale at night: wait for daytime
  r = desktopAlerts(hb(4), t, {}, true); assert.match(r.msgs[0], /Desktop jobs stopped/);
  assert.deepEqual(desktopAlerts(hb(5), t, r.st, true).msgs, []);                   // no repeat every tick
  r = desktopAlerts(hb(0.2), t, r.st, true); assert.match(r.msgs[0], /running again/); assert.ok(!r.st.desktopDown);
  r = desktopAlerts(hb(0.2, 'Email autopilot'), t, r.st, true); assert.match(r.msgs[0], /Email autopilot/);
  assert.deepEqual(desktopAlerts(hb(0.2, 'Email autopilot'), t, r.st, true).msgs, []);
  assert.ok(!desktopAlerts(hb(0.2), t, r.st, true).st.desktopFailed);              // fixed: cleared silently
});

// ---- long DMs and the picks lineup: split into parts (chunks.js), never cut off; synthetic text, Discord stubbed ----
function stubFetch(fail = () => null) {
  const calls = [], real = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const body = opt.body ? JSON.parse(opt.body) : null, n = calls.length, bad = fail(url, n);
    calls.push({ url: String(url), method: opt.method, body });
    const text = bad ? JSON.stringify({ message: 'synthetic failure' }) : JSON.stringify({ id: String(9000 + n) });
    return { ok: !bad, status: bad || 200, json: async () => JSON.parse(text), text: async () => text };
  };
  return { calls, restore: () => { global.fetch = real; } };
}
const longText = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} line ${i} – synthetic reminder text that pads the message out to a realistic length`).join('\n');

test('chunks: sendChunks sends every part in order and returns each reply', async () => {
  const { sendChunks } = require('../chunks'), seen = [];
  const out = await sendChunks('a\nbb\ncc', async (c, i) => { seen.push([i, c]); return i; }, 4);
  assert.deepStrictEqual(seen, [[0, 'a\nbb'], [1, 'cc']]);
  assert.deepStrictEqual(out, [0, 1]);
});

test('forward: a long DM reply and a long calendar alert go out in parts; "done" works on any part', async () => {
  const F = require('../forward'), s = stubFetch();
  try {
    const text = longText(60, 'reply');
    await F.reply('dm1', 'msg7', text);
    assert.ok(s.calls.length > 1, 'split');
    assert.ok(s.calls.every(c => c.body.content.length <= 1990));
    assert.strictEqual(s.calls.map(c => c.body.content).join('\n'), text, 'nothing lost');
    assert.strictEqual(s.calls[0].body.message_reference.message_id, 'msg7', 'first part replies to his message');
    assert.ok(s.calls.slice(1).every(c => !c.body.message_reference), 'later parts are plain messages');
    s.calls.length = 0;
    const e = { id: 'evt1', summary: 'Personal: morning brief', description: longText(50, 'brief'), start: {} };
    const st = { sent: {} };
    await F.forwardAlert('dm1', e, st);
    assert.ok(s.calls.length >= 2 && s.calls.length <= 4);
    assert.match(s.calls[0].body.content, /^\*\*morning brief\*\*\nbrief line 0/);
    assert.match(s.calls[s.calls.length - 1].body.content, /brief line 49 – synthetic/, 'the end arrives');
    assert.ok(!s.calls.some(c => /more in My Life/.test(c.body.content)));
    assert.strictEqual(Object.keys(st.sent).length, s.calls.length);
    assert.ok(Object.values(st.sent).every(v => v === 'evt1'), 'every part maps to the event');
    // a huge one stops at 4 parts and points to My Life
    const huge = F.alertParts({ summary: 'Personal: huge', description: longText(400, 'x'), start: {} });
    assert.strictEqual(huge.length, 4);
    assert.match(huge[3], /… \(more in My Life\)$/);
    assert.ok(huge.every(p => p.length <= 2000));
  } finally { s.restore(); }
});

test('picks: a long lineup posts in parts; if the bot fails part-way the webhook carries on, nothing posted twice', async () => {
  const P = require('../picks'), env = { ...process.env };
  Object.assign(process.env, { DISCORD_BOT_TOKEN: 'synthetic', DISCORD_WEBHOOK_PICKS: 'https://hooks.example.test/picks', DISCORD_OWNER_ID: '42' });
  const text = longText(50, 'pick');
  let s = stubFetch();
  try {
    let r = await P.post(text);
    assert.strictEqual(r.via, 'bot');
    assert.ok(s.calls.length > 1 && s.calls.every(c => c.url.includes('/channels/') && c.body.content.length <= 1990));
    assert.strictEqual(s.calls.map(c => c.body.content).join('\n'), text);
    s.restore();
    s = stubFetch((url, n) => (url.includes('discord.com') && n >= 1 ? 403 : null));   // bot posts part 1, then is refused
    r = await P.post(text);
    assert.strictEqual(r.via, 'bot + webhook');
    assert.match(r.errs[0], /^bot: .*403/);
    const sent = s.calls.filter((c, i) => i === 0 || c.url.includes('hooks.example.test')).map(c => c.body.content);
    assert.strictEqual(sent.join('\n'), text, 'each part exactly once, in order');
    s.restore();
    s = stubFetch(() => 403);
    r = await P.post('short lineup');
    assert.strictEqual(r.via, null);
    assert.strictEqual(r.errs.length, 2);
    s.restore();
    s = stubFetch();
    await P.dmBradley(longText(40, 'dm'));
    const dms = s.calls.filter(c => /\/messages$/.test(c.url));
    assert.ok(dms.length > 1 && dms.every(c => c.body.content.length <= 1990), 'the heads-up DM is split too');
  } finally { s.restore(); process.env = env; }
});

// ---- the board when a ticket source doesn't answer (readings.js) ----
test('readings: a failed read keeps the last good prices with their age; "none listed" is not "couldn\'t read"', () => {
  const R = require('../readings');
  const at = '2026-12-12T13:40:00Z', later = '2026-12-12T14:45:00Z', now = Date.parse('2026-12-12T15:00:00Z');
  const st = {};
  R.record(st, { at, all: { price: 95, section: '112' }, lower: { price: 140, section: '104' } });
  assert.deepStrictEqual(R.reading(st, { now }), { all: { price: 95, section: '112' }, lower: { price: 140, section: '104' }, at, status: 'ok' });
  R.record(st, { at: later, answered: false, error: 'gametime: HTTP 503' });
  const r = R.reading(st, { now });
  assert.strictEqual(r.status, 'stale');
  assert.strictEqual(r.all.price, 95, 'last good price kept');
  assert.strictEqual(r.at, at);
  assert.strictEqual(R.note(r, { now }), " _(as of 6:40 AM – source didn't answer)_");
  assert.strictEqual(R.note(r, { now: Date.parse('2026-12-13T15:00:00Z') }), " _(as of Dec 12 6:40 AM – source didn't answer)_");
  assert.strictEqual(R.reading(st, { now: Date.parse(at) + 49 * 3600e3 }).status, 'unread', 'too old to show');
  R.record(st, { at: later, all: null, lower: null });                   // source answered: nothing for 4 together
  assert.strictEqual(R.reading(st, { now }).status, 'none');
  assert.strictEqual(R.note(R.reading(st, { now })), '');
  const fresh = R.record({}, { at, answered: false, error: 'gametime: timeout' });
  assert.strictEqual(R.reading(fresh, { now }).status, 'unread');
  assert.match(R.note(R.reading(fresh, { now })), /couldn't read prices/);
  assert.match(R.note(R.reading(R.record({}, { at, answered: false, error: 'no listing yet' }), { now })), /no ticket listing found yet/);
  assert.strictEqual(R.reading({ last: { at, all: { price: 80 } } }, { now }).status, 'ok', 'older state without "good" still reads');
  assert.strictEqual(R.reading(undefined).status, 'unread');
  const old = { last: { at, all: { price: 80 }, lower: null } };          // state saved before this change: no "good" yet
  R.record(old, { at: later, answered: false, error: 'gametime: HTTP 503' });
  assert.deepStrictEqual([R.reading(old, { now }).status, R.reading(old, { now }).all.price], ['stale', 80], 'the old last reading counts as the last good one');
});

test('readings: board footer counts unread games; the morning board waits until noon while nothing could be read', () => {
  const R = require('../readings');
  const ok = { status: 'ok' }, none = { status: 'none' }, stale = { status: 'stale' }, unread = { status: 'unread' };
  assert.strictEqual(R.footer([ok, none]), '');
  assert.strictEqual(R.footer([ok, stale, unread]), "⚠️ 2 of 3 games couldn't be read this time – showing the last prices seen. The 5-minute checks keep trying.");
  assert.strictEqual(R.footer([unread]), "⚠️ 1 of 1 game couldn't be read this time. The 5-minute checks keep trying.");
  assert.strictEqual(R.holdDaily([stale, unread], 7), true, 'all down at 7 AM: wait for the next tick');
  assert.strictEqual(R.holdDaily([stale, unread], 12), false, 'by noon it goes out with the last prices');
  assert.strictEqual(R.holdDaily([stale, ok], 7), false, 'one game read is enough');
  assert.strictEqual(R.holdDaily([none], 7), false, 'an empty answer is still an answer');
  assert.strictEqual(R.holdDaily([], 7), false);
});

test('ticket commands: "watch list" shows the last good price and its age when the source was down', () => {
  const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpw-stale-'));
  try {
    const day = n => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const a = `${day(5)} Nuggets vs Phoenix Suns`, b = `${day(6)} Avalanche vs Dallas Stars`, c = `${day(7)} Broncos vs Las Vegas Raiders`;
    const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'wants.json'), JSON.stringify({ games: [] }));
    fs.writeFileSync(path.join(dir, 'state/games.json'), JSON.stringify({ games: [
      { team: 'Nuggets', opponent: 'Phoenix Suns', date: day(5) }, { team: 'Avalanche', opponent: 'Dallas Stars', date: day(6) }, { team: 'Broncos', opponent: 'Las Vegas Raiders', date: day(7) }] }));
    fs.writeFileSync(path.join(dir, 'state/seen.json'), JSON.stringify({
      [a]: { last: { at: ago(0.1), all: null, lower: null, unread: true, error: 'gametime: HTTP 503' }, good: { at: ago(2), all: { price: 88 }, lower: { price: 150 } } },
      [b]: { last: { at: ago(0.1), all: null, lower: null } },
      [c]: { last: { at: ago(0.1), all: null, lower: null, unread: true, error: 'gametime: timeout' } } }));
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'commands.js'), '--text', 'watch list'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GCAL_SA_KEY: '', DISCORD_WEBHOOK_URL: '' } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /Nuggets vs Phoenix Suns – \$88 anywhere \/ \$150 lower _\(as of .+ – source didn't answer\)_/);
    assert.match(r.stdout, /Avalanche vs Dallas Stars – none listed for 4 together/);
    assert.match(r.stdout, /Broncos vs Las Vegas Raiders _\(couldn't read prices – will retry\)_/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- seat alerts: sold out for 4 / back / no longer listed (seats.js); synthetic checks only ----
const seatNow = Date.parse('2026-12-12T20:00:00Z');
const seatAt = n => new Date(seatNow - (10 - n) * 300e3).toISOString();   // check n, 5 minutes apart
const P = (price, section = '112', extra = {}) => ({ price, section, row: '5', site: 'gametime', url: 'https://gametime.example/e1', ...extra });

test('seats: what one check says – 4 together, none for 4, gone from the source, or nothing (a failed read)', () => {
  const { evidence } = require('../seats');
  assert.strictEqual(evidence({ answered: true, all: P(88) }), 'avail');
  assert.strictEqual(evidence({ answered: true, all: null }), 'none', 'the source answered with nothing for 4');
  assert.strictEqual(evidence({ answered: false, all: null }), null, 'timeout / 5xx / every source down: no evidence');
  assert.strictEqual(evidence({ answered: false, notFound: true }), 'gone', 'Gametime 404 for the event');
  assert.strictEqual(evidence({ answered: true, all: null, unlisted: true }), 'gone', 'off the schedule and nothing listed');
  assert.strictEqual(evidence({ answered: true, all: P(90), unlisted: true, notFound: true }), 'avail', 'seats on any source: still there');
  assert.strictEqual(evidence({ answered: false, unlisted: true }), null, 'off the schedule but the read failed: wait');
});

test('seats: "sold out for 4" only after 2 good reads in a row with none; flaky reads never alert; "back" the same way', () => {
  const { observe } = require('../seats');
  const st = {};
  const run = (n, ev, all = null) => observe(st, ev, { at: seatAt(n), all, url: 'https://gametime.example/e1' });
  assert.strictEqual(run(0, 'avail', P(88)), null, 'first reading is the baseline');
  assert.strictEqual(run(1, 'none'), null, 'one empty read is not enough');
  assert.strictEqual(run(2, 'avail', P(91)), null, 'seats again: the count starts over');
  for (let i = 3; i < 9; i++) assert.strictEqual(run(i, null), null, 'failed reads alone never alert');
  assert.strictEqual(run(9, 'none'), null);
  assert.strictEqual(run(10, null), null, 'a failed read in between neither counts nor resets');
  const a = run(11, 'none');
  assert.strictEqual(a.kind, 'soldout');
  assert.strictEqual(a.last.price, 91, 'the last 4-together price seen'); assert.strictEqual(a.last.at, seatAt(2));
  assert.strictEqual(a.url, 'https://gametime.example/e1');
  assert.strictEqual(run(12, 'none'), null, 'told once, not every check');
  assert.strictEqual(run(13, 'avail', P(140, '104')), null, 'one listing back is not enough');
  const b = run(14, 'avail', P(135, '104'));
  assert.deepStrictEqual([b.kind, b.first, b.now.all.price], ['back', false, 135]);
  assert.strictEqual(st.seats.state, 'avail');
});

test('seats: a game gone from the source alerts after 2 checks (404 or off the schedule), with its last price; then "listed again"', () => {
  const { observe, evidence } = require('../seats');
  const st = { good: { at: seatAt(0), all: P(77, '120'), lower: null } };   // state from before seat alerts: last good price kept
  const run = (n, x) => observe(st, evidence(x), { at: seatAt(n), all: x.all || null, url: 'https://gametime.example/e1' });
  assert.strictEqual(run(1, { answered: true, all: null }), null, 'baseline: nothing for 4');
  assert.strictEqual(run(2, { answered: false, notFound: true }), null);
  assert.strictEqual(run(3, { answered: false }), null, 'a timeout between is no evidence');
  const g = run(4, { answered: true, all: null, unlisted: true });
  assert.strictEqual(g.kind, 'gone'); assert.strictEqual(g.last.price, 77, 'last price from before');
  const r1 = run(5, { answered: true, all: P(99) }), r2 = run(6, { answered: true, all: P(99) });
  assert.strictEqual(r1, null); assert.strictEqual(r2.kind, 'relisted');
  const fresh = {};
  assert.strictEqual(observe(fresh, 'gone', { at: seatAt(1) }), null);
  assert.strictEqual(observe(fresh, 'gone', { at: seatAt(2) }), null, 'never seen listed: no "gone" alert, no baseline');
  assert.strictEqual(fresh.seats.state, undefined);
  const never = {};
  observe(never, 'none', { at: seatAt(1) }); observe(never, 'avail', { at: seatAt(2), all: P(60) });
  assert.strictEqual(observe(never, 'avail', { at: seatAt(3), all: P(60) }).first, true, 'never had 4 together: "now listed", not "back"');
});

test('seats: every game sold out or gone at once is a source problem, not seat news', () => {
  const { suspicious } = require('../seats');
  assert.strictEqual(suspicious(['none', 'none', 'gone']), true);
  assert.strictEqual(suspicious(['none', 'none', null, 'gone', null]), true, 'failed reads are left out');
  assert.strictEqual(suspicious(['none', 'avail', 'none']), false);
  assert.strictEqual(suspicious(['none', 'none']), false, 'two games can both sell out');
  assert.strictEqual(suspicious([null, null, null]), false);
});

test('seats: the Discord post names the game, the last price, its age and the link', () => {
  const { message } = require('../seats');
  const g = { team: 'Nuggets', opponent: 'Phoenix Suns', date: '2026-12-20', time: '19:00' };
  const t = message([
    { g, kind: 'soldout', last: { ...P(91), at: '2026-12-12T19:40:00Z' }, url: 'https://gametime.example/e1' },
    { g: { ...g, opponent: 'Utah Jazz', date: '2026-12-22' }, kind: 'gone', last: { ...P(77, '120', { row: null }), at: '2026-12-11T04:55:00Z' }, url: null },
    { g: { ...g, opponent: 'Dallas Mavericks' }, kind: 'back', now: { all: P(135, '104'), lower: P(135, '104') }, url: 'https://gametime.example/e3' },
    { g: { ...g, opponent: 'Miami Heat' }, kind: 'relisted', now: null, url: 'https://gametime.example/e4' },
  ], { now: seatNow, niceDate: d => d });
  assert.match(t, /🚫 \*Sold out for 4 together – Nuggets vs Phoenix Suns 2026-12-20 19:00\*\nNo 4 seats together on the last 2 checks; last seen \$91\/ticket \(\$364 for 4\), sec 112 row 5 on Gametime \(as of 12:40 PM\)\.\nhttps:\/\/gametime\.example\/e1/);
  assert.match(t, /❓ \*No longer listed – Nuggets vs Utah Jazz 2026-12-22 19:00\*\n.*postponed, moved or pulled.*last seen \$77\/ticket \(\$308 for 4\), sec 120 on Gametime \(as of Dec 10 9:55 PM\)\.\nhttps:\/\/gametime\.example\/e1/, 'link falls back to the last listing');
  assert.match(t, /✅ \*4 together are back – .*\*\n\$135\/ticket \(\$540 for 4\), sec 104 row 5 anywhere; lower bowl \$135 \(sec 104\)/);
  assert.match(t, /📅 \*Listed again – .*Miami Heat.*\*\nlisted, but no 4 seats together yet/);
  assert.strictEqual(message([]), '');
});

test('seats: a refreshed schedule keeps games it lost (flagged unlisted) instead of dropping them; failed teams keep theirs', () => {
  const { mergeSchedule } = require('../seats');
  const G = (team, date, id, extra = {}) => ({ team, opponent: 'X', date, gametimeId: id, ...extra });
  const old = [G('Nuggets', '2026-12-20', 'n1'), G('Nuggets', '2026-12-22', 'n2'), G('Nuggets', '2026-12-24', 'n3'), G('Avalanche', '2026-12-21', 'a1'),
    G('Broncos', '2026-12-27', 'b1'), G('Nuggets', '2026-12-01', 'old'), G('Nuggets', '2026-12-26', null), G('Nuggets', '2026-12-28', 'm', { manual: true })];
  const fresh = [G('Nuggets', '2026-12-20', 'n1'), G('Nuggets', '2026-12-30', 'n3')];   // n2 pulled; n3 moved to Dec 30
  const out = mergeSchedule(old, fresh, { today: '2026-12-12', teams: ['Nuggets', 'Avalanche'], answered: ['Nuggets'] });
  assert.deepStrictEqual(out.map(g => [g.date, g.gametimeId, !!g.unlisted]), [
    ['2026-12-20', 'n1', false], ['2026-12-21', 'a1', false], ['2026-12-22', 'n2', true], ['2026-12-30', 'n3', false]]);
});

test('readings: a "gone" check keeps the last good price; the calendar log shows it with its age instead of "n/a"', () => {
  const R = require('../readings');
  const now = Date.parse('2026-12-12T20:00:00Z'), at = h => new Date(now - h * 3600e3).toISOString(), o = { now };
  const st = {}; R.record(st, { at: at(1.33), all: { price: 88, section: '334' }, lower: { price: 150, section: '112' } });
  R.record(st, { at: at(0.1), answered: true, gone: true, error: 'no longer listed on the source' });
  const r = R.reading(st, o);
  assert.deepStrictEqual([r.status, r.gone, r.all.price], ['stale', true, 88], 'gone is stored like a failed read');
  assert.strictEqual(R.note(r, o), ' _(no longer listed on the source – last seen as of 11:40 AM)_');
  const t = { low: 80, lowDate: '2026-12-10', alerted: null };
  assert.strictEqual(R.logTier(r, 'lower', t, { today: '2026-12-12', ...o }), 'last good $150 sec 112 as of 11:40 AM (no longer listed on the source) low $80 on 2026-12-10 alerted none');
  const down = {}; R.record(down, { at: at(2), all: { price: 88, section: '334' }, lower: null }); R.record(down, { at: at(0.1), answered: false, error: 'gametime: 503' });
  assert.strictEqual(R.logTier(R.reading(down, o), 'all', {}, { today: '2026-12-12', ...o }), "last good $88 as of 11:00 AM (source didn't answer) low $88 on 2026-12-12 alerted none");
  assert.strictEqual(R.logTier(R.reading(down, o), 'lower', {}, { today: '2026-12-12', ...o }), "none listed for 4 together as of 11:00 AM (source didn't answer)", 'the last good read had none in the lower bowl');
  const ok = {}; R.record(ok, { at: at(0.1), all: { price: 95, section: '330' }, lower: null });
  assert.strictEqual(R.logTier(R.reading(ok, o), 'all', { low: 90, lowDate: '2026-12-11', alerted: 90 }, { today: '2026-12-12', ...o }), 'today $95 confirmed low $90 on 2026-12-11 alerted $90');
  assert.strictEqual(R.logTier(R.reading(ok, o), 'lower', {}, { today: '2026-12-12', ...o }), 'none listed for 4 together');
  const unread = {}; R.record(unread, { at: at(0.1), answered: false, error: 'gametime: timeout' });
  assert.strictEqual(R.logTier(R.reading(unread, o), 'all', {}, o), "couldn't read (will retry)");
  const nolist = {}; R.record(nolist, { at: at(0.1), answered: false, error: 'no listing yet' });
  assert.strictEqual(R.logTier(R.reading(nolist, o), 'all', {}, o), 'no ticket listing found yet');
  const goneNoPrice = {}; R.record(goneNoPrice, { at: at(0.1), gone: true });
  assert.strictEqual(R.logTier(R.reading(goneNoPrice, o), 'all', {}, o), 'no longer listed on the source');
  const src = fs.readFileSync(path.join(__dirname, '..', 'watch.js'), 'utf8');
  assert.match(src, /Readings\.logTier\(/, 'the calendar log uses the same rules');
  assert.doesNotMatch(src.slice(src.indexOf("ensureSilent('Price watch"), src.indexOf("ensureSilent('Price watch") + 900), /'n\/a'/, 'no more "n/a" in the log rows');
});

test('watch.js end to end (fake Gametime, no browser): sold out / gone alerts after 2 checks, flaky reads quiet, log shows last good price', () => {
  const os = require('os'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpw-seats-'));
  try {
    const src = path.join(__dirname, '..');
    fs.cpSync(src, dir, { recursive: true, filter: f => !/[\\/](state|charts|node_modules)$/.test(f) });
    const day = n => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const games = [['Nuggets', 'Phoenix Suns', 3, 'gA'], ['Nuggets', 'Utah Jazz', 4, 'gB'], ['Broncos', 'Las Vegas Raiders', 5, 'gC']]
      .map(([team, opponent, d, id]) => ({ team, opponent, date: day(d), time: '19:00', gametimeId: id, gametime: `https://gametime.example/events/${id}` }));
    const cfg = JSON.parse(fs.readFileSync(path.join(src, 'wants.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'wants.json'), JSON.stringify({ ...cfg, games: [] }));
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'state/games.json'), JSON.stringify({ updated: new Date().toISOString(), games }));
    fs.writeFileSync(path.join(dir, 'state/elsewhere.json'), JSON.stringify({ at: new Date().toISOString(), vivid: {}, games: {} }));
    const L = (cents, section) => ({ listings: [{ price: { total: cents }, section, row: '5', lots: [4] }] }), EMPTY = { listings: [] };
    const gt = path.join(dir, 'gt.json'), posts = path.join(dir, 'posts.jsonl');
    const run = replies => {
      fs.writeFileSync(gt, JSON.stringify(replies)); fs.writeFileSync(posts, '');
      const r = spawnSync(process.execPath, ['-r', path.join(dir, 'tests/fake-watch-env.js'), path.join(dir, 'watch.js')], { cwd: dir, encoding: 'utf8',
        env: { ...process.env, FAKE_GT: gt, FAKE_POSTS: posts, DISCORD_WEBHOOK_URL: 'https://discord.example/hook', GCAL_SA_KEY: '' } });
      assert.strictEqual(r.status, 0, r.stderr + r.stdout);
      const p = fs.readFileSync(posts, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
      return { discord: p.filter(x => x.discord).map(x => x.discord).join('\n'), log: (p.filter(x => x.log).pop() || {}).log || '' };
    };
    let r = run({ gA: L(8800, '334'), gB: L(7700, '120'), gC: L(5000, '310') });
    assert.doesNotMatch(r.discord, /Sold out|No longer listed/, 'first check: baselines only');
    r = run({ gA: EMPTY, gB: 404, gC: L(5000, '310') });
    assert.doesNotMatch(r.discord, /Sold out|No longer listed/, 'one check is never enough');
    assert.match(r.log, /Utah Jazz \| ALL last good \$77 as of .+ \(no longer listed on the source\)/, 'the log keeps the last good price, not "n/a"');
    r = run({ gA: 503, gB: 404, gC: L(5000, '310') });
    assert.match(r.discord, /❓ \*\*No longer listed – Nuggets vs Utah Jazz .+\*\*\n.*last seen \$77\/ticket \(\$308 for 4\), sec 120 row 5 on Gametime/);
    assert.match(r.discord, /https:\/\/gametime\.example\/events\/gB/);
    assert.doesNotMatch(r.discord, /Phoenix Suns/, 'a 503 for game A is no evidence');
    assert.match(r.log, /Phoenix Suns \| ALL couldn't read \(will retry\)/, 'its last answer was "none for 4": no price to fall back on');
    r = run({ gA: EMPTY, gB: 404, gC: L(5000, '310') });
    assert.match(r.discord, /🚫 \*\*Sold out for 4 together – Nuggets vs Phoenix Suns .+\*\*\nNo 4 seats together on the last 2 checks; last seen \$88\/ticket \(\$352 for 4\), sec 334 row 5/);
    assert.doesNotMatch(r.discord, /Utah Jazz/, 'gone is told once');
    assert.match(r.log, /Phoenix Suns \| ALL none listed for 4 together \| LOWER none listed for 4 together \| SOLD OUT for 4 together/);
    assert.doesNotMatch(r.log, /n\/a/);
    run({ gA: L(9500, '112'), gB: L(8000, '120'), gC: L(5000, '310') });
    r = run({ gA: L(9500, '112'), gB: L(8000, '120'), gC: L(5000, '310') });
    assert.match(r.discord, /✅ \*\*4 together are back – Nuggets vs Phoenix Suns .+\*\*\n\$95\/ticket \(\$380 for 4\), sec 112 row 5 anywhere; lower bowl \$95/);
    assert.match(r.discord, /📅 \*\*Listed again – Nuggets vs Utah Jazz/);
    r = run({ gA: EMPTY, gB: EMPTY, gC: EMPTY });
    r = run({ gA: EMPTY, gB: EMPTY, gC: EMPTY });
    assert.doesNotMatch(r.discord, /Sold out/, 'every game empty at once: a source problem, not three sell-outs');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('watch.js end to end: follow-up posts skip the flip-flop, say what happened, and finished games leave seen.json', () => {
  const os = require('os'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpw-follow-'));
  try {
    const src = path.join(__dirname, '..');
    fs.cpSync(src, dir, { recursive: true, filter: f => !/[\\/](state|charts|node_modules)$/.test(f) });
    const day = n => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const g = { team: 'Avs', opponent: 'Test Team', date: day(4), time: '19:00', gametimeId: 'gX', gametime: 'https://gametime.example/events/gX' };
    const key = `${g.date} Avs vs Test Team`, old = `${day(-2)} Avs vs Old Team`;
    const cfg = JSON.parse(fs.readFileSync(path.join(src, 'wants.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'wants.json'), JSON.stringify({ ...cfg, games: [] }));
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'state/games.json'), JSON.stringify({ updated: new Date().toISOString(), games: [g] }));
    fs.writeFileSync(path.join(dir, 'state/elsewhere.json'), JSON.stringify({ at: new Date().toISOString(), vivid: {}, games: {} }));
    fs.writeFileSync(path.join(dir, 'state/seen.json'), JSON.stringify({ _failNotified: '2026-01-01T00:00:00Z',
      [key]: { all: { first: 150, low: 100, lowDate: 'x', alerted: 100, sent: 100 }, lower: {} }, [old]: { all: { first: 50 }, lower: {} } }));
    const gt = path.join(dir, 'gt.json'), posts = path.join(dir, 'posts.jsonl');
    const run = cents => {
      fs.writeFileSync(gt, JSON.stringify({ gX: { listings: [{ price: { total: cents }, section: '330', row: '5', lots: [4] }] } })); fs.writeFileSync(posts, '');
      const r = spawnSync(process.execPath, ['-r', path.join(dir, 'tests/fake-watch-env.js'), path.join(dir, 'watch.js')], { cwd: dir, encoding: 'utf8',
        env: { ...process.env, FAKE_GT: gt, FAKE_POSTS: posts, DISCORD_WEBHOOK_URL: 'https://discord.example/hook', GCAL_SA_KEY: '' } });
      assert.strictEqual(r.status, 0, r.stderr + r.stdout);
      return fs.readFileSync(posts, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.discord).map(x => x.discord).join('\n');
    };
    let d = run(11500);
    assert.match(d, /🎟 \*\*Ticket price update\*\*\n\*\*Avs vs Test Team .+ – \$115\/ticket for 4 \(\$460\) anywhere – sec 330 row 5 on Gametime \(all-in\)\*\*/);
    assert.match(d, /↑ up \$15 from \$100 – those seats are gone/);
    const seen = JSON.parse(fs.readFileSync(path.join(dir, 'state/seen.json'), 'utf8'));
    assert.ok(!seen[old], 'a finished game is dropped'); assert.ok(seen[key] && seen._failNotified, 'upcoming games and settings stay');
    assert.strictEqual(run(11800), '', '$115 → $118: a small rise stays quiet');
    assert.strictEqual(run(11200), '', '$118 → $112: under 3% below the last post ($115) stays quiet');
    assert.match(run(9500), /⭐ new low – down \$20 from \$115/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('watch.js end to end: a game\'s own "min" floor quiets small moves; a failed Discord post is retried next check, not lost', () => {
  const os = require('os'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpw-floor-'));
  try {
    const src = path.join(__dirname, '..');
    fs.cpSync(src, dir, { recursive: true, filter: f => !/[\\/](state|charts|node_modules)$/.test(f) });
    const day = n => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const g = { team: 'Avs', opponent: 'Test Team', date: day(4), time: '19:00', gametimeId: 'gX', gametime: 'https://gametime.example/events/gX' };
    const key = `${g.date} Avs vs Test Team`;
    const cfg = JSON.parse(fs.readFileSync(path.join(src, 'wants.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'wants.json'), JSON.stringify({ ...cfg, games: [{ team: 'Avs', opponent: 'Test Team', date: g.date, min: 20 }] }));
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'state/games.json'), JSON.stringify({ updated: new Date().toISOString(), games: [g] }));
    fs.writeFileSync(path.join(dir, 'state/elsewhere.json'), JSON.stringify({ at: new Date().toISOString(), vivid: {}, games: {} }));
    fs.writeFileSync(path.join(dir, 'state/seen.json'), JSON.stringify({ _failNotified: '2026-01-01T00:00:00Z', [key]: { all: { first: 150, low: 100, lowDate: 'x', alerted: 100, sent: 100 }, lower: {} } }));
    const gt = path.join(dir, 'gt.json'), posts = path.join(dir, 'posts.jsonl');
    const run = (cents, status = 200) => {
      fs.writeFileSync(gt, JSON.stringify({ gX: { listings: [{ price: { total: cents }, section: '330', row: '5', lots: [4] }] } })); fs.writeFileSync(posts, '');
      const r = spawnSync(process.execPath, ['-r', path.join(dir, 'tests/fake-watch-env.js'), path.join(dir, 'watch.js')], { cwd: dir, encoding: 'utf8',
        env: { ...process.env, FAKE_GT: gt, FAKE_POSTS: posts, DISCORD_WEBHOOK_URL: 'https://discord.example/hook', GCAL_SA_KEY: '', FAKE_DISCORD_STATUS: String(status), DISCORD_RETRY_MS: '1' } });
      assert.strictEqual(r.status, 0, r.stderr + r.stdout);
      const p = fs.readFileSync(posts, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
      return { discord: p.filter(x => x.discord).map(x => x.discord).join('\n'), failed: p.filter(x => x.discordFailed).length, out: r.stdout, sent: JSON.parse(fs.readFileSync(path.join(dir, 'state/seen.json'), 'utf8'))[key].all.sent };
    };
    let r = run(11500);
    assert.strictEqual(r.discord, '', '$100 → $115 is 15% but under this game\'s $20 floor');
    r = run(12100);
    assert.match(r.discord, /↑ up \$21 from \$100 – those seats are gone/); assert.strictEqual(r.sent, 121);
    r = run(9500, 503);
    assert.strictEqual(r.discord, ''); assert.strictEqual(r.failed, 4, 'the embed post and its plain-text fallback, each retried once, then give up for this check');
    assert.match(r.out, /Discord price alert failed – will try again next check/); assert.match(r.out, /Discord posts that failed \(retried next check\): price alert/);
    assert.strictEqual(r.sent, 121, 'not told, so not marked as sent');
    r = run(9500);
    assert.match(r.discord, /⭐ new low – down \$26 from \$121/, 'the next check tells it'); assert.strictEqual(r.sent, 95);
    assert.strictEqual(run(9500).discord, '', 'and only once');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
