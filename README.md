# Rare Rope

Real-time team tug-of-war trivia. Two teams type answers to the same category at once.
Every accepted answer pulls the rope immediately: the rarer the answer, the harder the pull.
The first player to claim an answer owns it for that category, so repeats pull nothing.

## Run it on your computer (2 minutes)

1. Install Node.js 18 or newer from nodejs.org.
2. In this folder, run:  `npm install`  then  `npm start`
3. Open http://localhost:3000 in two browser tabs. Click "Quick match" in both.
   A lone player is given a bot after about 8 seconds.

Run `npm test` to play a full automated match against the server (20 checks).

## Put it on the internet

This is a normal Node web service, so any host that runs Node works. Render.com is the simplest:

1. Put this folder in a GitHub repository.
2. On render.com: New > Web Service > pick the repository.
3. Build command: `npm install`   Start command: `npm start`
4. Open the URL Render gives you. WebSockets work with no extra setup.

Free tiers sleep when idle and may erase files on restart. That is fine for testing, but
`data/stats.json` (learned rarity) would be lost. For a real launch, add a persistent disk and
set `DATA_DIR` to its path, or move the stats into a database.

## How it works

- `server.js`: the referee. Rooms, quick match, bots, claims, scoring, rope. Clients only send
  typed text, so nobody can cheat by editing the page.
- `categories.txt`: all categories and answers (72 categories, about 2,200 answers). A plain text file: one category per line, `Answer=share` separated by `;`, aliases with `/`. Add answers here, then run `npm run check`.
- `data.js`: loads that file and does the answer matching (typos, plurals).
- `check.js`: `npm run check` finds mistakes in the lists: duplicate answers, missing shares, categories with too few rare answers.
- `public/index.html`: the whole client.
- `data/stats.json`: rarity learned from real players. Each answer's share starts at the
  hand-made guess and moves toward how often real players give it.
- `data/unmatched.json`: what players typed that wasn't on a list. Read it often: the common
  entries are answers to add to `data.js`.

## Rules you can tune (top of server.js)

`LIM` rope length to win (40), `N_PROMPTS` categories per match (6), `PROMPT_MS` time per
category (30s), `MAX_PLAYERS` per room (12). Pull values per rarity tier are in `data.js` (the `TIERS` list).

## Next steps

1. Playtest with real people and watch whether players guess obscure answers or race for common ones.
2. Grow the answer lists from `unmatched.json`. Stats are saved by category name and answer name, so you can safely edit and reorder `categories.txt` any time.
3. Add accounts or nicknames with reconnect, and a daily challenge for retention.
4. Moderation: a name filter, report button, and rate limits per IP.
5. Money: cosmetics (rope and avatar skins), themed category packs, optional ads between matches.
