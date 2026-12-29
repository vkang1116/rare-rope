"use strict";
/* End-to-end test: starts the server in fast mode and plays it with fake clients. */
const { spawn } = require("child_process");
const WebSocket = require("ws");
const fs = require("fs"), os = require("os"), path = require("path");
const assert = require("assert");
const PORT = 3100 + Math.floor(Math.random() * 500);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "rr-"));
const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT, RR_FAST: "1", DATA_DIR: DATA, RR_ADMIN_KEY: "test-key", RR_MAX_CONN_PER_IP: "16" }, stdio: ["ignore", "inherit", "inherit"] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
function client(name, dev) {
  const c = { st: null, res: [], errs: [], closed: null };
  c.ws = new WebSocket("ws://127.0.0.1:" + PORT);
  c.ready = new Promise(r => c.ws.on("open", () => { c.ws.send(JSON.stringify({ t: "hello", nm: name, dev })); r(); }));
  c.ws.on("message", d => { const m = JSON.parse(d); if (m.t === "state") c.st = m; else if (m.t === "res") c.res.push(m); else if (m.t === "err") c.errs.push(m); });
  c.ws.on("close", code => (c.closed = code)); c.ws.on("error", () => {});
  c.send = o => c.ws.send(JSON.stringify(o));
  return c;
}
async function until(fn, ms = 5000, what = "condition") { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await sleep(30); } throw new Error("timeout: " + what); }
(async () => {
  await sleep(600);
  const { CATS } = require("./data");
  let ok = 0; const pass = m => { ok++; console.log("  ok -", m); };

  // 1. static page + health
  const get = u => new Promise((res, rej) => require("http").get("http://127.0.0.1:" + PORT + u, r => { let b = ""; r.on("data", d => b += d); r.on("end", () => res(b)); }).on("error", rej));
  const html = await get("/");
  assert(html.includes("Rare")); pass("serves the game page");
  assert(html.includes('og:image" content="http://127.0.0.1:' + PORT + '/og.png') && !html.includes("%ORIGIN%") && html.includes("application/ld+json")); pass("page has a full link-preview image and search info");
  const raw = u => new Promise((res, rej) => require("http").get("http://127.0.0.1:" + PORT + u, r => { const b = []; r.on("data", d => b.push(d)); r.on("end", () => res({ code: r.statusCode, type: r.headers["content-type"], body: Buffer.concat(b) })); }).on("error", rej));
  const og = await raw("/og.png"), man = await raw("/manifest.webmanifest"), robots = await raw("/robots.txt"), map = await raw("/sitemap.xml");
  assert(og.code === 200 && og.type === "image/png" && og.body.length > 1000 && JSON.parse(man.body).icons.length === 2);
  assert(/Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/.test(robots.body) && map.body.toString().includes("<loc>")); pass("share image, app manifest, robots.txt and sitemap are served");
  const home = JSON.parse(await get("/api/home"));
  assert(home.pulls.length === 5 && /^\d{4}-\d\d-\d\d$/.test(home.day) && typeof home.online === "number" && home.no >= 1); pass("home info gives pull values, today's date and players online");

  // daily challenge: started now, it plays in the background while the quick match runs
  const d = client("Daisy"), d2 = client("Dex"); await d.ready; await d2.ready;
  d.send({ t: "daily" }); d2.send({ t: "daily" });
  await until(() => d.st && d.st.ph === "break" && d.st.pi === -1, 2000, "get ready");
  d.send({ t: "ans", text: "apple" }); await until(() => d.res.length, 2000, "early");
  assert(d.res.shift().early); pass("matches open with a get-ready countdown; answers sent during it are refused");
  await until(() => d.st && d.st.ph === "play" && d2.st && d2.st.ph === "play", 2000, "daily start");
  assert(d.st.daily && d.st.pl.length === 1 && d.st.code !== d2.st.code); pass("daily challenge is a solo run with no bots");
  assert.strictEqual(d.st.cat, d2.st.cat); pass("everyone gets the same daily categories");
  const dcat = CATS.find(c => c.prompt === d.st.cat), drare = dcat.list.find(e => e.share < 0.8);
  d.send({ t: "ans", text: drare.name }); await until(() => d.res.length, 2000, "daily result");
  assert(d.res[0].pull >= 4); await sleep(300);
  d.send({ t: "ans", text: drare.name }); await until(() => d.res.length > 1, 2000, "daily repeat");
  assert(d.res[1].taken && d.res[1].pull === 0); pass("daily scores rare answers, and repeating one scores nothing");

  // 2. quick match: two strangers end up in the same public room and a match auto-starts
  const a = client("Ann"), b = client("Ben"); await a.ready; await b.ready;
  a.send({ t: "quick" }); b.send({ t: "quick" });
  await until(() => a.st && b.st, 3000, "states");
  assert.strictEqual(a.st.code, b.st.code); pass("quick match puts players in one room");
  await until(() => a.st.ph === "play", 5000, "auto start");
  assert.notStrictEqual(a.st.pl.find(p => p.id === a.st.you).tm, b.st.pl.find(p => p.id === b.st.you).tm); pass("teams are balanced");
  assert(a.st.cat && a.st.tl > 0); pass("match auto-starts with a category and timer");

  // 3. answering: server-side matching, claims, taken, unknown answers
  const cat = CATS.find(c => c.prompt === a.st.cat);
  const rare = cat.list.find(e => e.share < 0.8), common = cat.list[0];
  a.send({ t: "ans", text: rare.name.toLowerCase() });
  await until(() => a.res.length, 2000, "result");
  assert(a.res[0].pull >= 4 && !a.res[0].taken); pass("rare answer pulls hard: +" + a.res[0].pull + " (" + a.res[0].tier + ")");
  await sleep(300);
  b.send({ t: "ans", text: rare.name });
  await until(() => b.res.length, 2000, "taken result");
  assert(b.res[0].taken && b.res[0].pull === 0); pass("same answer from the other team is 'taken'");
  const before = a.st.s;
  await sleep(300);
  a.send({ t: "ans", text: "zzzxqv not a real answer" });
  await until(() => a.res.length > 1, 2000, "nomatch");
  assert(a.res[1].nomatch); pass("unknown answers are rejected");
  await sleep(300);
  a.send({ t: "ans", text: common.name });
  await until(() => a.res.length > 2 && a.res[2].pull === 1, 2000, "common");
  pass("common answer pulls +1");
  await until(() => a.st.cl.some(c => c[0] === rare.name), 2000, "claim in state");
  const myTeam = a.st.pl.find(p => p.id === a.st.you).tm;
  assert(myTeam === "L" ? a.st.s > 0 || a.st.pl.some(p => p.bot) : a.st.s < 0 || a.st.pl.some(p => p.bot)); pass("rope state updates for everyone (rope=" + a.st.s + ")");
  assert(a.st.cl.find(c => c[0] === rare.name)[3]); pass("claimed answers carry their rarity tier");

  // break between categories: shows the round result, and late answers are not judged against the next category
  await until(() => a.st.ph === "break", 5000, "break");
  assert(a.st.rev && a.st.rev.cat === cat.prompt && a.st.rev.missed.length > 0 && a.st.rev.pts); pass("break shows the round result and rare answers nobody found");
  assert(a.st.mr >= a.res[0].pull + 1); pass("break shows each player their own points for the round (+" + a.st.mr + ")");
  const nres = a.res.length; a.send({ t: "ans", text: common.name });
  await until(() => a.res.length > nres, 2000, "late"); assert(a.res[nres].late); pass("answers sent during the break are ignored, not judged against the next category");
  await until(() => a.st.ph === "play" && a.st.pi === 1, 3000, "next prompt"); pass("next category starts after the break");

  // 4. match ends after the prompts, stats get recorded
  await until(() => a.st.ph === "over", 40000, "match end");
  pass("match finishes (" + a.st.np + " prompts)");
  assert(a.st.best && a.st.best.name && a.st.best.tier); pass("end screen names the rarest pull (" + a.st.best.name + ", " + a.st.best.tier + ")");
  await sleep(200);
  const bal = JSON.parse(await get("/api/balance"));
  assert(bal.matches >= 1 && Object.values(bal.tiers).some(t => t.points > 0)); pass("balance report counts where points came from");
  await until(() => d.st.ph === "over" && d.st.result, 20000, "daily end");
  assert(d.st.result.score >= 4 && d.st.result.rank >= 1 && d.st.board.some(e => e.nm === "Daisy")); pass("daily ends with a score, a rank and today's leaderboard (#" + d.st.result.rank + ")");
  const gr = d.st.result.grid; assert(d.st.result.no === home.no && gr.length === 6 && gr[0].length === 1 && gr[0][0] >= 2); pass("daily result has the puzzle number and a share grid of answer rarities");
  assert(d.st.result.pct === null); pass("daily percentile stays hidden until enough people have played");
  const home2 = JSON.parse(await get("/api/home"));
  assert(home2.top.some(e => e.nm === "Daisy")); pass("home page shows the daily leaderboard"); d.ws.close(); d2.ws.close();

  // 5. private room: create, join by code, host-only controls, bots, start
  const h = client("Host"), g = client("Guest"); await h.ready; await g.ready;
  h.send({ t: "create" }); await until(() => h.st, 2000, "create");
  const code = h.st.code; assert(/^[A-Z2-9]{4}$/.test(code)); pass("private room code " + code);
  g.send({ t: "join", code: "ZZZZ" }); await until(() => g.errs.length, 2000, "bad join"); pass("bad code gives an error");
  g.send({ t: "join", code }); await until(() => g.st && g.st.pl.length === 2, 2000, "guest joined");
  g.send({ t: "start" }); await sleep(300); assert.strictEqual(h.st.ph, "lobby"); pass("only the host can start");
  assert(h.st.packs && h.st.packs.food && h.st.pack === "mixed"); g.send({ t: "pack", pack: "food" }); await sleep(200); assert.strictEqual(h.st.pack, "mixed");
  h.send({ t: "pack", pack: "nope" }); h.send({ t: "pack", pack: "animals" }); await until(() => g.st.pack === "animals", 2000, "pack"); pass("only the host picks a category pack");
  h.send({ t: "bot", add: true, tm: "L" }); await until(() => h.st.pl.length === 3, 2000, "bot"); pass("host can add a bot");
  h.send({ t: "start" }); await until(() => g.st.ph === "play", 2000, "start"); pass("host starts the match for everyone");
  assert.strictEqual(CATS.find(c => c.prompt === g.st.cat).pack, "animals"); pass("the match uses the chosen pack's categories");
  // reconnect: the guest's connection drops mid-match and comes back
  const seat = { code: g.st.code, pid: g.st.you, key: g.st.rk };
  g.ws.close(); await until(() => h.st.pl.some(p => p.id === seat.pid && p.off), 2000, "marked offline"); pass("dropped player keeps their seat for a while");
  const bad = client("Bad"); await bad.ready; bad.send({ t: "resume", ...seat, key: "wrong" });
  await until(() => bad.errs.length, 2000, "bad resume"); assert(!bad.st); pass("rejoining with the wrong key is refused"); bad.ws.close();
  const g2 = client("Guest"); await g2.ready; g2.send({ t: "resume", ...seat });
  await until(() => g2.st && g2.st.you === seat.pid && g2.st.ph === "play", 2000, "resume");
  assert(!g2.st.pl.find(p => p.id === seat.pid).off); pass("dropped player rejoins the same seat mid-match");
  h.ws.close(); await until(() => g2.st.host === g2.st.you && !g2.st.pl.some(p => p.nm === "Host"), 4000, "host migrates");
  pass("host who doesn't come back is replaced by the guest");
  g2.ws.close();

  // 6. solo player gets a bot opponent in quick match
  const s = client("Solo"); await s.ready; s.send({ t: "quick" });
  await until(() => s.st && s.st.ph === "play" && s.st.pl.some(p => p.bot), 5000, "solo bot");
  pass("lone player gets a bot opponent and a match"); s.ws.close(); a.ws.close(); b.ws.close();

  // daily: only the first run per device each day is ranked
  const dv = client("Devi", "abcdef0123456789abcd"); await dv.ready;
  dv.send({ t: "daily" }); await until(() => dv.st && dv.st.ph === "play", 2000, "daily 1");
  assert.strictEqual(dv.st.ranked, true); const code1 = dv.st.code;
  dv.send({ t: "daily" }); await until(() => dv.st.code !== code1 && dv.st.ph === "play", 2000, "daily 2");
  assert.strictEqual(dv.st.ranked, false); pass("second daily run from the same device is a practice run"); dv.ws.close();

  // owner-only list of unknown answers
  assert.strictEqual(await get("/api/unmatched?key=wrong"), "not found");
  assert(JSON.parse(await get("/api/unmatched?key=test-key"))[cat.prompt].some(e => e[0].includes("zzzxqv"))); pass("unknown answers can be downloaded with the admin key only");

  // name filter
  const rude = client("Sh1tHead"), ok2 = client("Dickens"); await rude.ready; await ok2.ready;
  rude.send({ t: "create" }); ok2.send({ t: "create" });
  await until(() => rude.st && ok2.st, 2000, "named rooms");
  assert(/^Player\d\d$/.test(rude.st.pl[0].nm) && ok2.st.pl[0].nm === "Dickens"); pass("offensive names are replaced, normal names are kept");
  rude.ws.close(); ok2.ws.close();

  // 7. abuse: oversized + garbage messages don't crash the server
  const x = client("X"); await x.ready; x.ws.send("not json"); x.ws.send(JSON.stringify({ t: "ans", text: 5 })); x.ws.send(JSON.stringify([1])); await sleep(200);
  assert(srv.exitCode === null); pass("garbage input doesn't crash the server"); x.ws.close();

  // per-IP connection limit
  const many = []; for (let i = 0; i < 20; i++) many.push(client("M" + i));
  await sleep(500);
  const refused = many.filter(c => c.closed === 1008).length;
  assert(refused >= 4 && srv.exitCode === null); pass("too many connections from one network are refused (" + refused + " of 20)");
  many.forEach(c => c.ws.close()); await sleep(200);
  const after = client("Later"); await after.ready; assert(after.closed === null); pass("connections are accepted again once others close"); after.ws.close();

  // 8. statistics persisted
  srv.kill("SIGTERM"); await sleep(500);
  const stats = JSON.parse(fs.readFileSync(path.join(DATA, "stats.json"), "utf8")), un = JSON.parse(fs.readFileSync(path.join(DATA, "unmatched.json"), "utf8"));
  assert(stats[cat.prompt] && stats[cat.prompt].players >= 1 && stats[cat.prompt].hits[rare.name] >= 1); pass("rarity stats saved for real answers");
  assert(JSON.stringify(un).includes("zzzxqv")); pass("unmatched answers are logged for expanding the lists");
  console.log("\nAll " + ok + " checks passed."); process.exit(0);
})().catch(e => { console.error("\nFAILED:", e.message); srv.kill(); process.exit(1); });
