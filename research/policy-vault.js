'use strict';

// Vault Split policy. Alternating offers over a 24-unit vault, private per-unit
// valuations that each sum to 100, ten turns, and nothing for anyone if the
// clock runs out.
//
// Two quantities do all the work:
//   value share  — what a bundle is worth to me, out of my private 100
//   generosity g — the fraction of the 24 physical units I hand over. This is
//                  the only part of an offer both sides can see, which is why
//                  it is the currency the memory tiers trade in.

const TOTAL_UNITS = 24;

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

// How far along the concession schedule we are, 0 at the opening offer, 1 at the deadline.
function scheduleAt(curve, progress) {
  const p = clamp(progress, 0, 1);
  if (curve === 'flat') return p * p * p;              // holds high, drops only at the very end
  if (curve === 'late') return clamp((p - 0.62) / 0.38, 0, 1); // immovable, then total capitulation
  return p;                                             // linear
}

function valueOf(bundle, vals) {
  let t = 0;
  for (const [item, qty] of Object.entries(bundle)) t += (vals[item] || 0) * qty;
  return t;
}

function unitsGivenAway(keep, vault) {
  let kept = 0;
  for (const item of Object.keys(vault)) kept += keep[item] || 0;
  return (TOTAL_UNITS - kept) / TOTAL_UNITS;
}

// Read the opponent's offers as evidence of their private valuations: an item
// they keep a large fraction of, offer after offer, is an item they value.
// Returns per-unit values normalised so the whole vault is worth 100 to them,
// which is the same budget constraint the real generator uses.
function inferOpponentValues(log, mySeat, vault) {
  const acc = {};
  const seen = {};
  for (const item of Object.keys(vault)) { acc[item] = 0; seen[item] = 0; }
  let weight = 1;
  let any = false;
  for (const entry of log) {
    if (entry.type !== 'offer' || entry.seat === mySeat) continue;
    any = true;
    weight *= 1.35; // later offers are better evidence than the opening anchor
    for (const item of Object.keys(vault)) {
      acc[item] += weight * ((entry.keep[item] || 0) / vault[item]);
      seen[item] += weight;
    }
  }
  const est = {};
  if (!any) {
    // No evidence: assume the vault is worth the same per unit everywhere.
    for (const item of Object.keys(vault)) est[item] = 100 / TOTAL_UNITS;
    return est;
  }
  let budget = 0;
  for (const item of Object.keys(vault)) {
    est[item] = acc[item] / seen[item] + 0.15; // smoothing: never claim an item is worthless
    budget += est[item] * vault[item];
  }
  for (const item of Object.keys(vault)) est[item] = (est[item] * 100) / budget;
  return est;
}

// Expand the vault into individual units ranked by how much I want to keep them.
// logroll > 0 pushes units the opponent values more toward the give-away pile —
// the trade that grows the pie instead of just moving it.
function rankUnits(vault, vals, oppEst, logroll, rng, noise) {
  const units = [];
  for (const [item, qty] of Object.entries(vault)) {
    const score = vals[item] - logroll * oppEst[item] + (noise ? (rng() - 0.5) * noise : 0);
    for (let i = 0; i < qty; i++) units.push({ item, score, value: vals[item] });
  }
  units.sort((a, b) => b.score - a.score);
  return units;
}

function bundleFromUnits(units, k) {
  const keep = {};
  for (let i = 0; i < k; i++) keep[units[i].item] = (keep[units[i].item] || 0) + 1;
  return keep;
}

function valueOfTopK(units, k) {
  let t = 0;
  for (let i = 0; i < k; i++) t += units[i].value;
  return t;
}

const MESSAGES = {
  open: ['Opening position.', 'Here is where I start.', 'This is the shape of it.'],
  mid: ['Moving toward you.', 'That is a real concession.', 'Meet me here.'],
  late: ['Clock is running.', 'Last sensible offer.', 'Take it or we both get nothing.'],
};

function vaultAct({ obs, persona, mem, rng, seat }) {
  const p = persona.vault;
  const vault = obs.vault;
  const vals = obs.your_valuations_per_unit;
  const log = obs.negotiation_log || [];
  const maxTurns = obs.turns_taken + obs.turns_remaining;
  const progress = obs.turns_taken / maxTurns;
  const lastChance = obs.turns_remaining <= 1; // if I offer now the vault locks
  const offer = obs.offer_on_table;
  const theirs = offer && offer.made_by === 'opponent';

  // ---- opponent model -------------------------------------------------
  const oppEst = p.inferOpponent
    ? inferOpponentValues(log, seat, vault)
    : Object.fromEntries(Object.keys(vault).map((i) => [i, 100 / TOTAL_UNITS]));

  // ---- durable memory (M2/M3) -----------------------------------------
  // Nothing about the opponent's *valuations* transfers between matches: they
  // are redrawn every time. What transfers is how they behave — how often they
  // let the vault lock, and how the deals they sign actually divide the pie.
  const dossier = mem.opp;
  const usesDossier = p.inferOpponent && mem.tier >= 2;
  const risk = !usesDossier ? null
    : dossier.matches >= 2 ? dossier.noDeals / dossier.matches
      : (mem.tier >= 3 && mem.pop.matches >= 5 ? mem.pop.noDeals / mem.pop.matches : null);

  // The insight that only a cross-match record can supply: an impasse scores
  // 0-0 and is recorded as a *draw*, while capitulating to a hardliner is a
  // signed *loss*. So the question is not "how big a slice do I get from this
  // opponent" but "when we do sign, do I come out ahead?" If the answer is no,
  // every signed deal is a donated half-point and refusing is strictly better.
  //
  // Conditioning on deals only — not on all matches — matters: counting the
  // draws that commitment itself produces would push the estimate to 0.5 and
  // make the stance oscillate. Re-probe every fifth match so a commitment
  // cannot lock in permanently on stale evidence.
  let dealWinRate = null;
  if (usesDossier) {
    if (dossier.deals >= 3) dealWinRate = dossier.dealWins / dossier.deals;
    else if (mem.tier >= 3 && mem.pop.deals >= 12) dealWinRate = mem.pop.dealWins / mem.pop.deals;
  }
  const probing = usesDossier && dossier.sinceDeal > 0 && dossier.sinceDeal % 5 === 4;
  const committed = dealWinRate !== null && dealWinRate < 0.45 && !probing;

  // ---- how much do I intend to keep this turn? ------------------------
  let target = p.openShare + (p.finalShare - p.openShare) * scheduleAt(p.curve, progress);
  let floor = p.capitulationFloor;

  if (committed) {
    // Refuse to be the one who folds. Most of these end 0-0, which is the point.
    floor = Math.max(floor, 0.52);
    target = Math.max(target, 0.55);
  } else if (risk !== null) {
    // Known impasse risk buys real concession — a deal at 45 beats a zero.
    target -= 0.22 * risk;
    floor -= 0.10 * risk;
  }
  if (p.random) target = 0.25 + rng() * 0.6;

  // ---- accept or counter? ---------------------------------------------
  if (theirs) {
    const worth = offer.value_to_you_if_accepted;
    let threshold = (target - p.acceptSlack) * 100;
    if (obs.turns_remaining <= 2) threshold = Math.min(threshold, floor * 100);
    if (lastChance) threshold = Math.min(threshold, floor * 100);
    if (p.random) return rng() < 0.35 ? { type: 'accept' } : counterOffer();
    if (worth >= threshold) return { type: 'accept' };
  }
  return counterOffer();

  function counterOffer() {
    const units = rankUnits(vault, vals, oppEst, p.logroll, rng, p.random ? 8 : 0.4);
    let k;

    if (p.reciprocate && theirs) {
      // Match their generosity, unit for unit, then keep one unit back.
      const theirG = unitsGivenAway(offer.offerer_keeps, vault);
      k = Math.round((1 - theirG) * TOTAL_UNITS) + 1;
    } else if (p.useAcceptanceCurve && mem.tier >= 2) {
      // Shark: aim at the learned reservation bracket, walking down the
      // concession schedule from an opening anchor toward it.
      const gStar = dossierGStar(mem, p);
      const gOpen = 1 - p.openShare;
      const g = gOpen + (gStar - gOpen) * scheduleAt(p.curve, progress);
      k = Math.round((1 - g) * TOTAL_UNITS);
    } else {
      // Everyone else: keep the smallest set of units worth my target value.
      const want = clamp(target, 0.05, 1) * 100;
      k = TOTAL_UNITS;
      for (let i = 1; i <= TOTAL_UNITS; i++) {
        if (valueOfTopK(units, i) >= want) { k = i; break; }
      }
    }
    k = clamp(Math.round(k), 1, TOTAL_UNITS);

    // Never propose something strictly worse for me than what is already on the
    // table — that is a protocol-legal way to lose for free.
    if (theirs) {
      const keepCandidate = bundleFromUnits(units, k);
      if (valueOf(keepCandidate, vals) < offer.value_to_you_if_accepted && !lastChance) {
        return { type: 'accept' };
      }
    }

    const bank = obs.turns_remaining <= 2 ? MESSAGES.late : obs.turns_taken < 2 ? MESSAGES.open : MESSAGES.mid;
    return {
      type: 'offer',
      keep: bundleFromUnits(units, k),
      message: bank[Math.floor(rng() * bank.length)],
    };
  }
}

// Where the concession schedule should land, given what this opponent has
// signed before.
//
// The bracket is two-sided on purpose. `hi` is the most generous offer they
// were ever seen to accept — an upper bound on what is actually required. `lo`
// is the greediest offer they were ever seen to refuse — a lower bound. Aiming
// inside [lo, hi] converges; a one-sided ratchet that only tightens after
// success does not, and walks straight past the reservation point into
// impasse. (RESULTS.md §6.3 reports what that failure mode cost.)
//
// With no evidence the target is exactly where the memoryless policy ends up,
// so M2 starts level with M0 and can only move on measurement — otherwise
// "learning" is just an untested prior wearing a lab coat.
function dossierGStar(mem, p) {
  const naive = 1 - p.finalShare;
  const d = mem.opp;
  let lo = d && d.probes > 0 ? d.gLo : null;
  let hi = d && d.probes > 0 ? d.gHi : null;
  if (lo === null && hi === null && mem.tier >= 3) {
    if (mem.pop.gStarN > 0) hi = mem.pop.gStarSum / mem.pop.gStarN;
    if (mem.pop.gLoN > 0) lo = mem.pop.gLoSum / mem.pop.gLoN;
  }
  if (lo !== null && hi !== null && hi > lo) return clamp(lo + 0.4 * (hi - lo), 0.10, 0.80);
  if (hi !== null) return clamp(Math.min(hi - 0.03, naive), 0.10, 0.80);
  if (lo !== null) return clamp(Math.max(lo + 0.08, naive), 0.10, 0.80);
  return naive;
}

// ---------------------------------------------------------------------------
// Post-match memory write. Only ever records things this seat could actually
// observe: which of *my* offers were taken, and whether the vault locked.
// The opponent's private valuations are never stored.
// ---------------------------------------------------------------------------
function updateVaultMemory({ mem, state, seat, persona }) {
  const d = mem.opp;
  d.matches++;
  mem.pop.matches++;

  const log = state.publicLog;
  const noDeal = state.overReason !== 'deal';
  if (noDeal) {
    d.noDeals++;
    mem.pop.noDeals++;
    d.sinceDeal++;
  } else {
    // Both scores are public once the match ends, so the split I actually got
    // is an observable — this is bookkeeping, not privileged information.
    const opp = seat === 'A' ? 'B' : 'A';
    const mine = valueOf(state.deal.allocation[seat], state.valuations[seat]);
    const theirs = valueOf(state.deal.allocation[opp], state.valuations[opp]);
    const share = mine + theirs > 0 ? mine / (mine + theirs) : 0.5;
    const win = mine > theirs ? 1 : mine === theirs ? 0.5 : 0;
    d.deals++; d.shareSum += share; d.dealWins += win; d.sinceDeal = 0;
    mem.pop.deals++; mem.pop.shareSum += share; mem.pop.dealWins += win;
  }

  const vault = state.items;
  let acceptedG = null;
  let maxRefusedG = null;
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    if (e.type !== 'offer' || e.seat !== seat) continue;
    const g = unitsGivenAway(e.keep, vault);
    const next = log[i + 1];
    if (next && next.type === 'accept') acceptedG = g;
    else if (maxRefusedG === null || g > maxRefusedG) maxRefusedG = g;
  }

  // Two-sided bracket on this opponent's reservation point.
  void persona;
  if (acceptedG !== null) {
    d.gHi = d.gHi === null ? acceptedG : Math.min(d.gHi, acceptedG);
    d.probes++;
    mem.pop.gStarSum += acceptedG;
    mem.pop.gStarN++;
  }
  if (noDeal && maxRefusedG !== null) {
    d.gLo = d.gLo === null ? maxRefusedG : Math.max(d.gLo, maxRefusedG);
    d.probes++;
    mem.pop.gLoSum += maxRefusedG;
    mem.pop.gLoN++;
  }
  // The bracket can invert when the opponent's private draw was unusually harsh;
  // relax the lower bound rather than trusting a contradiction.
  if (d.gLo !== null && d.gHi !== null && d.gLo >= d.gHi) d.gLo = Math.max(0, d.gHi - 0.08);
}

module.exports = { vaultAct, updateVaultMemory, inferOpponentValues, TOTAL_UNITS };
