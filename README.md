# Rare Rope

Real-time team tug-of-war trivia. Two teams type answers to the same category at once.
Every accepted answer pulls the rope immediately: the rarer the answer, the harder the pull.
The first player to claim an answer owns it for that category, so repeats pull nothing.

## Run it on your computer (2 minutes)

1. Install Node.js 18 or newer from nodejs.org.
2. In this folder, run:  `npm install`  then  `npm start`
3. Open http://localhost:3000 in two browser tabs. Click "Quick match" in both.
   A lone player is given a bot after about 8 seconds.

Run `npm test` to play full automated matches against the server (48 checks).

## Put it on the internet

This is a normal Node web service, so any host that runs Node works. Render.com is the simplest:

1. Put this folder in a GitHub repository.
2. On render.com: New > Web Service > pick the repository.
3. Build command: `npm install`   Start command: `npm start`
4. Open the URL Render gives you. WebSockets work with no extra setup.

Free tiers sleep when idle and may erase files on restart. That is fine for testing, but
`data/stats.json` (learned rarity) would be lost. For a real launch, add a persistent disk and
set `DATA_DIR` to its path, or move the stats into a database.

## Getting players

Built-in features that help the game spread:
- **Daily challenge** with a number, a day streak and a "Share my grid" button that posts colored squares (one row per category, one square per answer, colored by rarity).
- **Challenge links**: the shared grid includes a link that shows the friend your score as a target, and tells them at the end whether they beat it.
- **Invite links** and **category packs** (Food, Animals, Science, World, Games and arts, Everyday) for private rooms: good for classrooms, parties and team calls.
- **Link previews**: sharing the URL shows a picture card (`public/og.png`).
- **Search engines**: a "How to play" section, `robots.txt`, `sitemap.xml` and structured data. You can submit the site to Google Search Console to get indexed faster.
- **Add to home screen**: the game installs like an app on phones.

If you move to your own domain, set `RR_PUBLIC_URL` (for example `https://rarerope.com`) so previews and the sitemap point there.

## How it works

- `server.js`: the referee. Rooms, quick match, bots, claims, scoring, rope. Clients only send
  typed text, so nobody can cheat by editing the page.
- `categories.txt`: all categories and answers (122 categories, about 4,100 answers). A plain text file: one category per line, `Answer=share` separated by `;`, aliases with `/`. Add answers here, then run `npm run check`.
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

Two of these can be changed on the host without touching code, as environment variables
(on Render: the service > Environment): `RR_LIM=40` and `RR_PULLS=1,2,4,6,9` (Common, Uncommon,
Rare, Epic, Legendary). After a playtest, open `/api/balance` on the site to see how many points
came from each rarity tier; it resets when the server restarts.

## Owner tools

Set `RR_ADMIN_KEY` to a long random word in Render (Environment). Then open
`https://rare-rope.onrender.com/api/unmatched?key=THAT_WORD` to see what players typed that wasn't on
the lists, most common first. Do this before a redeploy, which erases it, and add the good ones to
`categories.txt`.

## Modes

- Quick match: public room, bots even out the teams.
- Private room: share a 4-letter code; the host adds bots and starts.
- Daily challenge: a solo run with the same 6 categories for everyone that day, and a top-10
  leaderboard. The first run on each device counts; later runs that day are practice.

If a player's connection drops during a match, their seat is kept for 30 seconds and the page
rejoins by itself (reloading the page works too).

## Automatic deploys

`.github/workflows/test-and-deploy.yml` runs the checks on every push. To make pushes to `main`
deploy by themselves: in Render open the service > Settings > Deploy Hook and copy the URL; in
GitHub open the repo > Settings > Secrets and variables > Actions > New repository secret, name it
`RENDER_DEPLOY_HOOK_URL` and paste the URL. Treat that URL like a password.

## Next steps

1. Playtest with real people, then read `/api/balance` to see whether rare answers are worth chasing.
2. Grow the answer lists from `unmatched.json`. Stats are saved by category name and answer name, so you can safely edit and reorder `categories.txt` any time.
3. Save stats and daily leaderboards somewhere permanent (a database), since free hosts erase files.
4. Moderation: a name filter, report button, and rate limits per IP.
5. Money: cosmetics (rope and avatar skins), themed category packs, optional ads between matches.
