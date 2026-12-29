"use strict";
/* Rare Rope server: rooms, quick match, bots, daily challenge and live rarity statistics.
   The server is the referee: clients only send typed text; the server decides
   what matches, who claimed it first, how hard it pulls, and where the rope is. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { CATS, TIERS, PACKS, tierOf, match, norm } = require("./data");

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const FAST = !!process.env.RR_FAST; // shortens every timer, used by test.js
/* Tuning without editing code: set RR_LIM on the host (rope steps to win). Pulls: RR_PULLS in data.js. */
const LIM = Math.max(5, Math.min(200, Math.round(+process.env.RR_LIM) || 40));
const N_PROMPTS = 6, MAX_PLAYERS = 12, K = 40;
const PROMPT_MS = FAST ? 3000 : 30000;
const READY_MS = FAST ? 300 : 3000; // "get ready" countdown before the first category
const BREAK_MS = FAST ? 500 : 5000; // pause between categories: shows the round result and the answers nobody found
const T = {
  countdown: FAST ? 700 : 10000,   // public lobby: time from 2nd player to start
  alone: FAST ? 600 : 8000,        // lone player waits this long, then a bot joins
  aloneCountdown: FAST ? 300 : 3000,
  overStay: FAST ? 600 : 60000,    // how long a finished public room stays open
  reconnect: FAST ? 1000 : 30000,  // a player who drops mid-match keeps their seat this long
};
const BOT_NAMES = ["Bubbles", "Krill", "Finn", "Marlin", "Nemo", "Squid", "Pearl", "Coral Bot", "Kelp", "Barnacle"];
const clamp = v => Math.max(-LIM, Math.min(LIM, v));
const now = () => Date.now();
const today = () => new Date().toISOString().slice(0, 10); // daily challenge day, in UTC
const DAILY_EPOCH = Date.UTC(2026, 11, 16); // daily #1 was 2026-12-16
const dailyNo = day => 1 + Math.round((Date.parse(day + "T00:00:00Z") - DAILY_EPOCH) / 86400000);
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- live rarity statistics (persisted) ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const STATS_FILE = path.join(DATA_DIR, "stats.json");
const UNMATCHED_FILE = path.join(DATA_DIR, "unmatched.json");
const DAILY_FILE = path.join(DATA_DIR, "daily.json");
const DEVICES_FILE = path.join(DATA_DIR, "daily-devices.json");
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return d; } }
/* Keyed by prompt text and answer name (not list position), so you can freely
   reorder, add or remove categories and answers without corrupting saved stats. */
let stats = readJson(STATS_FILE, {});        // { "Name a fruit": { players, hits: { "Apple": n } } }
let unmatched = readJson(UNMATCHED_FILE, {}); // { "Name a fruit": { "text": count } }
let daily = readJson(DAILY_FILE, {});         // { "2026-12-16": [ { nm, sc } ] } best score per name
let dailyDevices = readJson(DEVICES_FILE, {}); // { "2026-12-16": [ deviceId ] } devices that already used today's ranked run
let dirty = false;
function writeJson(f, obj) { fs.writeFileSync(f + ".tmp", JSON.stringify(obj)); fs.renameSync(f + ".tmp", f); }
function saveAll() {
  if (!dirty) return;
  try {
    writeJson(STATS_FILE, stats); writeJson(UNMATCHED_FILE, unmatched); writeJson(DAILY_FILE, daily); writeJson(DEVICES_FILE, dailyDevices);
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

/* ---------- balance report: where the points come from in real matches ----------
   Humans only, quick match and private rooms (not the daily). Read it at /api/balance
   after a playtest to decide whether to change RR_PULLS or RR_LIM. Resets on restart. */
const balance = { since: new Date().toISOString(), matches: 0, ropeWins: 0, tiers: {}, taken: 0 };
TIERS.forEach(t => (balance.tiers[t.name] = { answers: 0, points: 0 }));

/* ---------- daily challenge: same categories for everyone on a given UTC day ---------- */
function dailyPrompts(day) {
  const h = crypto.createHash("sha256").update("rare-rope-daily:" + day).digest();
  let seed = h.readUInt32LE(0);
  const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const idx = [...CATS.keys()];
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx.slice(0, N_PROMPTS);
}
/* One ranked daily run per device per day: the first run started counts, later ones are practice.
   The device id is a random id the browser keeps; clearing it gets a new one, so this is a nudge, not security. */
function claimDailyRun(day, dev) {
  if (!dev) return true;
  const list = (dailyDevices[day] = dailyDevices[day] || []);
  if (list.includes(dev)) return false;
  if (list.length < 100000) list.push(dev);
  dirty = true; return true;
}
/* Share of today's other ranked players this score beats (0-100), or null until there are 5 others to compare with. */
function dailyPct(day, nm, sc) {
  const others = (daily[day] || []).filter(e => e.nm.toLowerCase() !== String(nm).toLowerCase());
  if (others.length < 5 || sc <= 0) return null;
  return Math.round(100 * others.filter(e => e.sc < sc).length / others.length);
}
function dailyTop(day, n = 10) { return (daily[day] || []).slice(0, n); }
function recordDaily(day, nm, sc) {
  const list = (daily[day] = daily[day] || []);
  const key = nm.toLowerCase(), old = list.find(e => e.nm.toLowerCase() === key);
  if (old) { if (sc > old.sc) old.sc = sc; } else list.push({ nm, sc });
  list.sort((a, b) => b.sc - a.sc);
  if (list.length > 500) list.length = 500;
  for (const d of Object.keys(daily)) if (d < day && Object.keys(daily).length > 3) delete daily[d]; // keep a few days
  for (const d of Object.keys(dailyDevices)) if (d < day) delete dailyDevices[d];
  dirty = true;
  return 1 + list.findIndex(e => e.nm.toLowerCase() === key);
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
  constructor(code, isPublic, isDaily) {
    this.code = code; this.pub = isPublic; this.daily = !!isDaily; this.day = null; this.ph = "lobby";
    this.players = new Map(); this.hostId = null;
    this.s = 0; this.o = []; this.pi = 0; this.cl = []; this.fd = []; this.evId = 0; this.tally = {};
    this.endAt = 0; this.lv = "normal"; this.countdownAt = 0; this.aloneAt = 0; this.overAt = 0;
    this.lastSend = 0; this.changed = true; this.result = null; this.ranked = true; this.pack = "mixed"; this.rev = null; this.breakUntil = 0; this.best = null;
  }
  humans() { return [...this.players.values()].filter(p => !p.bot); }
  count(tm) { return [...this.players.values()].filter(p => p.tm === tm).length; }
  add(ws, nm) {
    const p = { id: ID(), key: crypto.randomBytes(12).toString("hex"), ws, nm, tm: this.count("L") <= this.count("R") ? "L" : "R",
      sc: 0, bot: false, lastAt: 0, goneAt: 0, subs: new Set() };
    this.players.set(p.id, p);
    if (!this.hostId || !this.players.has(this.hostId)) this.hostId = p.id;
    ws.pid = p.id; ws.room = this; this.changed = true;
    return p;
  }
  addBot(tm) {
    if (this.players.size >= MAX_PLAYERS) return;
    const used = [...this.players.values()].map(p => p.nm);
    const nm = BOT_NAMES.find(n => !used.includes(n)) || "Bot" + ID().slice(0, 2);
    const p = { id: "b" + ID(), ws: null, nm, tm, sc: 0, bot: true, next: 0, lastAt: 0, goneAt: 0, subs: new Set() };
    this.players.set(p.id, p); this.changed = true;
  }
  remove(id) {
    const p = this.players.get(id); if (!p) return;
    this.players.delete(id); this.changed = true;
    if (this.hostId === id) { const h = this.humans().find(x => !x.goneAt) || this.humans()[0]; this.hostId = h ? h.id : null; }
    if (!this.humans().length) { rooms.delete(this.code); return; }
    if (this.ph === "lobby" && this.humans().length < 2) this.countdownAt = 0;
  }
  start() {
    if (this.ph !== "lobby") return false;
    if (this.daily) {
      this.day = today(); this.o = dailyPrompts(this.day);
    } else {
      if (this.pub) { // fairness: even out the teams with bots
        while (this.players.size < MAX_PLAYERS && this.count("L") !== this.count("R"))
          this.addBot(this.count("L") < this.count("R") ? "L" : "R");
      }
      if (!this.count("L")) this.addBot("L");
      if (!this.count("R")) this.addBot("R");
      // private rooms can pick a category pack; everything else plays all categories
      const pool = [...CATS.keys()].filter(i => this.pack === "mixed" || CATS[i].pack === this.pack);
      this.o = shuffle(pool.length >= N_PROMPTS ? pool : [...CATS.keys()]).slice(0, N_PROMPTS);
    }
    // starts with a short "get ready" break (pi = -1, no round result); nextPrompt() then opens category 1
    this.ph = "break"; this.breakUntil = now() + READY_MS; this.s = 0; this.pi = -1; this.cl = []; this.fd = []; this.tally = {}; this.result = null; this.rev = null; this.best = null;
    for (const p of this.players.values()) { p.sc = 0; p.rsc = 0; p.hist = []; p.subs.clear(); }
    this.countdownAt = 0; this.aloneAt = 0; this.changed = true;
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
  gameOver() { // runs once when a match ends, however it ends
    this.ph = "over"; this.overAt = now(); this.changed = true;
    if (this.daily) {
      const me = this.humans()[0];
      if (me) this.result = { rank: me.sc > 0 && this.ranked ? recordDaily(this.day, me.nm, me.sc) : 0, score: me.sc, ranked: this.ranked,
        no: dailyNo(this.day), grid: Array.from({ length: N_PROMPTS }, (_, i) => ((me.hist || [])[i] || []).slice(0, 12)), pct: dailyPct(this.day, me.nm, me.sc) };
      log("daily", this.day, me ? me.nm : "?", "scored", me ? me.sc : 0, this.ranked ? "" : "(practice)");
      return;
    }
    const humans = this.humans().length, bots = this.players.size - humans;
    const win = this.s > 0 ? "Teal" : this.s < 0 ? "Coral" : "tie";
    balance.matches++; if (Math.abs(this.s) >= LIM) balance.ropeWins++;
    for (const [t, v] of Object.entries(this.tally)) {
      if (t === "taken") { balance.taken += v; continue; }
      balance.tiers[t].answers += v.n; balance.tiers[t].points += v.pts;
    }
    const tiers = Object.entries(this.tally).filter(([t]) => t !== "taken").map(([t, v]) => `${t} ${v.n}x=${v.pts}`).join(", ");
    log(`match ${this.code} (${this.pub ? "quick" : "private"}) ${humans} humans ${bots} bots: ${win} wins, rope ${this.s}/${LIM}, after ${this.pi + 1} prompts | human pulls: ${tiers || "none"} | taken ${this.tally.taken || 0}`);
  }
  finish() {
    if (this.ph !== "play" && this.ph !== "break") return;
    this.commitPrompt(); this.gameOver();
  }
  endPrompt() { // time is up: show what happened this round, then a short break
    const ci = this.o[this.pi], cat = CATS[ci], got = new Set(this.cl.map(c => c.e));
    const pts = { L: 0, R: 0 }; for (const c of this.cl) pts[c.tm] += c.p;
    const missed = cat.list.map((e, i) => ({ i, sh: liveShare(ci, i) })).filter(x => !got.has(x.i))
      .sort((a, b) => a.sh - b.sh).slice(0, 5).map(x => [cat.list[x.i].name, tierOf(x.sh).name]);
    this.rev = { cat: cat.prompt, pts, n: this.cl.length, total: cat.list.length, missed };
    this.commitPrompt();
    if (this.pi + 1 >= N_PROMPTS) return this.gameOver();
    this.ph = "break"; this.breakUntil = now() + BREAK_MS; this.changed = true;
  }
  nextPrompt() {
    this.pi++; this.ph = "play"; this.cl = []; this.endAt = now() + PROMPT_MS; this.changed = true;
    for (const p of this.players.values()) { p.rsc = 0; if (p.bot) p.next = now() + 1500 + Math.random() * 2500; }
  }
  reset() { // back to the lobby
    this.ph = "lobby"; this.s = 0; this.o = []; this.pi = 0; this.cl = []; this.fd = []; this.result = null; this.rev = null; this.best = null;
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
      this.cl.push({ e: ei, n: entry.name, tm: p.tm, p: pull, tr: tier.name });
      if (!this.best || share < this.best.sh) this.best = { sh: share, name: entry.name, tier: tier.name, p: pull, nm: p.nm, tm: p.tm };
      // the daily has no opponent, so the "rope" is just a running score with no end line
      this.s = this.daily ? this.s + pull : clamp(this.s + (p.tm === "L" ? pull : -pull));
      p.sc += pull; p.rsc = (p.rsc || 0) + pull;
      if (!p.bot && this.pi >= 0) { p.hist = p.hist || []; (p.hist[this.pi] = p.hist[this.pi] || []).push(TIERS.indexOf(tier)); } // for the daily share grid
      if (!p.bot) { const t = (this.tally[tier.name] = this.tally[tier.name] || { n: 0, pts: 0 }); t.n++; t.pts += pull; }
    }
    this.fd.unshift({ id: ++this.evId, nm: p.nm, name: entry.name, p: pull, tm: p.tm, tr: tier.name, pid: p.id });
    if (this.fd.length > 6) this.fd.length = 6;
    this.changed = true;
    if (!this.daily && Math.abs(this.s) >= LIM) this.finish();
    return { taken, pull, tier: tier.name, name: entry.name };
  }
  answer(p, text) {
    if (this.ph === "break") return this.pi < 0 ? { early: true } : { late: true }; // typed before the start, or for the category that just ended
    if (this.ph !== "play") return null;
    const t = now(); if (t - p.lastAt < 250) return null; p.lastAt = t;
    const ci = this.o[this.pi];
    const ei = match(CATS[ci], text);
    if (ei < 0) { logUnmatched(ci, text); return { nomatch: true }; }
    if (this.cl.some(c => c.e === ei)) {
      p.subs.add(ei); this.tally.taken = (this.tally.taken || 0) + 1;
      return { taken: true, pull: 0, name: CATS[ci].list[ei].name, tier: tierOf(liveShare(ci, ei)).name };
    }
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
    for (const p of [...this.players.values()]) // dropped players who did not come back in time
      if (p.goneAt && t - p.goneAt > T.reconnect) { this.remove(p.id); if (!rooms.has(this.code)) return; }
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
      if (t >= this.endAt) this.endPrompt(); else this.botStep();
    } else if (this.ph === "break") {
      if (t >= this.breakUntil) this.nextPrompt();
    } else if (this.ph === "over" && (this.pub || this.daily) && t - this.overAt > T.overStay) {
      for (const p of this.humans()) if (p.ws) { send(p.ws, { t: "left", why: this.daily ? "" : "Match over. Start a new one!" }); p.ws.room = null; }
      rooms.delete(this.code); return;
    }
    if (this.changed || t - this.lastSend >= 1000) this.broadcast();
  }
  snapshot(p) {
    const t = now();
    return {
      t: "state", code: this.code, pub: this.pub, daily: this.daily, ph: this.ph, s: this.s, lim: LIM, np: N_PROMPTS, pi: this.pi,
      cat: this.ph === "play" ? CATS[this.o[this.pi]].prompt : null,
      tl: this.ph === "play" ? Math.max(0, this.endAt - t) : this.ph === "break" ? Math.max(0, this.breakUntil - t) : 0, pms: PROMPT_MS, bms: BREAK_MS,
      rev: this.ph === "break" ? this.rev : null,
      best: this.ph === "over" && this.best ? { name: this.best.name, tier: this.best.tier, p: this.best.p, nm: this.best.nm, tm: this.best.tm } : null,
      cd: this.countdownAt ? Math.max(0, this.countdownAt - t) : null,
      cl: this.cl.map(c => [c.n, c.tm, c.p, c.tr]),
      fd: this.fd.map(f => [f.id, f.nm, f.name, f.p, f.tm, f.tr, f.pid]), // [event id, name, answer, pull, team, tier, player id]
      pl: [...this.players.values()].map(x => ({ id: x.id, nm: x.nm, tm: x.tm, sc: x.sc, bot: x.bot, off: !!x.goneAt })),
      you: p.id, rk: p.key, mr: p.rsc || 0, host: this.hostId, lv: this.lv, pack: this.pack, packs: this.pub || this.daily ? null : PACKS,
      dno: this.daily && this.day ? dailyNo(this.day) : null,
      day: this.day, result: this.result, ranked: this.ranked, board: this.daily && this.ph === "over" ? dailyTop(this.day) : null,
    };
  }
  broadcast() {
    this.lastSend = now(); this.changed = false;
    for (const p of this.players.values()) if (p.ws) send(p.ws, this.snapshot(p));
  }
}
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
/* A bug in one room must not stop the others: log it and close only that room. */
setInterval(() => {
  for (const r of [...rooms.values()]) {
    try { r.tick(); } catch (e) {
      log("room", r.code, "crashed:", e && e.stack || e);
      for (const p of r.humans()) if (p.ws) { send(p.ws, { t: "left", why: "Something went wrong with that match. Sorry! Start a new one." }); p.ws.room = null; }
      rooms.delete(r.code);
    }
  }
}, 250);

function findPublic() {
  for (const r of rooms.values()) if (r.pub && r.ph === "lobby" && r.players.size < MAX_PLAYERS && r.humans().length < MAX_PLAYERS - 2) return r;
  const r = new Room(genCode(), true); rooms.set(r.code, r); return r;
}

/* ---------- connections ---------- */
/* Per-IP limits, best effort (players behind one school or office network share an IP, so keep these generous).
   RR_MAX_CONN_PER_IP: open connections per IP. Rooms (private and daily) one IP may start per minute: ROOMS_PER_MIN. */
const MAX_CONN_PER_IP = Math.max(1, +process.env.RR_MAX_CONN_PER_IP || 20), ROOMS_PER_MIN = 20;
const ipConns = new Map(), ipRooms = new Map();
function clientIp(req) {
  const xf = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim(); // Render's proxy sets this
  return (xf || req.socket.remoteAddress || "?").slice(0, 64);
}
function roomQuota(ws) {
  const t = now(), list = (ipRooms.get(ws.ip) || []).filter(x => t - x < 60000);
  if (list.length >= ROOMS_PER_MIN) { ipRooms.set(ws.ip, list); return false; }
  list.push(t); ipRooms.set(ws.ip, list); return true;
}
setInterval(() => { const t = now(); for (const [ip, l] of ipRooms) if (!l.some(x => t - x < 60000)) ipRooms.delete(ip); }, 60000).unref();
const clean = s => String(s || "").replace(/[\u0000-\u001f\u007f<>&"'`]/g, "").trim().slice(0, 12);
/* Name filter: catches common offensive words, including l33t spellings and spacing tricks.
   Add words to BAD (lowercase letters only). A blocked name becomes "Player##". */
const BAD = ["fuck", "shit", "cunt", "bitch", "whore", "slut", "nigg", "fagg", "faggot", "retard", "rapist", "nazi", "hitler", "kkk",
  "penis", "vagina", "pussy", "porn", "twat", "wank", "jizz", "dickhead", "cocksuck"];       // blocked anywhere in a name
const BAD_WHOLE = ["rape", "cock", "dick", "anal", "anus", "cum", "fag", "tits", "sex"];    // only alone ("Dick"), so "Dickens" is fine
const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", $: "s", "!": "i" };
function rude(nm) {
  const flat = String(nm).toLowerCase().replace(/[013457@$!]/g, c => LEET[c]).replace(/[^a-z]/g, "");
  return BAD.some(w => flat.includes(w)) || BAD_WHOLE.some(w => flat.startsWith(w) && flat.length <= w.length + 1);
}
const safeName = s => { const n = clean(s); return n && !rude(n) ? n : ""; };
function leaveRoom(ws) {
  const r = ws.room; if (!r) return;
  r.remove(ws.pid); ws.room = null; ws.pid = null;
}
/* A dropped connection mid-match keeps the seat for T.reconnect so the player can come back. */
function dropped(ws) {
  const r = ws.room, p = r && r.players.get(ws.pid);
  if (!p || p.ws !== ws) return;
  if (r.ph !== "play" && r.ph !== "break") return leaveRoom(ws);
  p.ws = null; p.goneAt = now(); r.changed = true;
  ws.room = null; ws.pid = null;
}
function resume(ws, m) {
  const r = rooms.get(String(m.code || "").toUpperCase().slice(0, 4));
  const p = r && r.players.get(String(m.pid || ""));
  if (!p || p.bot || typeof m.key !== "string" || m.key !== p.key)
    return send(ws, { t: "err", msg: "That match is no longer running.", resume: true });
  if (p.ws && p.ws !== ws) { const old = p.ws; send(old, { t: "left", why: "You opened the game somewhere else." }); old.room = null; old.pid = null; }
  p.ws = ws; p.goneAt = 0; ws.pid = p.id; ws.room = r; ws.nm = p.nm; r.changed = true;
  if (!r.players.has(r.hostId)) r.hostId = p.id;
}
function onMessage(ws, m) {
  if (m.t === "hello") {
    ws.nm = safeName(m.nm) || "Player" + Math.floor(10 + Math.random() * 90);
    ws.dev = typeof m.dev === "string" && /^[a-f0-9]{16,40}$/.test(m.dev) ? m.dev : null;
    return;
  }
  if (!ws.nm) return;
  const r = ws.room, p = r && r.players.get(ws.pid);
  switch (m.t) {
    case "resume": if (!r) resume(ws, m); break;
    case "quick": { if (r) leaveRoom(ws); if (rooms.size > 300) return; findPublic().add(ws, ws.nm); } break;
    case "daily": {
      if (r) leaveRoom(ws); if (rooms.size > 300) return;
      if (!roomQuota(ws)) return send(ws, { t: "err", msg: "Too many games started. Wait a minute and try again." });
      const room = new Room(genCode(), false, true); rooms.set(room.code, room); room.add(ws, ws.nm).tm = "L"; room.start();
      room.ranked = claimDailyRun(room.day, ws.dev);
    } break;
    case "create": if (!r && rooms.size < 300) {
      if (!roomQuota(ws)) return send(ws, { t: "err", msg: "Too many rooms created. Wait a minute and try again." }); const room = new Room(genCode(), false); rooms.set(room.code, room); room.add(ws, ws.nm); } break;
    case "join": {
      if (r) break;
      const room = rooms.get(String(m.code || "").toUpperCase().slice(0, 4));
      if (!room || room.daily) return send(ws, { t: "err", msg: "No room with that code." });
      if (room.pub) return send(ws, { t: "err", msg: "That room isn't private." });
      if (room.players.size >= MAX_PLAYERS) return send(ws, { t: "err", msg: "That room is full." });
      room.add(ws, ws.nm); break;
    }
    case "leave": leaveRoom(ws); send(ws, { t: "left" }); break;
    case "team": if (p && r.ph === "lobby" && (m.tm === "L" || m.tm === "R")) { p.tm = m.tm; r.changed = true; } break;
    case "ans": if (p && typeof m.text === "string") { const res = r.answer(p, m.text.slice(0, 60)); if (res) send(ws, { t: "res", ...res }); } break;
    case "start": if (p && !r.pub && !r.daily && r.hostId === p.id) r.start(); break;
    case "again": if (p && !r.pub && !r.daily && r.hostId === p.id && r.ph === "over") r.reset(); break;
    case "bot": if (p && !r.pub && !r.daily && r.hostId === p.id && r.ph === "lobby") {
      if (m.add && (m.tm === "L" || m.tm === "R")) r.addBot(m.tm);
      else { const b = [...r.players.values()].filter(x => x.bot).pop(); if (b) { r.players.delete(b.id); r.changed = true; } }
    } break;
    case "pack": if (p && !r.pub && !r.daily && r.hostId === p.id && r.ph === "lobby" && PACKS[m.pack]) { r.pack = m.pack; r.changed = true; } break;
    case "lvl": if (p && !r.pub && r.hostId === p.id && ["easy", "normal", "hard"].includes(m.lv)) { r.lv = m.lv; r.changed = true; } break;
  }
}

const INDEX = path.join(__dirname, "public", "index.html");
const ADMIN_KEY = process.env.RR_ADMIN_KEY || "";
/* Public address used in link previews, sitemap and the page's canonical link. Set RR_PUBLIC_URL if you use your own domain. */
const PUBLIC_URL = (process.env.RR_PUBLIC_URL || "").replace(/\/+$/, "");
function origin(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const host = String(req.headers.host || "localhost").replace(/[^a-zA-Z0-9.:-]/g, "");
  const proto = req.headers["x-forwarded-proto"] === "https" || /onrender\.com$/.test(host) ? "https" : "http";
  return proto + "://" + host;
}
const STATIC = { "/og.png": ["og.png", "image/png"], "/icon-192.png": ["icon-192.png", "image/png"], "/icon-512.png": ["icon-512.png", "image/png"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"] };
function json(res, obj) { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" }); res.end(JSON.stringify(obj)); }
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  if (url === "/health") { res.writeHead(200); return res.end("ok"); }
  if (url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(fs.readFileSync(INDEX, "utf8").split("%ORIGIN%").join(origin(req)));
  }
  if (STATIC[url]) {
    const [file, type] = STATIC[url];
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=86400" });
    return fs.createReadStream(path.join(__dirname, "public", file)).pipe(res);
  }
  if (url === "/robots.txt") { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: " + origin(req) + "/sitemap.xml\n"); }
  if (url === "/sitemap.xml") {
    res.writeHead(200, { "Content-Type": "application/xml" });
    return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin(req)}/</loc><changefreq>daily</changefreq></url></urlset>\n`);
  }
  // what the home page needs: current pull values and today's daily leaderboard
  if (url === "/api/home") return json(res, { pulls: TIERS.map(t => t.pull), lim: LIM, day: today(), top: dailyTop(today()), players: (daily[today()] || []).length, online: wss.clients.size, no: dailyNo(today()) });
  // playtest report: where human points came from since the last restart
  if (url === "/api/balance") return json(res, { ...balance, lim: LIM, pulls: Object.fromEntries(TIERS.map(t => [t.name, t.pull])) });
  // owner only: answers players typed that are not on the lists, most common first. Needs RR_ADMIN_KEY set on the host;
  // open /api/unmatched?key=YOUR_KEY before a redeploy erases them, and add the good ones to categories.txt.
  if (url === "/api/unmatched" && ADMIN_KEY) {
    const key = new URL(req.url, "http://x").searchParams.get("key") || "";
    const a = crypto.createHash("sha256").update(key).digest(), b = crypto.createHash("sha256").update(ADMIN_KEY).digest();
    if (crypto.timingSafeEqual(a, b)) {
      const out = {};
      for (const [cat, u] of Object.entries(unmatched)) out[cat] = Object.entries(u).sort((x, y) => y[1] - x[1]).slice(0, 100);
      return json(res, out);
    }
  }
  res.writeHead(404); res.end("not found");
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });
wss.on("connection", (ws, req) => {
  ws.ip = clientIp(req);
  const n = (ipConns.get(ws.ip) || 0) + 1;
  if (n > MAX_CONN_PER_IP) { ws.close(1008, "Too many connections from your network"); return; }
  ipConns.set(ws.ip, n);
  ws.on("close", () => { const c = (ipConns.get(ws.ip) || 1) - 1; if (c > 0) ipConns.set(ws.ip, c); else ipConns.delete(ws.ip); });
  ws.nm = null; ws.room = null; ws.pid = null; ws.bucket = 30; ws.lastRefill = now();
  ws.on("message", data => {
    const t = now(); ws.bucket = Math.min(30, ws.bucket + (t - ws.lastRefill) / 50); ws.lastRefill = t; // ~20 msgs/s
    if (ws.bucket < 1) return; ws.bucket--;
    let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (m && typeof m === "object" && typeof m.t === "string") {
      try { onMessage(ws, m); } catch (e) { log("message", JSON.stringify(m).slice(0, 120), "failed:", e && e.stack || e); }
    }
  });
  ws.on("close", () => dropped(ws));
  ws.on("error", () => {});
});
function shutdown() { saveAll(); process.exit(0); }
process.on("SIGINT", shutdown); process.on("SIGTERM", shutdown);
server.listen(PORT, () => log("Rare Rope listening on", PORT, "| rope", LIM, "| pulls", TIERS.map(t => t.pull).join(",")));
