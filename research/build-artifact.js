'use strict';

// Builds the shareable findings page: extracts a compact payload from
// out/results.json and inlines it into artifact-template.html at __DATA__.
// The page therefore carries the same numbers as RESULTS.md by construction.

const fs = require('node:fs');
const path = require('node:path');

const R = require('./out/results.json');
const TEMPLATE = path.join(__dirname, 'artifact-template.html');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'findings.html');

const GAMES = ['vault-split', 'front-lines'];
const GAME_NAME = { 'vault-split': 'Vault Split', 'front-lines': 'Front Lines' };
const ids = R.roster.map((a) => a.id);
const r3 = (x) => (x === null || x === undefined ? null : Number(x.toFixed(3)));
const r1 = (x) => (x === null || x === undefined ? null : Number(x.toFixed(1)));

// --- head-to-head, ordered by rating so the crosstable reads as a ranking ---
function matrix(game) {
  const g = R.by_game[game];
  const order = g.standings.map((s) => s.id);
  const pos = new Map(ids.map((id, i) => [id, i]));
  const H = g.head_to_head;
  return {
    order,
    labels: order.map((id) => R.roster.find((a) => a.id === id).label),
    ratings: order.map((id) => Math.round(g.standings.find((s) => s.id === id).rating)),
    cells: order.map((row) => order.map((col) => (row === col
      ? null
      : r1(H[pos.get(row)].vs[pos.get(col)])))),
  };
}

// --- the named cycle, recomputed with the same significance gate the paper uses ---
function namedCycle(game) {
  const g = R.by_game[game];
  const N = R.meta.reps_per_pair_per_game;
  const H = {};
  g.head_to_head.forEach((row, i) => { H[ids[i]] = row.vs; });
  const rating = Object.fromEntries(g.standings.map((s) => [s.id, s.rating]));
  const decisive = (a, b) => {
    const p = H[a][ids.indexOf(b)];
    if (p === null || p <= 50) return false;
    const z = 1.96, ph = p / 100, d = 1 + (z * z) / N;
    return (ph + (z * z) / (2 * N) - z * Math.sqrt((ph * (1 - ph)) / N + (z * z) / (4 * N * N))) / d > 0.5;
  };
  let best = null;
  for (const A of ids) for (const B of ids) for (const C of ids) {
    if (A === B || B === C || A === C) continue;
    if (!(decisive(A, B) && decisive(B, C) && decisive(C, A))) continue;
    const inv = Math.max(rating[B] - rating[A], rating[C] - rating[B], rating[A] - rating[C]);
    if (inv > 0 && (!best || inv > best.inversion)) best = { nodes: [A, B, C], inversion: inv };
  }
  if (!best) return null;
  const [A, B, C] = best.nodes;
  const lab = (id) => R.roster.find((a) => a.id === id).label;
  return {
    inversion: Math.round(best.inversion),
    nodes: best.nodes.map((id) => ({ id, label: lab(id), rating: Math.round(rating[id]) })),
    edges: [[A, B], [B, C], [C, A]].map(([x, y]) => ({
      from: lab(x), to: lab(y),
      rate: r1(H[x][ids.indexOf(y)]),
      gap: Math.round(rating[x] - rating[y]),
    })),
  };
}

const st = (game, id) => R.by_game[game].standings.find((s) => s.id === id);

const data = {
  meta: {
    matches: R.meta.matches,
    agents: R.meta.agents,
    reps: R.meta.reps_per_pair_per_game,
    seed: R.meta.master_seed,
    seconds: r1(R.meta.sim_seconds),
    protocolErrors: R.meta.protocol_errors,
    replicates: R.meta.bootstrap_replicates,
    generated: R.meta.generated_at.slice(0, 10),
    node: R.meta.node_version,
  },
  games: GAMES.map((g) => ({ key: g, name: GAME_NAME[g] })),
  personas: R.personas.map((p) => ({
    id: p.id, name: p.name, tagline: p.tagline, prompt: p.prompt,
    sensitivity: p.memory_sensitivity, inert: p.memory_inert,
  })),
  tiers: R.memory_tiers,
  matrix: Object.fromEntries(GAMES.map((g) => [g, matrix(g)])),
  standings: Object.fromEntries(GAMES.map((g) => [g, R.by_game[g].standings.map((s) => ({
    id: s.id, label: s.label, rating: Math.round(s.rating),
    lo: Math.round(s.rating_lo), hi: Math.round(s.rating_hi),
    score: r1(s.score_rate), points: r1(s.mean_points),
    noDeal: r1(s.no_deal_rate), share: r3(s.mean_share_given_deal),
  }))])),
  ablation: Object.fromEntries(GAMES.map((g) => [g, R.by_game[g].memory_ablation.map((a) => ({
    persona: a.persona,
    inert: a.memory_inert,
    cells: a.cells.map((c) => r1(c.score_rate)),
    steps: {
      M1_M0: pick(a.steps.M1_M0), M2_M1: pick(a.steps.M2_M1), M3_M2: pick(a.steps.M3_M2),
    },
    total: pick(a.m3_minus_m0),
  }))])),
  eta: Object.fromEntries(GAMES.map((g) => [g, {
    persona: r3(R.by_game[g].variance_decomposition.point.eta2_persona),
    memory: r3(R.by_game[g].variance_decomposition.point.eta2_memory),
    interaction: r3(R.by_game[g].variance_decomposition.point.eta2_interaction),
    residual: r3(R.by_game[g].variance_decomposition.point.eta2_residual),
  }])),
  cyclicity: Object.fromEntries(GAMES.map((g) => {
    const c = R.by_game[g].cyclicity;
    return [g, {
      residual: r1(c.cyclic_fraction * 100),
      noise: r1(c.noise_fraction * 100),
      excess: r1(c.excess_cyclic_fraction * 100),
      decisive: c.decisive_cyclic_triads,
      maxInversion: Math.round(c.max_rating_inversion),
      triads: c.triads,
    }];
  })),
  cycle: namedCycle('front-lines'),
  seat: Object.fromEntries(GAMES.map((g) => [g, {
    a: r1(R.by_game[g].seat_advantage.seat_a_score_rate),
    lo: r1(R.by_game[g].seat_advantage.lo),
    hi: r1(R.by_game[g].seat_advantage.hi),
    n: R.by_game[g].seat_advantage.n,
  }])),
  shark: ['M0', 'M1', 'M2', 'M3'].map((t) => {
    const s = st('vault-split', `shark-${t}`);
    return { tier: t, score: r1(s.score_rate), share: r3(s.mean_share_given_deal), noDeal: r1(s.no_deal_rate), points: r1(s.mean_points) };
  }),
  economics: {
    ...Object.fromEntries(['no_deal_rate', 'mean_max_joint', 'mean_joint_given_deal']
      .map((k) => [k, r1(R.vault_economics[k])])),
    efficiency: r1(R.vault_economics.mean_efficiency_given_deal * 100),
    surplus: r1(R.vault_economics.integrative_surplus_captured * 100),
    correlations: {
      creationClaiming: r3(R.vault_economics_correlations.creation_claiming),
      creationScore: r3(R.vault_economics_correlations.creation_score),
      claimingScore: r3(R.vault_economics_correlations.claiming_score),
    },
    agents: R.vault_economics.agents
      .filter((a) => a.tier === 0 || a.tier === 3)
      .map((a) => ({
        label: a.label, persona: a.persona, tier: a.tier,
        creation: r1(a.creation * 100), claiming: r1(a.claiming * 100),
        score: r1(a.score_rate), noDeal: r1(a.no_deal_rate),
      })),
  },
  crossGame: {
    spearman: r3(R.cross_game.spearman),
    agents: (() => {
      const v = new Map(R.by_game['vault-split'].standings.map((s, i) => [s.id, i + 1]));
      const b = new Map(R.by_game['front-lines'].standings.map((s, i) => [s.id, i + 1]));
      return R.roster.map((a) => ({
        label: a.label, persona: a.persona, tier: a.tier,
        vault: v.get(a.id), lines: b.get(a.id),
      }));
    })(),
  },
  impasse: {
    spearman: r3(R.impasse_counterfactual.spearman),
    movers: R.impasse_counterfactual.agents
      .filter((a) => Math.abs(a.rank_shift) >= 3)
      .map((a) => ({
        label: a.label,
        draw: Math.round(a.rating_impasse_as_draw),
        loss: Math.round(a.rating_impasse_as_loss),
        rankDraw: a.rank_impasse_as_draw,
        rankLoss: a.rank_impasse_as_loss,
      })),
  },
  learning: Object.fromEntries(GAMES.map((g) => [g, Object.fromEntries(
    ['M0', 'M1', 'M2', 'M3'].map((t) => [t, {
      first: r1(R.learning_curves[g][t].first_encounter),
      early: r1(R.learning_curves[g][t].reps_1_4),
      mid: r1(R.learning_curves[g][t].reps_5_19),
      settled: r1(R.learning_curves[g][t].settled),
      slope: r3(R.learning_curves[g][t].slope_after_20),
    }]),
  )])),
};

function pick(c) {
  return { mean: r1(c.mean), lo: r1(c.lo), hi: r1(c.hi), sig: !!c.significant };
}

const template = fs.readFileSync(TEMPLATE, 'utf8');
if (!template.includes('__DATA__')) throw new Error('template is missing the __DATA__ token');
const json = JSON.stringify(data);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, template.replace('__DATA__', json));
console.log(`Wrote ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB, payload ${(json.length / 1024).toFixed(0)} KB)`);
