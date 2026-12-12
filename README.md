# game-price-watcher

Watches resale ticket prices (4 seats together) for the Nuggets, Avalanche and Broncos home games, plus any NBA, NFL or
NHL game asked for (any team, home or away), and posts to Discord when a price drops. Runs on GitHub Actions (free on a public repo) every 5 minutes while a home
game is within `daysAhead` (default 14 days), 5 AM–10 PM Denver; pauses itself otherwise and wakes up once a day.

- `game-price-watcher/wants.json` – teams, venue lower-bowl definition, `daysAhead`, drop thresholds, optional manual
  `games` with targets, e.g. `{"team":"Nuggets","opponent":"Suns","date":"2026-11-20","target":{"all":60,"lower":120}}`.
  Pushing a change to this file wakes the watcher immediately.
- `game-price-watcher/watch.js` – reads each game's listings from Gametime's public API (TickPick page as fallback), finds the cheapest 4-together price anywhere and in the lower bowl, and alerts when a price is
  20%+ below the lowest seen (or at/under a target – right away, even on the first check of a new watch). After that it
  follows the price without flip-flopping when two listings trade places: a post when it falls 3%+ below the last price posted
  (**⭐ new low** when it's under every price seen), one post when it jumps 10%+ (`↑ up $28 from $192 – those seats are gone`;
  3% is enough when it goes back over your target), and nothing for smaller moves. Finished games are dropped from `state/seen.json`.
  **$ floor:** every drop and follow-up must also move at least **$5/ticket** (so a 20% drop on a $14 ticket stays quiet):
  the move has to clear max($5, the %). Change the default with `"minMove": 8` in `wants.json`, or per game with
  `watch Broncos Dec 20 min 10` (stored as `| min $10` on its WATCH line; `min 0` = every move posts). Reaching your target
  always alerts, however small the move.
- Discord hiccups: a webhook post that hits a rate limit (429) or a 5xx is retried once (honoring `Retry-After`, capped at 10 s).
  If it still fails, the run logs it and carries on, and nothing it would have told is marked as sent, so the next check posts it
  again instead of going quiet (and earlier alerts in the same run aren't repeated).
- `game-price-watcher/http.js` – Gametime calls time out after 20 s and retry rate limits (429), server errors (5xx) and network
  blips twice with backoff, so one bad response doesn't blank a check; a 404 or an HTML error page fails at once with a clear message.
- Tests: `cd game-price-watcher && node tests/run.js` (no install needed; uses synthetic API replies, never real account data).
- `state/games.json` – cached home-game schedule (refreshed daily); `state/seen.json` – prices seen and alerts sent.
- `rotations.js` (run by tick.yml): the nightly pool focus (5 PM) and ski workout (8 PM) events, moved off Claude.
- `.github/workflows/notify.yml` – relay a Claude scheduled task can use to post to Discord (most tasks now write calendar events instead, which `forward.js` DMs). `forward.js` (run by tick.yml) DMs Bradley new "Personal:" calendar alerts on Discord and reads his replies: "done" (as a reply) checks an alert off, "placed all|parlay|<team>" marks today's picks placed, anything else becomes a "Claude: personal …" note for the Pocket processor.

Secrets: `DISCORD_WEBHOOK_URL` (the game-prices channel webhook).
Nothing is ever bought and nobody signs in.

## Discord commands and daily report
Post in the Discord game-prices channel (a bot reads it every 5 minutes):
`watch Nuggets vs Suns Nov 20 under 80 lower under 150` · `watch Avs Sat` · `watch Broncos vs Raiders` · `stop Nuggets Nov 20` ·
`stop all` · `watch Broncos Dec 20 min 10` (no posts for moves under $10/ticket on that game) · `target Broncos 150` (or `target Seahawks Dec 13 lower 300`, `clear target Broncos`) · `watch list` · `report` · `price graph Nuggets vs Suns` (or `graph Lakers`, `graph all`) · `help` (the full command list, right in the channel). Any NBA, NFL or NHL team works too: `watch Lakers vs Celtics Dec 25` · `watch Broncos @ Chiefs` ·
`watch Maple Leafs` (next game). Shared nicknames need a league or city: `NHL Kings`, `LA Kings`, `NFL Jets`. Home games of the TEAMS teams
in the next 14 days are watched automatically; a "watch" adds any other game or sets targets. Every team and its Gametime slug is in
`game-price-watcher/teams.js`; `gt.js` looks up a team's schedule (cached 6 hours in `state/teamgames.json`). Every morning at 7:15 a price report lists every upcoming game (anywhere / lower bowl, arrows vs yesterday).
Each price on the report, in drop alerts and in `watch list` says where it sits in that game's own history: **⭐ lowest yet**,
or the low and the day it was last seen (`$104 anywhere – low $98 Dec 9`), worked out by `game-price-watcher/lows.js` from `state/history.json`.
The same history answers "buy now or wait?": the daily board, `watch list`, price graphs and drop alerts add a **💡 hint** when the
numbers say something (`at your target – buy`, `near its low, 2 days left – good time to buy`, `falling, 9 days left – waiting may pay`,
`rising off its low – don't wait long`, `30% over its $100 low – no rush`), and your watches and graphs show the 3-day trend
(`↓ $22 in 3 days`, `steady for 3 days`). Hints only describe the game's own prices; they're not a forecast.
Posts longer than Discord's 2,000 characters (a busy board, a long `watch list`, a long DM reply or forwarded alert, the picks lineup) go out as several messages (`chunks.js`), never cut off.
When Gametime (and the TickPick fallback) don't answer for a game, the board, `watch list` and price graphs show its last good prices
with their age (`$88 anywhere … (as of 6:40 AM – source didn't answer)`) instead of "n/a", and a footer says how many games
couldn't be read; "no 4 together listed" (the source answered, nothing for 4) is told apart from "couldn't read". If no game at all
can be read, the morning board waits and the next tick retries (until noon, then it goes out with the last prices) – `readings.js`.
The calendar log ("Price watch: … (log)") follows the same rules: `last good $88 as of 6:40 AM (source didn't answer)` instead of "n/a".

**Seat alerts** (`seats.js`): a Discord post when a game sells out for 4 together (it had 4 seats together, now none),
when 4 together are back, when a game disappears from the source entirely (Gametime answers 404 for it, or it drops off the
team's schedule with nothing listed – postponed, moved or pulled?) and when it's listed again. Each post has the last
4-together price with its age (or the new price) and the link. A change has to show on 2 successful checks in a row; a failed read
(timeout, 5xx, every source down) counts for nothing either way, and a check where every game (3+) reads empty or gone at once is
taken as a source problem, so a flaky read never alerts. A game the daily schedule refresh no longer lists stays checked
instead of silently dropping off; a team whose schedule didn't come back keeps its games.
Secrets for this: `DISCORD_BOT_TOKEN`, `DISCORD_CHANNEL_ID` (the game-prices channel), `DISCORD_WEBHOOK_URL`.

## One source of truth: Bradley's Google Calendar
With `GCAL_SA_KEY` + `GCAL_CALENDAR_ID` set (a Google service account the calendar is shared with), the watcher takes the teams
from the `TEAMS:` line of the silent **"Personal: life settings"** event (the app's Settings), games and targets from `WATCH:`
lines on **"Personal: ticket watch"** (written by Discord commands and Pocket), keeps the **"Price watch: Broncos & Avs tickets
(log)"** event current (read by the morning brief and Sunday reset), and creates "Personal: ticket drop – …" alert events.
Calendar calls go through `gcal.js` + `net.js`, copied from powder-report (the canonical copy): Google 429/5xx and
timeouts are retried, and an insert carries its own event id so a retry can never create the same event twice. To update
them, copy both files again; `tests/gcal.test.js` checks every `gcal.*` function the scripts here call still exists.

## How it stays on schedule
`tick.yml` is a self-chaining heartbeat: every ~5 minutes it reads Discord, starts the price check every 5 minutes
(5 AM–10 PM, while a home game is within 14 days) and the price board on the first tick after 7:15 AM, then starts the
next tick. GitHub's cron is unreliable (often hours late), so cron only restarts the chain if it stops.
Price data: Gametime's public API (all-in prices, section/row); TickPick is a fallback.

## Price graphs
Every check saves each game's cheapest anywhere / lower-bowl price to `state/history.json` (a point on every change, else every
30 minutes; finished games are dropped). Games he asked for (WATCH lines / "watch …") get a small sparkline inside their Discord
embed on drop alerts and the daily board (🔵 anywhere, 🟠 lower bowl); the automatic home games stay text-only. `price graph …`
works for any tracked game: commands.js writes a request to `state/graph-requests/`, and the next price check posts the graphs and
deletes the request. Charts are drawn by `charts.js` (SVG → PNG in the runner's Chrome).

## How the pieces fit (Dec 2026)

- **Claude scheduled tasks** (Command Center project): betting slate (6:13 and 7:13 AM), betting lesson (8:37 PM), App doctor, Task guardian (9:23 AM and 10:23 PM, re-runs missed tasks), daily status, Pocket processor (8:08 AM and 5:08 PM), price, show and ski checks. They write to Google Calendar; they don't post to Discord directly.
- **Local jobs on the desktop PC** (Windows Task Scheduler, no Claude usage): email autopilot, bills and renewals, inbox cleanup, home and car upkeep, Sunday reset, downloads tidy, idea watch and the 7:47 AM setup check. The desktop sets the repo variable `DESKTOP_HEARTBEAT` every 30 minutes.
- **This repo's tick** (every 5 minutes): forwards new "Personal:" calendar alerts to Discord (Life Bot), posts the picks lineup, writes the morning brief, and runs the watchdog. The watchdog sends one DM per outage of the golf or powder loops, the Task guardian (stamp older than 25 hours) or the desktop (no heartbeat for 3 hours, or a failed local job), and one more when it's back.

