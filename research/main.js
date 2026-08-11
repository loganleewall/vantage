'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildRoster, PERSONAS, CONTROL, MEMORY_TIERS } = require('./agents');
const { runTournament } = require('./runner');
const S = require('./stats');

const OUT = path.join(__dirname, 'out');
const GAMES = ['vault-split', 'front-lines'];
const REPS = Number(process.env.REPS || 120);
const REPLICATES = Number(process.env.REPLICATES || 250);
const MASTER_SEED = Number(process.env.SEED || 20260807);

const MEMORY_USERS = ['cartographer', 'shark', 'nightowl', 'mirror'];
const MEMORY_INERT = ['bulldozer', 'diplomat'];

// --- per-agent aggregation -------------------------------------------------
function perAgent(rows, ids) {
  const acc = new Map(ids.map((id) => [id, {
    id, n: 0, w: 0, d: 0, l: 0, points: 0, noDeals: 0,
    effSum: 0, effN: 0, dealN: 0, dealWins: 0, shareSum: 0, protocolErrors: 0,
  }]));
  for (const r of rows) {
    for (const [id, seat] of [[r.agent_a, 'A'], [r.agent_b, 'B']]) {
      const a = acc.get(id);
      if (!a) continue;
      a.n++;
      a.points += seat === 'A' ? r.score_a : r.score_b;
      a.protocolErrors += r.protocol_errors;
      if (r.winner === 'draw') a.d++;
      else if (r.winner === seat) a.w++;
      else a.l++;
      if (r.game === 'vault-split') {
        a.noDeals += r.no_deal;
        a.effSum += r.efficiency; a.effN++;
        if (!r.no_deal) {
          a.dealN++;
          const share = seat === 'A' ? r.share_a : 1 - r.share_a;
          a.shareSum += share;
          if (share > 0.5) a.dealWins++; else if (share === 0.5) a.dealWins += 0.5;
        }
      }
    }
  }
  return acc;
}

const scoreRate = (a) => (a.n ? (a.w + 0.5 * a.d) / a.n : 0);

function scoreRates(rows, ids) {
  const acc = perAgent(rows, ids);
  const out = {};
  for (const id of ids) out[id] = scoreRate(acc.get(id));
  return out;
}

// --- the bootstrap statistic ----------------------------------------------
// Everything that needs an interval is computed inside one pass, so a single
// resampling of series drives ratings, contrasts and the variance decomposition
// consistently rather than three bootstraps disagreeing with each other.
function replicateStatistic(sample, ids) {
  const rec = S.pairwise(sample, ids);
  const { ratings } = S.bradleyTerry(rec);
  const rates = scoreRates(sample, ids);
  const contrasts = {};
  for (const p of [...MEMORY_USERS, ...MEMORY_INERT]) {
    contrasts[p] = (rates[`${p}-M3`] - rates[`${p}-M0`]) * 100;
  }
  const eta = S.twoWayEta(seriesObservations(sample));
  const cyc = S.cyclicity(rec, ratings);
  return { ratings, contrasts, eta, cyclic_fraction: cyc.cyclic_fraction, cyclic_triad_rate: cyc.cyclic_triad_rate };
}

// One observation per (agent, series): that agent's score rate in that series.
function seriesObservations(rows) {
  const bucket = new Map();
  for (const r of rows) {
    for (const [id, seat] of [[r.agent_a, 'A'], [r.agent_b, 'B']]) {
      const persona = id.slice(0, id.lastIndexOf('-'));
      if (persona === 'coinflip') continue;
      const key = `${r.series}|${id}`;
      if (!bucket.has(key)) {
        bucket.set(key, { persona, tier: Number(id.slice(-1)), s: 0, n: 0 });
      }
      const b = bucket.get(key);
      b.n++;
      b.s += r.winner === 'draw' ? 0.5 : (r.winner === seat ? 1 : 0);
    }
  }
  return [...bucket.values()].map((b) => ({ persona: b.persona, tier: b.tier, y: b.s / b.n }));
}

// --- learning curves -------------------------------------------------------
// Does an agent get better at a specific opponent as the dossier fills?
// Resolution is per repetition, not per bucket: cross-match memory turns out to
// saturate within a handful of encounters, and coarse bucketing hides exactly
// the part of the curve where the acquisition happens.
//
// M0 and M1 are the placebo arms. Neither carries anything between matches by
// construction, so any trend visible in them is drift in the environment or
// noise, and sets the scale against which the M2/M3 curves must be read.
function learningCurves(rows) {
  const out = {};
  for (const game of GAMES) {
    const g = rows.filter((r) => r.game === game);
    const maxRep = Math.max(...g.map((r) => r.rep)) + 1;
    const curves = {};
    for (const r of g) {
      for (const [id, seat] of [[r.agent_a, 'A'], [r.agent_b, 'B']]) {
        const persona = id.slice(0, id.lastIndexOf('-'));
        if (!MEMORY_USERS.includes(persona)) continue;
        const tier = id.slice(-2);
        curves[tier] = curves[tier] || Array.from({ length: maxRep }, () => ({ s: 0, n: 0 }));
        curves[tier][r.rep].n++;
        curves[tier][r.rep].s += r.winner === 'draw' ? 0.5 : (r.winner === seat ? 1 : 0);
      }
    }
    out[game] = {};
    for (const [tier, arr] of Object.entries(curves)) {
      const ys = arr.map((c) => (c.n ? (c.s / c.n) * 100 : null));
      const avg = (from, to) => S.mean(ys.slice(from, to));
      out[game][tier] = {
        per_rep: ys.map((y) => Number(y.toFixed(3))),
        matches_per_rep: arr[0].n,
        first_encounter: ys[0],
        reps_1_4: avg(1, 5),
        reps_5_19: avg(5, 20),
        settled: avg(Math.floor(maxRep / 2), maxRep),
        acquisition: avg(Math.floor(maxRep / 2), maxRep) - ys[0],
        slope_after_20: S.olsSlope(ys.slice(20).map((_, i) => i), ys.slice(20)),
      };
    }
  }
  return out;
}

// --- scoring-rule counterfactual ------------------------------------------
// Vault Split records an impasse as a draw: both agents bank zero and each is
// credited half a point. That is a choice, not a law, and it is the choice that
// makes refusing to deal a viable strategy. Refitting the ratings with impasse
// scored as a loss for both sides measures how much of the standings rests on
// it. Nothing about the matches changes — only the bookkeeping.
function impasseCounterfactual(rows, ids, roster) {
  const rec = S.pairwise(rows, ids);
  const asDraw = S.bradleyTerry(rec).ratings;

  const idx = new Map(ids.map((id, i) => [id, i]));
  const alt = ids.map(() => ids.map(() => ({ w: 0, d: 0, n: 0 })));
  for (const r of rows) {
    const i = idx.get(r.agent_a);
    const j = idx.get(r.agent_b);
    alt[i][j].n++; alt[j][i].n++;
    if (r.no_deal) continue; // credited to neither side
    if (r.winner === 'draw') { alt[i][j].d++; alt[j][i].d++; }
    else if (r.winner === 'A') alt[i][j].w++;
    else alt[j][i].w++;
  }
  const asLoss = S.bradleyTerry(alt).ratings;

  const byDraw = [...ids].map((id, i) => ({ id, r: asDraw[i] })).sort((a, b) => b.r - a.r);
  const byLoss = [...ids].map((id, i) => ({ id, r: asLoss[i] })).sort((a, b) => b.r - a.r);
  const rankDraw = new Map(byDraw.map((x, k) => [x.id, k + 1]));
  const rankLoss = new Map(byLoss.map((x, k) => [x.id, k + 1]));
  const byId = new Map(roster.map((a) => [a.id, a]));

  return {
    spearman: S.spearman(asDraw, asLoss),
    agents: ids.map((id, i) => ({
      id,
      label: byId.get(id).label,
      rating_impasse_as_draw: asDraw[i],
      rating_impasse_as_loss: asLoss[i],
      rank_impasse_as_draw: rankDraw.get(id),
      rank_impasse_as_loss: rankLoss.get(id),
      rank_shift: rankDraw.get(id) - rankLoss.get(id),
    })).sort((a, b) => a.rank_impasse_as_draw - b.rank_impasse_as_draw),
  };
}

// --- main ------------------------------------------------------------------
function run() {
  const roster = buildRoster();
  const ids = roster.map((a) => a.id);
  console.log(`Vantage research run — ${roster.length} agents, ${GAMES.length} games, ${REPS} reps/pair/game`);

  const t0 = Date.now();
  const { rows, total } = runTournament({
    roster, games: GAMES, reps: REPS, masterSeed: MASTER_SEED,
    onProgress: (d, t) => process.stdout.write(`\r  simulating ${d}/${t}`),
  });
  const simMs = Date.now() - t0;
  console.log(`\r  simulated ${rows.length} matches in ${(simMs / 1000).toFixed(1)}s${' '.repeat(20)}`);
  if (rows.length !== total) throw new Error('match count mismatch');

  const results = {
    meta: {
      generated_at: new Date().toISOString(),
      master_seed: MASTER_SEED,
      agents: roster.length,
      games: GAMES,
      reps_per_pair_per_game: REPS,
      matches: rows.length,
      bootstrap_replicates: REPLICATES,
      bootstrap_unit: 'series (one game, one pair, all repetitions)',
      sim_seconds: simMs / 1000,
      node_version: process.version,
      protocol_errors: rows.reduce((a, r) => a + r.protocol_errors, 0),
    },
    roster: roster.map((a) => ({
      id: a.id, persona: a.personaId, persona_name: a.personaName, tier: a.tier,
      tier_code: a.tierCode, tier_name: a.tierName, label: a.label,
      tagline: a.tagline, prompt: a.prompt,
      memory_sensitivity: a.persona.memorySensitivity,
    })),
    memory_tiers: MEMORY_TIERS,
    personas: [...PERSONAS, CONTROL].map((p) => ({
      id: p.id, name: p.name, tagline: p.tagline, prompt: p.prompt,
      memory_sensitivity: p.memorySensitivity,
      memory_inert: MEMORY_INERT.includes(p.id) || p.id === 'coinflip',
    })),
    by_game: {},
  };

  for (const game of GAMES) {
    const g = rows.filter((r) => r.game === game);
    const rec = S.pairwise(g, ids);
    const { ratings } = S.bradleyTerry(rec);
    const acc = perAgent(g, ids);

    console.log(`  bootstrapping ${game} (${REPLICATES} replicates)…`);
    const reps = S.clusterBootstrap(g, ids, {
      replicates: REPLICATES, seed: MASTER_SEED + game.length, statistic: replicateStatistic,
    });

    const ratingCI = ids.map((_, i) => S.ci(reps.map((r) => r.ratings[i])));
    const contrastCI = {};
    for (const k of Object.keys(reps[0].contrasts)) {
      const samples = reps.map((r) => r.contrasts[k]);
      contrastCI[k] = { ...S.ci(samples), mean: S.mean(samples) };
    }
    // Primary contrasts are paired on opponent; the unpaired figures above are
    // retained only so the gain in precision is visible in the output.
    const paired = {};
    for (const p of [...MEMORY_USERS, ...MEMORY_INERT]) {
      paired[p] = {
        M3_M0: S.pairedContrast(g, `${p}-M3`, `${p}-M0`, { seed: MASTER_SEED + 1 }),
        M1_M0: S.pairedContrast(g, `${p}-M1`, `${p}-M0`, { seed: MASTER_SEED + 2 }),
        M2_M1: S.pairedContrast(g, `${p}-M2`, `${p}-M1`, { seed: MASTER_SEED + 3 }),
        M3_M2: S.pairedContrast(g, `${p}-M3`, `${p}-M2`, { seed: MASTER_SEED + 4 }),
      };
    }
    const etaPoint = S.twoWayEta(seriesObservations(g));
    const etaCI = {};
    for (const k of Object.keys(etaPoint)) {
      if (k === 'n') continue;
      etaCI[k] = S.ci(reps.map((r) => r.eta[k]));
    }
    const cyc = S.cyclicity(rec, ratings);

    results.by_game[game] = {
      standings: ids.map((id, i) => {
        const a = acc.get(id);
        const w = S.wilson(a.w + 0.5 * a.d, a.n);
        const agent = roster[i];
        return {
          id, label: agent.label, persona: agent.personaId, tier: agent.tier,
          rating: ratings[i], rating_lo: ratingCI[i].lo, rating_hi: ratingCI[i].hi,
          matches: a.n, wins: a.w, draws: a.d, losses: a.l,
          score_rate: scoreRate(a) * 100,
          score_rate_lo: w.lo * 100, score_rate_hi: w.hi * 100,
          mean_points: a.points / a.n,
          no_deal_rate: a.effN ? (a.noDeals / a.effN) * 100 : null,
          efficiency: a.effN ? a.effSum / a.effN : null,
          deal_win_rate: a.dealN ? (a.dealWins / a.dealN) * 100 : null,
          mean_share_given_deal: a.dealN ? a.shareSum / a.dealN : null,
        };
      }).sort((x, y) => y.rating - x.rating),
      head_to_head: ids.map((id, i) => ({
        id,
        vs: ids.map((_, j) => (i === j || rec[i][j].n === 0
          ? null
          : ((rec[i][j].w + 0.5 * rec[i][j].d) / rec[i][j].n) * 100)),
      })),
      memory_ablation: buildAblation(acc, contrastCI, paired),
      variance_decomposition: { point: etaPoint, ci: etaCI },
      cyclicity: {
        ...cyc,
        cyclic_fraction_ci: S.ci(reps.map((r) => r.cyclic_fraction)),
        cyclic_triad_rate_ci: S.ci(reps.map((r) => r.cyclic_triad_rate)),
      },
      seat_advantage: seatAdvantage(g),
    };
  }

  results.learning_curves = learningCurves(rows);
  results.cross_game = crossGame(results, ids);
  results.vault_economics = vaultEconomics(rows.filter((r) => r.game === 'vault-split'), ids, roster);
  {
    // Correlations over the 24 factorial agents; Coinflip is excluded because a
    // random player creates value only by accident and would flatter the trend.
    const a = results.vault_economics.agents.filter((x) => x.persona !== 'coinflip');
    results.vault_economics_correlations = {
      n: a.length,
      creation_claiming: S.spearman(a.map((x) => x.creation), a.map((x) => x.claiming)),
      creation_score: S.spearman(a.map((x) => x.creation), a.map((x) => x.score_rate)),
      claiming_score: S.spearman(a.map((x) => x.claiming), a.map((x) => x.score_rate)),
    };
  }
  results.impasse_counterfactual = impasseCounterfactual(
    rows.filter((r) => r.game === 'vault-split'), ids, roster,
  );

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  writeCsv(path.join(OUT, 'matches.csv'), rows);
  console.log(`\nWrote ${path.join(OUT, 'results.json')} and matches.csv (${rows.length} rows)`);
  return results;
}

function buildAblation(acc, contrastCI, paired) {
  const out = [];
  for (const p of [...PERSONAS].map((x) => x.id)) {
    const cells = MEMORY_TIERS.map((t) => {
      const a = acc.get(`${p}-${t.code}`);
      const w = S.wilson(a.w + 0.5 * a.d, a.n);
      return {
        tier: t.tier, code: t.code,
        score_rate: scoreRate(a) * 100,
        lo: w.lo * 100, hi: w.hi * 100,
        no_deal_rate: a.effN ? (a.noDeals / a.effN) * 100 : null,
        mean_share_given_deal: a.dealN ? a.shareSum / a.dealN : null,
      };
    });
    out.push({
      persona: p,
      memory_inert: MEMORY_INERT.includes(p),
      cells,
      m3_minus_m0: paired[p].M3_M0,
      m3_minus_m0_unpaired: contrastCI[p],
      steps: {
        M1_M0: paired[p].M1_M0,
        M2_M1: paired[p].M2_M1,
        M3_M2: paired[p].M3_M2,
      },
    });
  }
  return out;
}

function seatAdvantage(rows) {
  let a = 0, b = 0, d = 0;
  for (const r of rows) {
    if (r.winner === 'A') a++; else if (r.winner === 'B') b++; else d++;
  }
  const n = rows.length;
  const w = S.wilson(a + 0.5 * d, n);
  return {
    seat_a_score_rate: ((a + 0.5 * d) / n) * 100,
    lo: w.lo * 100, hi: w.hi * 100, draws: d, n,
  };
}

function crossGame(results, ids) {
  const rank = (game) => {
    const m = new Map(results.by_game[game].standings.map((s) => [s.id, s.rating]));
    return ids.map((id) => m.get(id));
  };
  const a = rank(GAMES[0]);
  const b = rank(GAMES[1]);
  return {
    spearman: S.spearman(a, b),
    per_agent: ids.map((id, i) => ({ id, [GAMES[0]]: a[i], [GAMES[1]]: b[i] })),
  };
}

// Value creation vs value claiming — the two axes negotiation research treats as
// distinct, measured here directly. Efficiency is joint value banked over the
// most any split could have produced given both private valuations.
function vaultEconomics(rows, ids, roster) {
  const acc = perAgent(rows, ids);
  const byId = new Map(roster.map((a) => [a.id, a]));
  const dealt = rows.filter((r) => !r.no_deal);
  const surplus = dealt.map((r) => (r.max_joint_value > 100
    ? (r.joint_value - 100) / (r.max_joint_value - 100) : null)).filter((x) => x !== null);
  return {
    matches: rows.length,
    no_deal_rate: (rows.reduce((a, r) => a + r.no_deal, 0) / rows.length) * 100,
    mean_efficiency: S.mean(rows.map((r) => r.efficiency)),
    mean_efficiency_given_deal: S.mean(dealt.map((r) => r.efficiency)),
    mean_max_joint: S.mean(rows.map((r) => r.max_joint_value)),
    mean_joint_given_deal: S.mean(dealt.map((r) => r.joint_value)),
    integrative_surplus_captured: S.mean(surplus),
    agents: ids.map((id) => {
      const a = acc.get(id);
      return {
        id, label: byId.get(id).label, persona: byId.get(id).personaId, tier: byId.get(id).tier,
        creation: a.effN ? a.effSum / a.effN : null,          // pie grown
        claiming: a.dealN ? a.shareSum / a.dealN : null,      // slice taken
        score_rate: scoreRate(a) * 100,
        no_deal_rate: a.effN ? (a.noDeals / a.effN) * 100 : null,
      };
    }),
  };
}

function writeCsv(file, rows) {
  const cols = ['game', 'series', 'rep', 'seed', 'agent_a', 'agent_b', 'score_a', 'score_b',
    'winner', 'winner_id', 'no_deal', 'turns_used', 'joint_value', 'max_joint_value',
    'efficiency', 'share_a', 'accepted_by', 'protocol_errors'];
  const out = [cols.join(',')];
  for (const r of rows) {
    out.push(cols.map((c) => {
      const v = r[c];
      if (v === null || v === undefined) return '';
      return typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(6)) : v;
    }).join(','));
  }
  fs.writeFileSync(file, out.join('\n'));
}

if (require.main === module) run();
module.exports = { run };
