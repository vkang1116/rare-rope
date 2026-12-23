"use strict";
/* Quality check for categories.txt. Run: npm run check */
const { CATS, PACKS, tierOf, norm, match } = require("./data");
let errors = 0, warns = 0, entries = 0;
const err = m => { errors++; console.log("  ERROR  " + m); };
const warn = m => { warns++; console.log("  warn   " + m); };
const prompts = new Set();
for (const c of CATS) {
  const tag = "[" + c.prompt + "] ";
  if (prompts.has(c.prompt)) err(tag + "duplicate category"); prompts.add(c.prompt);
  if (!/^Name /.test(c.prompt)) warn(tag + "prompts should start with 'Name'");
  if (!c.pack || c.pack === "mixed" || !PACKS[c.pack]) err(tag + "needs a pack after the prompt, like '#food' (one of: " + Object.keys(PACKS).filter(k => k !== "mixed").join(", ") + ")");
  const seen = new Map();
  c.list.forEach(e => {
    entries++;
    if (!e.name) err(tag + "empty answer");
    if (!(e.share > 0 && e.share <= 100)) err(tag + e.name + ": share must be a number above 0 (got " + e.share + ")");
    for (const a of e.aliases) {
      if (!a) err(tag + e.name + ": an alias is empty after cleaning");
      if (seen.has(a) && seen.get(a) !== e.name) err(tag + '"' + a + '" belongs to both ' + seen.get(a) + " and " + e.name);
      seen.set(a, e.name);
    }
  });
  const n = c.list.length, rare = c.list.filter(e => e.share < 0.8).length, common = c.list.filter(e => e.share >= 10).length;
  if (n < 18) warn(tag + "only " + n + " answers (aim for 25+)");
  if (rare < 4) warn(tag + "only " + rare + " rare answers; rarity won't matter much");
  if (common < 1) warn(tag + "no common answer (10%+); everything would pull hard");
  const sorted = [...c.list].sort((a, b) => b.share - a.share);
  if (sorted[0].share > 40) warn(tag + sorted[0].name + " at " + sorted[0].share + "% seems too high");
  // every listed name must be findable by typing it
  c.list.forEach((e, i) => { const m = match(c, e.name); if (m !== i && m >= 0) err(tag + 'typing "' + e.name + '" matches ' + c.list[m].name + " instead"); if (m < 0) err(tag + 'typing "' + e.name + '" matches nothing'); });
}
const tiers = {}; CATS.forEach(c => c.list.forEach(e => { const t = tierOf(e.share).name; tiers[t] = (tiers[t] || 0) + 1; }));
console.log("\n" + CATS.length + " categories, " + entries + " answers.  By tier: " + Object.entries(tiers).map(([k, v]) => k + " " + v).join(", "));
const packs = {}; CATS.forEach(c => (packs[c.pack] = (packs[c.pack] || 0) + 1));
for (const k of Object.keys(PACKS)) if (k !== "mixed" && (packs[k] || 0) < 8) err("pack " + k + " has only " + (packs[k] || 0) + " categories (needs 8+)");
console.log("Packs: " + Object.entries(packs).map(([k, v]) => k + " " + v).join(", "));
console.log(errors + " errors, " + warns + " warnings");
process.exit(errors ? 1 : 0);
