// Preload for running watch.js in a test: no browser, no network, no real calendar. Synthetic only.
//   FAKE_GT    – JSON file { "<event id>": <Gametime /listings reply> | 404 | 503 }, read on every call
//   FAKE_POSTS – file that each Discord webhook post and calendar log patch is appended to (one JSON line each)
'use strict';
const fs = require('fs'), path = require('path'), Module = require('module');
const out = x => fs.appendFileSync(process.env.FAKE_POSTS, JSON.stringify(x) + '\n');
// playwright isn't installed in CI: a browser that opens nothing (no game here has a TickPick page, and the schedule is fresh)
const page = { close: async () => {}, on() {}, off() {} };
const browser = { newContext: async () => ({ newPage: async () => page, close: async () => {} }), close: async () => {} };
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...a) { return req === 'playwright' ? 'fake-playwright' : resolve.call(this, req, ...a); };
require.cache['fake-playwright'] = { id: 'fake-playwright', filename: 'fake-playwright', loaded: true, exports: { chromium: { launch: async () => browser } } };
// the calendar: no settings, no watch lines; the ticket-watch log is captured
const log = { id: 'LOG', description: 'Ticket prices for 4 together (synthetic)\nTICKET-WATCH-LOG' };
require.cache[require.resolve(path.join(__dirname, '..', 'gcal'))] = { loaded: true, exports: {
  ready: true, findByTitle: async () => null, ensureSilent: async () => log, insert: async b => out({ calendar: b.summary }), nextQuarter: () => new Date(),
  patch: async (id, b) => { log.description = b.description; out({ log: b.description }); } } };
const reply = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });
global.fetch = async (url, opts = {}) => {
  url = String(url);
  if (/discord/.test(url)) { out({ discord: opts.body instanceof FormData ? JSON.parse(opts.body.get('payload_json')).content : JSON.parse(opts.body).content }); return reply(200, {}); }
  const m = url.match(/\/listings\?event_id=([^&]+)/);
  if (m) { const x = JSON.parse(fs.readFileSync(process.env.FAKE_GT, 'utf8'))[m[1]]; return typeof x === 'number' ? reply(x, {}) : reply(200, x || { listings: [] }); }
  return reply(200, { events: [] });
};
