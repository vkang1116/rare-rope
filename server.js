"use strict";
/* Rare Rope server: rooms, quick match, bots, and live rarity statistics.
   The server is the referee: clients only send typed text; the server decides
   what matches, who claimed it first, how hard it pulls, and where the rope is. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { CATS, tierOf, match, norm } = require("./data");

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const FAST = !!process.env.RR_FAST; // shortens every timer, used by test.js
const LIM = 40, N_PROMPTS = 6, MAX_PLAYERS = 12, K = 40;
const PROMPT_MS = FAST ? 3000 : 30000;
const T = {
  countdown: FAST ? 700 : 10000,   // public lobby: time from 2nd player to start
  alone: FAST ? 600 : 8000,        // lone player waits this long, then a bot joins
  aloneCountdown: FAST ? 300 : 3000,
  overStay: FAST ? 600 : 60000,    // how long a finished public room stays open
};
const BOT_NAMES = ["Bubbles", "Krill", "Finn", "Marlin", "Nemo", "Squid", "Pearl", "Coral Bot", "Kelp", "Barnacle"];
const clamp = v => Math.max(-LIM, Math.min(LIM, v));
const now = () => Date.now();
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- live rarity statistics (persisted) ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const STATS_FILE = path.join(DATA_DIR, "stats.json");
const UNMATCHED_FILE = path.join(DATA_DIR, "unmatched.json");
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return d; } }
/* Keyed by prompt text and answer name (not list position), so you can freely
   reorder, add or remove categories and answers without corrupting saved stats. */
let stats = readJson(STATS_FILE, {});        // { "Name a fruit": { players, hits: { "Apple": n } } }
let unmatched = readJson(UNMATCHED_FILE, {}); // { "Name a fruit": { "text": count } }
let dirty = false;
function saveAll() {
  if (!dirty) return;
  try {
    fs.writeFileSync(STATS_FILE + ".tmp", JSON.stringify(stats));
    fs.renameSync(STATS_FILE + ".tmp", STATS_FILE);
    fs.writeFileSync(UNMATCHED_FILE + ".tmp", JSON.stringify(unmatched));
    fs.renameSync(UNMATCHED_FILE + ".tmp", UNMATCHED_FILE);
    dirty = false;
  } catch (e) { log("save failed", e.message); }
}
setInterval(saveAll, 30000).unref();
/* Share = % of players who give an answer. Starts at the hand-made guess (worth K
   pretend players) and moves toward what real players actually do. */
function liveShare(ci, ei) {
  const e = CATS[ci].list[ei], s0 = e.share;
  const st = stats[CATS[ci].prompt];
  if (!st) return s0;
  return (s0 * K + 100 * (st.hits[e.name] || 0)) / (K + st.players);
}
function logUnmatched(ci, raw) {
  const t = norm(raw).slice(0, 40);
  if (t.length < 2) return;
  const u = (unmatched[CATS[ci].prompt] = unmatched[CATS[ci].prompt] || {});
  if (!(t in u) && Object.keys(u).length >= 3000) return; // cap memory/disk
  u[t] = (u[t] || 0) + 1;
  dirty = true;
}

/* ---------- rooms ---------- */
const rooms = new Map();
const ID = () => crypto.randomBytes(4).toString("hex");
function genCode() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (;;) {
    let c = ""; for (let i = 0; i < 4; i++) c += a[crypto.randomInt(a.length)];
    if (!rooms.has(c)) return c;
  }
}

class Room {
  constructor(code, isPublic) {
    this.code = code; this.pub = isPublic; this.ph = "lobby";
    this.players = new Map(); this.hostId = null;
    this.s = 0; this.o = []; this.pi = 0; this.cl = []; this.fd = []; this.evId = 0;
    this.endAt = 0; this.lv = "normal"; this.countdownAt = 0; this.aloneAt = 0; this.overAt = 0;
    this.lastSend = 0; this.changed = true;
  }
  humans() { return [...this.players.values()].filter(p => !p.bot); }
  count(tm) { return [...this.players.values()].filter(p => p.tm === tm).length; }
  add(ws, nm) {
    const p = { id: ID(), ws, nm, tm: this.count("L") <= this.count("R") ? "L" : "R", sc: 0, bot: false, lastAt: 0, subs: new Set() };
    this.players.set(p.id, p);
    if (!this.hostId || !this.players.has(this.hostId)) this.hostId = p.id;
    ws.pid = p.id; ws.room = this; this.changed = true;
    return p;
  }
  addBot(tm) {
    if (this.players.size >= MAX_PLAYERS) return;
    const used = [...this.players.values()].map(p => p.nm);
    const nm = BOT_NAMES.find(n => !used.includes(n)) || "Bot" + ID().slice(0, 2);
    const p = { id: "b" + ID(), ws: null, nm, tm, sc: 0, bot: true, next: 0, lastAt: 0, subs: new Set() };
    this.players.set(p.id, p); this.changed = true;
  }
  remove(id) {
    const p = this.players.get(id); if (!p) return;
    this.players.delete(id); this.changed = true;
    if (this.hostId === id) { const h = this.humans()[0]; this.hostId = h ? h.id : null; }
    if (!this.humans().length) { rooms.delete(this.code); return; }
    if (this.ph === "lobby" && this.humans().length < 2) this.countdownAt = 0;
  }
  start() {
    if (this.ph !== "lobby") return false;
    if (this.pub) { // fairness: even out the teams with bots
      while (this.players.size < MAX_PLAYERS && this.count("L") !== this.count("R"))
        this.addBot(this.count("L") < this.count("R") ? "L" : "R");
    }
    if (!this.count("L")) this.addBot("L");
    if (!this.count("R")) this.addBot("R");
    this.o = [...CATS.keys()].sort(() => Math.random() - 0.5).slice(0, N_PROMPTS);
    this.ph = "play"; this.s = 0; this.pi = 0; this.cl = []; this.fd = [];
    for (const p of this.players.values()) { p.sc = 0; p.subs.clear(); p.next = now() + 2500 + Math.random() * 2500; }
    this.endAt = now() + PROMPT_MS; this.countdownAt = 0; this.aloneAt = 0; this.changed = true;
    return true;
  }
  commitPrompt() { // feed real answers into the rarity statistics
    const ci = this.o[this.pi]; if (ci === undefined) return;
    for (const p of this.players.values()) {
      if (!p.bot && p.subs.size) {
        const st = (stats[CATS[ci].prompt] = stats[CATS[ci].prompt] || { players: 0, hits: {} });
        st.players++;
        for (const ei of p.subs) { const nm = CATS[ci].list[ei].name; st.hits[nm] = (st.hits[nm] || 0) + 1; }
        dirty = true;
      }
      p.subs.clear();
    }
  }
  finish() {
    if (this.ph !== "play") return;
    this.commitPrompt(); this.ph = "over"; this.overAt = now(); this.changed = true;
  }
  nextPrompt() {
    this.commitPrompt(); this.pi++;
    if (this.pi >= N_PROMPTS) { this.ph = "over"; this.overAt = now(); }
    else { this.cl = []; this.endAt = now() + PROMPT_MS; }
    this.changed = true;
  }
  reset() { // back to the lobby
    this.ph = "lobby"; this.s = 0; this.o = []; this.pi = 0; this.cl = []; this.fd = [];
    for (const [id, p] of this.players) if (p.bot && !this.pub) continue; else if (p.bot) this.players.delete(id);
    for (const p of this.players.values()) p.sc = 0;
    this.changed = true;
  }
  claim(p, ei) {
    const ci = this.o[this.pi], entry = CATS[ci].list[ei];
    p.subs.add(ei);
    const share = liveShare(ci, ei), tier = tierOf(share);
    const taken = this.cl.some(c => c.e === ei);
    let pull = 0;
    if (!taken) {
      pull = tier.pull;
      this.cl.push({ e: ei, n: entry.name, tm: p.tm, p: pull });
      this.s = clamp(this.s + (p.tm === "L" ? pull : -pull));
      p.sc += pull;
    }
    this.fd.unshift({ id: ++this.evId, nm: p.nm, name: entry.name, p: pull, tm: p.tm });
    if (this.fd.length > 6) this.fd.length = 6;
    this.changed = true;
    if (Math.abs(this.s) >= LIM) this.finish();
    return { taken, pull, tier: tier.name, name: entry.name };
  }
  answer(p, text) {
    if (this.ph !== "play") return null;
    const t = now(); if (t - p.lastAt < 250) return null; p.lastAt = t;
    const ci = this.o[this.pi];
    const ei = match(CATS[ci], text);
    if (ei < 0) { logUnmatched(ci, text); return { nomatch: true }; }
    if (this.cl.some(c => c.e === ei)) { p.subs.add(ei); return { taken: true, pull: 0, name: CATS[ci].list[ei].name, tier: tierOf(liveShare(ci, ei)).name }; }
    return this.claim(p, ei);
  }
  botStep() {
    const ci = this.o[this.pi], cat = CATS[ci], t = now();
    const gap = { easy: [4000, 3500], normal: [2500, 2500], hard: [1500, 2000] }[this.lv];
    const k = { easy: 1, normal: 0.55, hard: 0.25 }[this.lv];
    for (const p of this.players.values()) {
      if (!p.bot || t < p.next) continue;
      p.next = t + (gap[0] + Math.random() * gap[1]) / (FAST ? 5 : 1);
      const opts = cat.list.map((e, i) => i).filter(i => !this.cl.some(c => c.e === i));
      if (!opts.length || Math.random() < 0.08) continue;
      const w = opts.map(i => Math.pow(Math.max(liveShare(ci, i), 0.01), k));
      let r = Math.random() * w.reduce((a, b) => a + b, 0), pick = opts[0];
      for (let i = 0; i < w.length; i++) { r -= w[i]; if (r <= 0) { pick = opts[i]; break; } }
      this.claim(p, pick);
      if (this.ph !== "play") return;
    }
  }
  tick() {
    const t = now();
    if (this.ph === "lobby") {
      const h = this.humans().length;
      if (this.pub) {
        if (h >= 2 && !this.countdownAt) this.countdownAt = t + T.countdown;
        if (h === 1 && !this.aloneAt) this.aloneAt = t + T.alone;
        if (h === 1 && this.aloneAt && t >= this.aloneAt && !this.countdownAt) {
          const me = this.humans()[0];
          this.addBot(me.tm === "L" ? "R" : "L"); this.countdownAt = t + T.aloneCountdown;
        }
        if (this.countdownAt && t >= this.countdownAt) this.start();
      }
    } else if (this.ph === "play") {
      if (t >= this.endAt) this.nextPrompt(); else this.botStep();
    } else if (this.ph === "over" && this.pub && t - this.overAt > T.overStay) {
      for (const p of this.humans()) send(p.ws, { t: "left", why: "Match over. Start a new one!" }), (p.ws.room = null);
      rooms.delete(this.code); return;
    }
    if (this.changed || t - this.lastSend >= 1000) this.broadcast();
  }
  snapshot(forId) {
    const t = now();
    return {
      t: "state", code: this.code, pub: this.pub, ph: this.ph, s: this.s, lim: LIM, np: N_PROMPTS, pi: this.pi,
      cat: this.ph === "play" ? CATS[this.o[this.pi]].prompt : null,
      tl: this.ph === "play" ? Math.max(0, this.endAt - t) : 0, pms: PROMPT_MS,
      cd: this.countdownAt ? Math.max(0, this.countdownAt - t) : null,
      cl: this.cl.map(c => [c.n, c.tm, c.p]),
      fd: this.fd.map(f => [f.id, f.nm, f.name, f.p, f.tm]),
      pl: [...this.players.values()].map(p => ({ id: p.id, nm: p.nm, tm: p.tm, sc: p.sc, bot: p.bot })),
      you: forId, host: this.hostId, lv: this.lv,
    };
  }
  broadcast() {
    this.lastSend = now(); this.changed = false;
    for (const p of this.players.values()) if (p.ws) send(p.ws, this.snapshot(p.id));
  }
}
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
setInterval(() => { for (const r of [...rooms.values()]) r.tick(); }, 250);

function findPublic() {
  for (const r of rooms.values()) if (r.pub && r.ph === "lobby" && r.players.size < MAX_PLAYERS && r.humans().length < MAX_PLAYERS - 2) return r;
  const r = new Room(genCode(), true); rooms.set(r.code, r); return r;
}

/* ---------- connections ---------- */
const clean = s => String(s || "").replace(/[\u0000-\u001f\u007f<>&"'`]/g, "").trim().slice(0, 12);
function leaveRoom(ws) {
  const r = ws.room; if (!r) return;
  r.remove(ws.pid); ws.room = null; ws.pid = null;
}
function onMessage(ws, m) {
  if (m.t === "hello") { ws.nm = clean(m.nm) || "Player" + Math.floor(10 + Math.random() * 90); return; }
  if (!ws.nm) return;
  const r = ws.room, p = r && r.players.get(ws.pid);
  switch (m.t) {
    case "quick": { if (r) leaveRoom(ws); if (rooms.size > 300) return; findPublic().add(ws, ws.nm); } break;
    case "create": if (!r && rooms.size < 300) { const room = new Room(genCode(), false); rooms.set(room.code, room); room.add(ws, ws.nm); } break;
    case "join": {
      if (r) break;
      const room = rooms.get(String(m.code || "").toUpperCase().slice(0, 4));
      if (!room) return send(ws, { t: "err", msg: "No room with that code." });
      if (room.pub) return send(ws, { t: "err", msg: "That room isn't private." });
      if (room.players.size >= MAX_PLAYERS) return send(ws, { t: "err", msg: "That room is full." });
      room.add(ws, ws.nm); break;
    }
    case "leave": leaveRoom(ws); send(ws, { t: "left" }); break;
    case "team": if (p && r.ph === "lobby" && (m.tm === "L" || m.tm === "R")) { p.tm = m.tm; r.changed = true; } break;
    case "ans": if (p && typeof m.text === "string") { const res = r.answer(p, m.text.slice(0, 60)); if (res) send(ws, { t: "res", ...res }); } break;
    case "start": if (p && !r.pub && r.hostId === p.id) r.start(); break;
    case "again": if (p && !r.pub && r.hostId === p.id && r.ph === "over") r.reset(); break;
    case "bot": if (p && !r.pub && r.hostId === p.id && r.ph === "lobby") {
      if (m.add && (m.tm === "L" || m.tm === "R")) r.addBot(m.tm);
      else { const b = [...r.players.values()].filter(x => x.bot).pop(); if (b) { r.players.delete(b.id); r.changed = true; } }
    } break;
    case "lvl": if (p && !r.pub && r.hostId === p.id && ["easy", "normal", "hard"].includes(m.lv)) { r.lv = m.lv; r.changed = true; } break;
  }
}

const INDEX = path.join(__dirname, "public", "index.html");
const server = http.createServer((req, res) => {
  if (req.url === "/health") { res.writeHead(200); return res.end("ok"); }
  if (req.url === "/" || req.url.startsWith("/?")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    return fs.createReadStream(INDEX).pipe(res);
  }
  res.writeHead(404); res.end("not found");
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });
wss.on("connection", ws => {
  ws.nm = null; ws.room = null; ws.pid = null; ws.bucket = 30; ws.lastRefill = now();
  ws.on("message", data => {
    const t = now(); ws.bucket = Math.min(30, ws.bucket + (t - ws.lastRefill) / 50); ws.lastRefill = t; // ~20 msgs/s
    if (ws.bucket < 1) return; ws.bucket--;
    let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (m && typeof m === "object" && typeof m.t === "string") onMessage(ws, m);
  });
  ws.on("close", () => leaveRoom(ws));
  ws.on("error", () => {});
});
function shutdown() { saveAll(); process.exit(0); }
process.on("SIGINT", shutdown); process.on("SIGTERM", shutdown);
server.listen(PORT, () => log("Rare Rope listening on", PORT));
