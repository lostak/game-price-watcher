'use strict';
const test = require('node:test'), assert = require('node:assert');
const { verdict, MAX_HOURS } = require('../pulse');
const now = Date.parse('2026-12-20T12:00:00Z');

test('desktop pulse: fresh, stale at 3 h, broken, not set up', () => {
  assert.strictEqual(MAX_HOURS, 3);
  assert.deepStrictEqual(verdict('2026-12-20T11:30:00Z', now), { ok: true, hours: 0.5, text: 'desktop pulse: last check-in 30 min ago' });
  assert.deepStrictEqual(verdict('2026-12-20T09:00:01Z', now).ok, true);                 // 2 h 59 min 59 s
  const s = verdict('2026-12-20T09:00:00Z', now);                                        // exactly 3 h
  assert.deepStrictEqual([s.ok, s.hours, s.text], [false, 3, 'DESKTOP PC OFFLINE: last check-in 3.0 h ago (alarm after 3 h)']);
  assert.strictEqual(verdict('2026-12-19T12:00:00Z', now).text, 'DESKTOP PC OFFLINE: last check-in 24.0 h ago (alarm after 3 h)');
  assert.strictEqual(verdict('2026-12-20T10:00:00Z | failed: none', now).text, 'desktop pulse: last check-in 2.0 h ago');  // extra text ignored
  assert.strictEqual(verdict('2026-12-20T13:00:00Z', now).hours, 0);                    // a clock a bit ahead isn't negative
  assert.deepStrictEqual(verdict('yesterday', now), { ok: false, hours: null, text: 'desktop pulse: DESKTOP_PULSE is not a time, so the desktop check-in is broken' });
  assert.strictEqual(verdict('', now).ok, true); assert.strictEqual(verdict(undefined, now).ok, true);
  assert.strictEqual(verdict('2026-12-20T07:00:00Z', now, 6).ok, true);                 // another limit
});

test('desktop pulse: the CLI exits 1 only when stale or broken, and prints nothing but the age', () => {
  const { spawnSync } = require('child_process'), path = require('path');
  const run = (v) => spawnSync(process.execPath, [path.join(__dirname, '..', 'pulse.js')], { env: { ...process.env, DESKTOP_PULSE: v }, encoding: 'utf8' });
  const fresh = run(new Date(Date.now() - 10 * 60000).toISOString() + ' | failed: Email autopilot');
  assert.deepStrictEqual([fresh.status, fresh.stdout.trim()], [0, 'desktop pulse: last check-in 10 min ago']);
  const stale = run(new Date(Date.now() - 5 * 3600000).toISOString() + ' | failed: Email autopilot');
  assert.strictEqual(stale.status, 1);
  assert.match(stale.stdout, /^DESKTOP PC OFFLINE: last check-in 5\.0 h ago/);
  assert.doesNotMatch(stale.stdout + fresh.stdout, /Email autopilot/);                    // public logs: no job names
  assert.strictEqual(run('').status, 0);
});
