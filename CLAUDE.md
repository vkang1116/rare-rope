# Rare Rope: project context for Claude Code

This file carries over what was decided in the earlier chat where the game was designed and built.
Read it first. The owner is not a professional developer: explain changes in plain language, keep
things simple, and ask before large or risky changes.

## What the game is

Real-time team tug-of-war trivia. Two teams (Teal and Coral) see the same category ("Name a fruit")
and everyone types answers at once for 30 seconds. Each accepted answer pulls the rope immediately.
The rarer the answer, the harder it pulls (idea borrowed from the daily game Krillion, where rare answers score more).

Rules as implemented in `server.js`:
- 6 categories per match, 30 seconds each. First team to pull the rope 40 steps wins; otherwise whoever leads after 6 categories.
- Pull by rarity tier (share = % of players who give that answer): Common 10%+ = +1, Uncommon 3%+ = +2, Rare 0.8%+ = +4, Epic 0.25%+ = +6, Legendary below that = +9.
- First player to claim an answer owns it for that category. Anyone repeating it pulls nothing ("taken").
- Only answers on the category's list count. Typos and plurals are forgiven (`data.js`, `match`). Unknown answers are rejected and logged.
- Rarity learns from real play: each answer's share starts at the hand-made guess in `categories.txt` (worth 40 pretend players) and moves toward how often real players give it (`liveShare` in `server.js`).
- Modes: Quick match (public room, auto-start 10s after a 2nd player joins; a lone player gets a bot after 8s; teams are evened out with bots) and private rooms with a 4-letter code (host adds bots, picks bot level, starts).

## Files

- `server.js`: the referee. Rooms, quick match, bots, claims, scoring, rope, stats persistence. The server decides everything; clients only send typed text.
- `data.js`: loads `categories.txt`, tier thresholds (`TIERS`), answer matching.
- `categories.txt`: 72 categories, about 2,200 answers. One category per line: `Prompt | Answer=share;Answer/alias/alias=share;...`. The first alias is the display name.
- `check.js`: `npm run check` validates the category file (duplicates, missing shares, too few rare answers).
- `test.js`: `npm test` starts the server in fast mode and plays full matches with fake clients (20 checks).
- `public/index.html`: the whole client in one file (WebSocket, no framework).
- Runtime files (not in git): `data/stats.json` (learned rarity) and `data/unmatched.json` (answers players typed that were not on a list; the common ones should be added to `categories.txt`).

Stats are keyed by category text and answer name, not list position, so it is safe to edit and reorder `categories.txt`.

## Run it

`npm install`, then `npm start`, open http://localhost:3000 in two tabs and press Quick match.
Run `npm test` and `npm run check` before every push. Tunable constants are at the top of `server.js` (`LIM`, `N_PROMPTS`, `PROMPT_MS`, `MAX_PLAYERS`).

## Where it is deployed

- Live at https://rare-rope.onrender.com on Render, Free plan, service name `rare-rope`, Node runtime, build `npm install`, start `npm start`, branch `main`.
- It was created from the public repo URL, so there is NO auto-deploy. After pushing, redeploy in the Render dashboard: the service > Manual Deploy > Deploy latest commit.
- Free plan limits: sleeps after 15 minutes idle (first visitor waits up to about 50 seconds), can restart at any time (drops running matches), and the filesystem is ephemeral, so `data/stats.json` and `data/unmatched.json` are erased on restart or redeploy. Download `data/unmatched.json` before redeploying if it matters.
- GitHub repo: https://github.com/vkang1116/rare-rope (public). No secrets are used anywhere.

## Known limits and ideas for next steps

1. Playtest with about 10 real people at once. Watch whether players chase rare answers or race for common ones. Tune pull values and `LIM` from what happens.
2. Persistence: move stats and the unmatched log to a database or a persistent disk (needs a paid Render plan or another free database).
3. Grow `categories.txt`; the starting shares are rough guesses. Aim for 100+ categories, 25+ answers each, and keep a mix of common and rare answers.
4. Daily challenge mode (same categories for everyone, shared leaderboard) for retention.
5. Reconnect support (a dropped player currently leaves the room), name filter, per-IP rate limits, report button.
6. Money, later: cosmetics (rope and avatar skins), themed category packs, optional ads between matches. Do not make anything pay-to-win.
7. Auto-deploy: connect the repo to Render through its GitHub integration or a Blueprint (`render.yaml`) so pushes deploy by themselves.

## Conventions

- Keep the server authoritative; never trust the client.
- Keep the client a single dependency-free HTML file unless there is a strong reason.
- Any change to `categories.txt` must pass `npm run check`; any server change must pass `npm test`.
