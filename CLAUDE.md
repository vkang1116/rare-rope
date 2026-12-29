# Rare Rope: project context for Claude Code

This file carries over what was decided in the earlier chat where the game was designed and built.
Read it first. The owner is not a professional developer: explain changes in plain language, keep
things simple, and ask before large or risky changes.

## What the game is

Real-time team tug-of-war trivia. Two teams (Teal and Coral) see the same category ("Name a fruit")
and everyone types answers at once for 30 seconds. Each accepted answer pulls the rope immediately.
The rarer the answer, the harder it pulls (idea borrowed from the daily game Krillion, where rare answers score more).

Rules as implemented in `server.js`:
- Every match opens with a 3-second "get ready" countdown (`READY_MS`; phase `"break"` with `pi = -1`, answers get `{early:true}`). 6 categories per match, 30 seconds each, with a 5-second break between them (`BREAK_MS`, phase `"break"`). The break shows each team's points for the round and the 5 rarest answers nobody found; answers sent during it get `{late:true}` instead of being judged against the next category. First team to pull the rope 40 steps wins; otherwise whoever leads after 6 categories. The end screen names the match's rarest pull.
- Pull by rarity tier (share = % of players who give that answer): Common 10%+ = +1, Uncommon 3%+ = +2, Rare 0.8%+ = +4, Epic 0.25%+ = +6, Legendary below that = +9.
- First player to claim an answer owns it for that category. Anyone repeating it pulls nothing ("taken").
- Only answers on the category's list count. Typos and plurals are forgiven (`data.js`, `match`). Unknown answers are rejected and logged.
- Rarity learns from real play: each answer's share starts at the hand-made guess in `categories.txt` (worth 40 pretend players) and moves toward how often real players give it (`liveShare` in `server.js`).
- Category packs: each line of `categories.txt` tags its prompt with a pack (`Name a fruit #food | ...`). `PACKS` in `data.js` lists them (food, animals, science, world, fun, everyday, plus "mixed" = everything). Private-room hosts pick a pack in the lobby; quick match and daily always use everything. `npm run check` requires a valid pack on every category and 8+ categories per pack.
- Daily sharing (Wordle-style): each day has a number (#1 was 2026-12-16, `DAILY_EPOCH`). The result carries a grid of the rarity tier of each answer per category; "Share my grid" turns it into colored squares. The browser keeps a day streak in localStorage (`rr-streak`), counted on ranked runs only. Daily results stay on screen after the room closes, so sharing is never cut off.
- Challenge links: the shared grid ends with `/?c=SCORE&d=DAILYNO`. A friend who opens it sees "A friend scored N on Daily #D. Can you beat it?" and, at the end of that daily, whether they beat it. Only the two numbers are read from the link (no names, so it can't be used to put text on the page). Kept in sessionStorage (`rr-chal`).
- Daily percentile: each daily result has `pct`, the share of today's other ranked players it beats; it stays null until 5 others have played.
- End screen "what next": after a match, the page offers today's daily if this browser has not started it (`rr-daily-start`, `rr-streak` in localStorage) and, after a quick match, "Play with friends instead". Bots are marked "(bot)" everywhere, with team-colored dots in lists, and you are always listed even with 0.
- Search and sharing: `/og.png` (link-preview image), `/manifest.webmanifest` and icons (add to home screen), `/robots.txt`, `/sitemap.xml`, a "How to play" section with FAQ on the home page, and structured data for search engines. The page's absolute links use the request's host; set `RR_PUBLIC_URL` if the game moves to its own domain. The images in `public/` were drawn with Playwright from HTML; redraw them if the look changes.
- Invite links: `/?room=CODE` fills in the code and joins at once if the browser has a saved name; the lobby has a "Copy invite link" button.
- Crash guard: an error inside one room's tick closes only that room (players get a message); an error handling one message is logged and skipped.
- Modes: Quick match (public room, auto-start 10s after a 2nd player joins; a lone player gets a bot after 8s; teams are evened out with bots), private rooms with a 4-letter code (host adds bots, picks bot level, starts), and the Daily challenge (solo, no bots, the same 6 categories for everyone on a UTC day, picked by a seeded shuffle in `dailyPrompts`; score = total pulls; leaderboard keeps each name's best score, top 10 shown). Only the first daily run per device per day is ranked; later ones are practice (`claimDailyRun`, device id kept in the browser's localStorage, so it is a nudge, not security).
- Reconnect: a player whose connection drops mid-match keeps their seat for 30 seconds (`T.reconnect`). The client keeps a per-player secret key in sessionStorage and sends `resume`; a page reload also rejoins. Outside a match, a drop still removes the player.
- Names: `safeName` in `server.js` swaps offensive names for "Player##". `BAD` words are blocked anywhere in a name (including l33t spellings); `BAD_WHOLE` words only when they are (almost) the whole name, so "Dickens" and "Grapefruit" stay allowed.
- Client extras: compact layout on phones, your own points shown in each break, your pulls bold in the feed, vibration on pulls (off when muted), Enter in the name box starts a Quick match, favicon and link-preview tags, rarity-colored chips and feed, synthesized sounds with a mute button (saved in localStorage), and a share button for daily scores (share sheet or clipboard).
- Limits per IP (best effort, from `X-Forwarded-For`): `RR_MAX_CONN_PER_IP` open connections (default 20) and 20 new private/daily rooms per minute.
- Owner tools: set `RR_ADMIN_KEY` on the host, then `/api/unmatched?key=...` lists the answers players typed that are not on the lists, most common first. Without the variable the page does not exist. `/api/home` also reports how many people are connected (shown on the home page).
- Tuning without code changes: environment variables `RR_LIM` (rope steps to win, default 40) and `RR_PULLS` (five pull values Common..Legendary, default `1,2,4,6,9`). The page reads the live values from `/api/home`.
- Balance report: `/api/balance` shows, since the last restart, how many human answers and points came from each tier, how many matches ended by rope vs. time, and how many "taken" repeats there were. Each finished match also writes one summary line to the server log.

## Files

- `server.js`: the referee. Rooms, quick match, bots, claims, scoring, rope, stats persistence. The server decides everything; clients only send typed text.
- `data.js`: loads `categories.txt`, tier thresholds (`TIERS`), answer matching.
- `categories.txt`: 122 categories, about 4,100 answers. One category per line: `Prompt | Answer=share;Answer/alias/alias=share;...`. The first alias is the display name.
- `check.js`: `npm run check` validates the category file (duplicates, missing shares, too few rare answers).
- `test.js`: `npm test` starts the server in fast mode and plays full matches with fake clients (48 checks, including daily, reconnect, the round break, the name filter and the balance report).
- `.github/workflows/test-and-deploy.yml`: GitHub runs `npm run check` and `npm test` on every push; on a push to `main` that passes, it calls the Render deploy hook (repo secret `RENDER_DEPLOY_HOOK_URL`).
- `public/index.html`: the whole client in one file (WebSocket, no framework).
- Runtime files (not in git): `data/stats.json` (learned rarity), `data/unmatched.json` (answers players typed that were not on a list; the common ones should be added to `categories.txt`), `data/daily.json` (daily leaderboards, last few days) and `data/daily-devices.json` (which devices used today's ranked run).

Stats are keyed by category text and answer name, not list position, so it is safe to edit and reorder `categories.txt`.

## Run it

`npm install`, then `npm start`, open http://localhost:3000 in two tabs and press Quick match.
Run `npm test` and `npm run check` before every push. Tunable constants are at the top of `server.js` (`LIM`, `N_PROMPTS`, `PROMPT_MS`, `MAX_PLAYERS`).

## Where it is deployed

- Live at https://rare-rope.onrender.com on Render, Free plan, service name `rare-rope`, Node runtime, build `npm install`, start `npm start`, branch `main`.
- It was created from the public repo URL, so Render does not watch the repo itself. Auto-deploy goes through the GitHub workflow: once the owner adds the Render Deploy Hook URL as the GitHub secret `RENDER_DEPLOY_HOOK_URL`, every passing push to `main` deploys. Until then, redeploy by hand: the service > Manual Deploy > Deploy latest commit.
- Free plan limits: sleeps after 15 minutes idle (first visitor waits up to about 50 seconds), can restart at any time (drops running matches, and reconnect cannot help then), and the filesystem is ephemeral, so `data/stats.json`, `data/unmatched.json`, `data/daily.json` and the `/api/balance` numbers are erased on restart or redeploy. Read `/api/unmatched?key=...` before redeploying if it matters.
- GitHub repo: https://github.com/vkang1116/rare-rope (public). No secrets are used anywhere.

## Known limits and ideas for next steps

Done in December 2026: 30 more categories (102 total), tuning knobs and the balance report, daily challenge, GitHub workflow for auto-deploy, reconnect.

1. Playtest with about 10 real people at once, then read `/api/balance` before the server restarts. If most points come from Common answers, rare answers aren't worth chasing: raise the higher pulls (for example `RR_PULLS=1,2,5,8,12`). If matches always end by rope in the first prompts, raise `RR_LIM`. Pull values were not changed yet because there is no playtest data.
2. Persistence: move stats and the unmatched log to a database or a persistent disk (needs a paid Render plan or another free database).
   This matters more now: daily leaderboards are erased on every restart.
3. Keep growing `categories.txt` from `unmatched.json`; the starting shares are rough guesses.
4. Accounts would make the one-ranked-run rule and names stick across devices.
5. A report button for bad names or players.
6. Money, later: cosmetics (rope and avatar skins), themed category packs, optional ads between matches. Do not make anything pay-to-win.

## Conventions

- Keep the server authoritative; never trust the client.
- Keep the client a single dependency-free HTML file unless there is a strong reason.
- Any change to `categories.txt` must pass `npm run check`; any server change must pass `npm test`.
