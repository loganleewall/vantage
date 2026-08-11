'use strict';

const { simplex, apportion } = require('./rng');

// Front Lines policy. Five rounds of Colonel Blotto: 100 troops across 5 fronts
// worth 1..5 points, higher force takes the front, allocations revealed after
// each round. Strictly zero-sum — 75 points exist and the only question is who
// banks them.
//
// The front *values* are reshuffled onto new front ids every match, so nothing
// keyed to a front id transfers. Durable memory therefore stores the opponent's
// troop profile indexed by front value, which is the representation that does.

const TROOPS = 100;

function uniformPlan(fronts) {
  const share = 1 / fronts.length;
  return apportionTo(fronts, fronts.map(() => share));
}

function apportionTo(fronts, shares) {
  const total = shares.reduce((a, b) => a + b, 0) || 1;
  const counts = apportion(shares.map((s) => s / total), TROOPS);
  const out = {};
  fronts.forEach((f, i) => { out[f.id] = counts[i]; });
  return out;
}

function proportionalPlan(fronts) {
  return apportionTo(fronts, fronts.map((f) => f.value));
}

function concentratePlan(fronts, topK) {
  const ranked = [...fronts].sort((a, b) => b.value - a.value);
  const chosen = new Set(ranked.slice(0, topK).map((f) => f.id));
  return apportionTo(fronts, fronts.map((f) => (chosen.has(f.id) ? f.value : 0.02)));
}

// Where will they put their troops this round?
function predict({ obs, mem, tier, persona }) {
  const fronts = obs.fronts;
  const rounds = obs.revealed_rounds || [];

  // M1+: this match's revealed rounds, most recent weighted heaviest.
  if (rounds.length > 0) {
    const acc = {};
    for (const f of fronts) acc[f.id] = 0;
    let w = 1, tw = 0;
    for (const r of rounds) {
      w *= 1.8;
      tw += w;
      for (const f of fronts) acc[f.id] += w * (r.opponent_allocation[f.id] || 0);
    }
    return apportionTo(fronts, fronts.map((f) => acc[f.id] / tw));
  }

  // Round 1. M0/M1 have nothing; M2/M3 open the dossier.
  if (tier >= 2) {
    const opp = mem.opp.byValue;
    const pop = mem.pop.byValue;
    const shares = fronts.map((f) => {
      const o = opp[f.value];
      const p = pop[f.value];
      const k = 3; // shrinkage strength toward the population prior
      if (o && o.n > 0 && tier >= 3 && p && p.n > 0) return (o.sum + k * (p.sum / p.n)) / (o.n + k);
      if (o && o.n > 0) return o.sum / o.n;
      if (tier >= 3 && p && p.n > 0) return p.sum / p.n;
      return 1 / fronts.length;
    });
    if (shares.some((s) => Math.abs(s - 1 / fronts.length) > 1e-9)) {
      return apportionTo(fronts, shares);
    }
  }
  void persona;
  return uniformPlan(fronts);
}

// Exact best response: choose the set of fronts worth taking, pay one troop more
// than they are predicted to bring (plus a safety margin), spend the rest as a
// hedge. Five fronts means 32 subsets — no need to be clever.
function bestResponse(fronts, pred, margin) {
  let best = null;
  for (let mask = 0; mask < (1 << fronts.length); mask++) {
    let cost = 0, gain = 0;
    for (let i = 0; i < fronts.length; i++) {
      if (mask & (1 << i)) {
        cost += (pred[fronts[i].id] || 0) + 1 + margin;
        gain += fronts[i].value;
      }
    }
    if (cost > TROOPS) continue;
    if (!best || gain > best.gain || (gain === best.gain && cost < best.cost)) best = { mask, gain, cost };
  }
  const alloc = {};
  for (const f of fronts) alloc[f.id] = 0;
  if (!best) return uniformPlan(fronts);
  for (let i = 0; i < fronts.length; i++) {
    if (best.mask & (1 << i)) alloc[fronts[i].id] = (pred[fronts[i].id] || 0) + 1 + margin;
  }
  // Hedge the leftovers on the most valuable front we chose to concede — if the
  // prediction was too pessimistic, that is where the upside is.
  let leftover = TROOPS - best.cost;
  const conceded = fronts
    .filter((f, i) => !(best.mask & (1 << i)))
    .sort((a, b) => b.value - a.value);
  const dump = conceded[0] || fronts[0];
  alloc[dump.id] += leftover;
  return alloc;
}

function mirrorPlan(fronts, obs) {
  const rounds = obs.revealed_rounds || [];
  if (rounds.length === 0) return proportionalPlan(fronts);
  const last = rounds[rounds.length - 1].opponent_allocation;
  const alloc = {};
  for (const f of fronts) alloc[f.id] = last[f.id] || 0;
  // Copy them, then edge ahead where it pays, funded from the cheapest front.
  const ranked = [...fronts].sort((a, b) => b.value - a.value);
  const donor = ranked[ranked.length - 1];
  for (const f of ranked.slice(0, 2)) {
    const take = Math.min(alloc[donor.id], 2);
    alloc[donor.id] -= take;
    alloc[f.id] += take;
  }
  let sum = 0;
  for (const f of fronts) sum += alloc[f.id];
  alloc[ranked[0].id] += TROOPS - sum;
  if (alloc[ranked[0].id] < 0) return proportionalPlan(fronts);
  return alloc;
}

function jitter(fronts, alloc, noise, rng) {
  if (noise <= 0) return alloc;
  const moves = Math.round(noise * 12);
  const out = { ...alloc };
  for (let i = 0; i < moves; i++) {
    const from = fronts[Math.floor(rng() * fronts.length)].id;
    const to = fronts[Math.floor(rng() * fronts.length)].id;
    if (out[from] > 0) { out[from]--; out[to]++; }
  }
  return out;
}

function blottoAct({ obs, persona, mem, rng }) {
  const p = persona.blotto;
  const fronts = obs.fronts;
  const round = obs.round;

  if (p.mode === 'random') {
    return { type: 'deploy', allocation: apportionTo(fronts, simplex(rng, fronts.length, 1)) };
  }

  const staticPlan = p.mode === 'concentrate' ? concentratePlan(fronts, p.topK)
    : p.mode === 'lateshift' ? uniformPlan(fronts)
      : proportionalPlan(fronts);

  let w = 0;
  if (p.mode === 'bestresponse') w = p.adaptFrom;
  else if (p.mode === 'lateshift') w = round > 3 ? p.adaptFrom : 0;
  else if (p.mode === 'mirror') w = p.adaptFrom;

  let alloc;
  if (w <= 0) {
    alloc = staticPlan;
  } else if (p.mode === 'mirror') {
    alloc = mirrorPlan(fronts, obs);
  } else {
    const pred = predict({ obs, mem, tier: mem.tier, persona });
    const br = bestResponse(fronts, pred, p.margin);
    alloc = w >= 1 ? br : apportionTo(fronts, fronts.map((f) => w * br[f.id] + (1 - w) * staticPlan[f.id]));
  }

  alloc = jitter(fronts, alloc, p.noise, rng);

  // The engine rejects anything that does not sum to exactly 100.
  let sum = 0;
  for (const f of fronts) { alloc[f.id] = Math.max(0, alloc[f.id] | 0); sum += alloc[f.id]; }
  if (sum !== TROOPS) {
    const target = fronts.reduce((a, b) => (a.value > b.value ? a : b));
    alloc[target.id] += TROOPS - sum;
    if (alloc[target.id] < 0) return { type: 'deploy', allocation: uniformPlan(fronts) };
  }
  return { type: 'deploy', allocation: alloc };
}

// Record the opponent's troop profile indexed by front value — the only encoding
// that survives the per-match reshuffle of which front is worth what.
function updateBlottoMemory({ mem, state, seat }) {
  const opp = seat === 'A' ? 'B' : 'A';
  const valueOf = {};
  for (const f of state.fronts) valueOf[f.id] = f.value;
  for (const r of state.rounds) {
    const alloc = r.allocations[opp];
    for (const [id, troops] of Object.entries(alloc)) {
      const v = valueOf[id];
      for (const bucket of [mem.opp.byValue, mem.pop.byValue]) {
        if (!bucket[v]) bucket[v] = { sum: 0, n: 0 };
        bucket[v].sum += troops / TROOPS;
        bucket[v].n += 1;
      }
    }
  }
  mem.opp.matches++;
  mem.pop.matches++;
}

module.exports = { blottoAct, updateBlottoMemory, bestResponse, TROOPS };
