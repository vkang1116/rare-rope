"use strict";
/* Loads the category lists from categories.txt (edit that file to add answers). */
const fs = require("fs");
const path = require("path");

const TIERS = [
  { min: 10, name: "Common", pull: 1 },
  { min: 3, name: "Uncommon", pull: 2 },
  { min: 0.8, name: "Rare", pull: 4 },
  { min: 0.25, name: "Epic", pull: 6 },
  { min: 0, name: "Legendary", pull: 9 },
];
/* Tuning without editing code: set RR_PULLS="1,2,4,6,9" (Common..Legendary) on the host. */
if (process.env.RR_PULLS) {
  const p = process.env.RR_PULLS.split(",").map(Number);
  if (p.length === TIERS.length && p.every(n => Number.isInteger(n) && n > 0 && n < 100)) TIERS.forEach((t, i) => (t.pull = p[i]));
  else console.log("RR_PULLS ignored: needs 5 whole numbers like 1,2,4,6,9");
}
const tierOf = s => TIERS.find(t => s >= t.min);
/* Category packs a private-room host can pick. Each category line in categories.txt ends its prompt with #pack. */
const PACKS = { mixed: "Everything", food: "Food & drink", animals: "Animals", science: "Science & nature", world: "World & places", fun: "Games, arts & sports", everyday: "Everyday stuff" };
/* Normalise typed text so "C++", "Dunkin'", "Café" and "the Moon" compare sensibly. */
const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/\+/g, " plus ").replace(/#/g, " sharp ").replace(/&/g, " and ")
  .replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim().replace(/^(a|an|the) /, "");

function parse(text) {
  const cats = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const bar = line.indexOf("|");
    if (bar < 0) throw new Error("categories.txt: missing '|' in: " + line.slice(0, 50));
    const head = line.slice(0, bar).trim(), hash = head.indexOf("#");
    const prompt = (hash < 0 ? head : head.slice(0, hash)).trim(), pack = hash < 0 ? "" : head.slice(hash + 1).trim();
    const list = line.slice(bar + 1).split(";").map(e => e.trim()).filter(Boolean).map(e => {
      const eq = e.lastIndexOf("=");
      const names = (eq < 0 ? e : e.slice(0, eq)).split("/").map(x => x.trim()).filter(Boolean);
      return { name: names[0], aliases: names.map(norm), share: eq < 0 ? NaN : parseFloat(e.slice(eq + 1)) };
    });
    cats.push({ prompt, pack, list });
  }
  return cats;
}
const CATS = parse(fs.readFileSync(path.join(__dirname, "categories.txt"), "utf8"));

/* Edit distance where swapping two neighbouring letters ("pyhton") counts as one typo. */
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}
const forms = x => [x, x.replace(/s$/, ""), x.replace(/es$/, "")].filter(f => f.length >= 3);
/* returns the index of the matching entry in cat.list, or -1 */
function match(cat, raw) {
  const q = norm(raw || ""); if (!q || q.length > 40) return -1;
  let i = cat.list.findIndex(e => e.aliases.includes(q)); if (i >= 0) return i;
  const qf = forms(q);
  i = cat.list.findIndex(e => e.aliases.some(a => forms(a).some(f => qf.includes(f)))); if (i >= 0) return i;
  const tol = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0; if (!tol) return -1;
  let best = -1, bd = 99, tie = false;
  cat.list.forEach((e, idx) => { for (const a of e.aliases) { const d = lev(q, a); if (d < bd) { bd = d; best = idx; tie = false; } else if (d === bd && idx !== best) tie = true; } });
  return bd <= tol && !tie ? best : -1;
}
module.exports = { CATS, TIERS, PACKS, tierOf, match, norm };
