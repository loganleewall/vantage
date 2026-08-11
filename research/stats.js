'use strict';

const { mulberry32 } = require('./rng');

// ---------------------------------------------------------------------------
// Interval estimates
// ---------------------------------------------------------------------------

// Wilson score interval — behaves at the extremes where the normal
// approximation falls apart, which matters because Coinflip is near 0.
function wilson(successes, n, z = 1.96) {
  if (n === 0) return { lo: 0, hi: 1, p: 0 };
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { p, lo: Math.max(0, (c - s) / d), hi: Math.min(1, (c + s) / d) };
}

function quantile(sorted, q) {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function ci(samples, alpha = 0.05) {
  const s = [...samples].sort((a, b) => a - b);
  return { lo: quantile(s, alpha / 2), hi: quantile(s, 1 - alpha / 2) };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

// ---------------------------------------------------------------------------
// Pairwise records
// ---------------------------------------------------------------------------

// Symmetric pairwise tally. `rec[i][j] = {w,d,n}` is i's record against j.
function pairwise(rows, ids) {
  const idx = new Map(ids.map((id, i) => [id, i]));
  const rec = ids.map(() => ids.map(() => ({ w: 0, d: 0, n: 0 })));
  for (const r of rows) {
    const i = idx.get(r.agent_a);
    const j = idx.get(r.agent_b);
    if (i === undefined || j === undefined) continue;
    rec[i][j].n++; rec[j][i].n++;
    if (r.winner === 'draw') { rec[i][j].d++; rec[j][i].d++; }
    else if (r.winner === 'A') { rec[i][j].w++; }
    else { rec[j][i].w++; }
  }
  return rec;
}

// ---------------------------------------------------------------------------
// Bradley-Terry strengths, fitted by the standard MM algorithm.
//
// A sequential Elo pass would give a different answer depending on the order
// matches happened to be played; the maximum-likelihood fit does not, which is
// what makes ratings here comparable across bootstrap replicates. Draws count
// half. A weak prior (`alpha` pseudo-matches against a fictitious average
// opponent) keeps an agent that never wins from diverging to minus infinity.
// ---------------------------------------------------------------------------
function bradleyTerry(rec, { iterations = 300, alpha = 1, tol = 1e-10 } = {}) {
  const n = rec.length;
  let p = new Array(n).fill(1);
  for (let it = 0; it < iterations; it++) {
    const next = new Array(n).fill(1);
    let delta = 0;
    for (let i = 0; i < n; i++) {
      let wins = alpha;
      let denom = (2 * alpha) / (p[i] + 1);
      for (let j = 0; j < n; j++) {
        if (i === j || rec[i][j].n === 0) continue;
        wins += rec[i][j].w + 0.5 * rec[i][j].d;
        denom += rec[i][j].n / (p[i] + p[j]);
      }
      next[i] = denom > 0 ? wins / denom : p[i];
    }
    // Normalise to geometric mean 1 so the scale cannot drift between iterations.
    let logSum = 0;
    for (let i = 0; i < n; i++) logSum += Math.log(next[i]);
    const g = Math.exp(logSum / n);
    for (let i = 0; i < n; i++) {
      next[i] /= g;
      delta = Math.max(delta, Math.abs(next[i] - p[i]));
    }
    p = next;
    if (delta < tol) break;
  }
  // Elo scale, centred on 1500. A 400-point gap is 10:1 odds, as usual.
  const ratings = p.map((x) => 1500 + 400 * Math.log10(x));
  const m = mean(ratings);
  return { p, ratings: ratings.map((r) => r - m + 1500) };
}

// ---------------------------------------------------------------------------
// Cluster bootstrap.
//
// Matches inside one series are NOT independent — that is the whole point of
// the memory conditions, since match k trains the dossier that match k+1 uses.
// Resampling individual matches would therefore understate every interval.
// The resampling unit is the series (one game, one pair, all repetitions).
// ---------------------------------------------------------------------------
function clusterBootstrap(rows, ids, { replicates = 400, seed = 4242, statistic } = {}) {
  const bySeries = new Map();
  for (const r of rows) {
    if (!bySeries.has(r.series)) bySeries.set(r.series, []);
    bySeries.get(r.series).push(r);
  }
  const series = [...bySeries.values()];
  const rng = mulberry32(seed);
  const out = [];
  for (let b = 0; b < replicates; b++) {
    const sample = [];
    for (let k = 0; k < series.length; k++) {
      const chunk = series[Math.floor(rng() * series.length)];
      for (const r of chunk) sample.push(r);
    }
    out.push(statistic(sample, ids));
  }
  return out;
}

function ratingsOf(rows, ids) {
  return bradleyTerry(pairwise(rows, ids)).ratings;
}

// ---------------------------------------------------------------------------
// Paired contrast between two agents that differ only in memory tier.
//
// The two agents face an identical field, so comparing their overall score
// rates throws away the pairing and lets opponent-difficulty variance swamp the
// effect. Differencing within opponent removes that variance entirely; the
// resampling unit becomes the opponent, which is also the level the effect is
// meant to generalise over. This is a within-subjects design and it is worth
// roughly an order of magnitude in precision here.
// ---------------------------------------------------------------------------
function pairedContrast(rows, hiId, loId, { replicates = 2000, seed = 99 } = {}) {
  const tally = new Map(); // opponent -> {hi:{s,n}, lo:{s,n}}
  for (const r of rows) {
    for (const [id, seat] of [[r.agent_a, 'A'], [r.agent_b, 'B']]) {
      const which = id === hiId ? 'hi' : id === loId ? 'lo' : null;
      if (!which) continue;
      const opponent = seat === 'A' ? r.agent_b : r.agent_a;
      if (opponent === hiId || opponent === loId) continue; // not a common opponent
      if (!tally.has(opponent)) tally.set(opponent, { hi: { s: 0, n: 0 }, lo: { s: 0, n: 0 } });
      const t = tally.get(opponent)[which];
      t.n++;
      t.s += r.winner === 'draw' ? 0.5 : (r.winner === seat ? 1 : 0);
    }
  }
  const diffs = [];
  const perOpponent = [];
  for (const [opponent, t] of tally) {
    if (!t.hi.n || !t.lo.n) continue;
    const d = (t.hi.s / t.hi.n - t.lo.s / t.lo.n) * 100;
    diffs.push(d);
    perOpponent.push({ opponent, delta: d, hi: (t.hi.s / t.hi.n) * 100, lo: (t.lo.s / t.lo.n) * 100 });
  }
  const rng = mulberry32(seed);
  const boot = [];
  for (let b = 0; b < replicates; b++) {
    let sum = 0;
    for (let k = 0; k < diffs.length; k++) sum += diffs[Math.floor(rng() * diffs.length)];
    boot.push(sum / diffs.length);
  }
  const interval = ci(boot);
  return {
    mean: mean(diffs),
    lo: interval.lo,
    hi: interval.hi,
    opponents: diffs.length,
    significant: interval.lo > 0 || interval.hi < 0,
    per_opponent: perOpponent.sort((a, b) => b.delta - a.delta),
  };
}

// ---------------------------------------------------------------------------
// How much of the result matrix is a single skill axis, and how much is not?
//
// Any rating system asserts that strength is one number. The empirical win-rate
// matrix, recentred, is skew-symmetric: A = P - 1/2. The part a rating can
// explain is T, the matrix the fitted Bradley-Terry model predicts. Whatever is
// left, C = A - T, is rock-paper-scissors: real, repeatable structure that no
// scalar rating can represent. Reporting ||C||^2 / ||A||^2 is reporting the
// fraction of competitive structure the leaderboard is throwing away.
// ---------------------------------------------------------------------------
function cyclicity(rec, ratings) {
  const n = rec.length;
  let normA = 0, normT = 0, normC = 0, noise = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j || rec[i][j].n === 0) continue;
      const p = (rec[i][j].w + 0.5 * rec[i][j].d) / rec[i][j].n;
      const a = p - 0.5;
      const t = 1 / (1 + 10 ** ((ratings[j] - ratings[i]) / 400)) - 0.5;
      normA += a * a; normT += t * t; normC += (a - t) * (a - t);
      // Each head-to-head rate is itself an estimate. Its sampling variance
      // lands in the residual and would be mistaken for cyclic structure, so
      // the residual has to be read against this floor rather than against zero.
      noise += (p * (1 - p)) / rec[i][j].n;
    }
  }
  // Triad census: an unambiguous, model-free count of rock-paper-scissors.
  // `beats` uses the raw sign; `decisive` additionally requires the edge to be
  // separated from a coin flip, which is what makes a named cycle reproducible.
  let triads = 0, cyclic = 0, decisiveCyclic = 0, maxInversion = 0;
  const beats = (i, j) => (rec[i][j].n > 0
    ? (rec[i][j].w + 0.5 * rec[i][j].d) / rec[i][j].n > 0.5
    : false);
  const decisive = (i, j) => {
    if (rec[i][j].n === 0) return false;
    const p = (rec[i][j].w + 0.5 * rec[i][j].d) / rec[i][j].n;
    return p > 0.5 && wilson(p * rec[i][j].n, rec[i][j].n).lo > 0.5;
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        triads++;
        const ij = beats(i, j), jk = beats(j, k), ki = beats(k, i);
        const ji = beats(j, i), kj = beats(k, j), ik = beats(i, k);
        if ((ij && jk && ki) || (ji && ik && kj)) cyclic++;
        const fwd = decisive(i, j) && decisive(j, k) && decisive(k, i);
        const bwd = decisive(j, i) && decisive(i, k) && decisive(k, j);
        if (fwd || bwd) {
          decisiveCyclic++;
          const inv = fwd
            ? Math.max(ratings[j] - ratings[i], ratings[k] - ratings[j], ratings[i] - ratings[k])
            : Math.max(ratings[i] - ratings[j], ratings[k] - ratings[i], ratings[j] - ratings[k]);
          if (inv > maxInversion) maxInversion = inv;
        }
      }
    }
  }
  return {
    energy_total: normA,
    energy_transitive: normT,
    energy_cyclic: normC,
    energy_noise_floor: noise,
    cyclic_fraction: normA > 0 ? normC / normA : 0,
    noise_fraction: normA > 0 ? noise / normA : 0,
    // Cyclic structure in excess of what sampling noise alone would produce.
    excess_cyclic_fraction: normA > 0 ? Math.max(0, normC - noise) / normA : 0,
    triads,
    cyclic_triads: cyclic,
    cyclic_triad_rate: triads > 0 ? cyclic / triads : 0,
    decisive_cyclic_triads: decisiveCyclic,
    max_rating_inversion: maxInversion,
    random_expectation: 0.25, // a coin-flip tournament produces cyclic triads 1/4 of the time
  };
}

// ---------------------------------------------------------------------------
// Two-way variance decomposition over the 6 x 4 persona x memory design.
//
// The observation unit is one agent's score rate in one series, which gives
// replication inside every cell and lets the persona x memory interaction be
// separated from residual variation. Each series contributes an observation to
// both of its agents, so the observations are not fully independent; the
// reported intervals come from the cluster bootstrap rather than from an F
// distribution for exactly that reason.
// ---------------------------------------------------------------------------
function twoWayEta(observations) {
  const grand = mean(observations.map((o) => o.y));
  const ss = (arr, m) => arr.reduce((a, y) => a + (y - m) ** 2, 0);
  const total = ss(observations.map((o) => o.y), grand);

  const group = (key) => {
    const g = new Map();
    for (const o of observations) {
      const k = key(o);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(o.y);
    }
    return g;
  };
  const byP = group((o) => o.persona);
  const byT = group((o) => o.tier);
  const byPT = group((o) => `${o.persona}|${o.tier}`);

  let ssP = 0, ssT = 0, ssI = 0;
  for (const [, ys] of byP) ssP += ys.length * (mean(ys) - grand) ** 2;
  for (const [, ys] of byT) ssT += ys.length * (mean(ys) - grand) ** 2;
  for (const [k, ys] of byPT) {
    const [p, t] = k.split('|');
    const eff = mean(ys) - mean(byP.get(p)) - mean(byT.get(Number(t))) + grand;
    ssI += ys.length * eff ** 2;
  }
  const ssE = Math.max(0, total - ssP - ssT - ssI);
  return {
    n: observations.length,
    eta2_persona: total > 0 ? ssP / total : 0,
    eta2_memory: total > 0 ? ssT / total : 0,
    eta2_interaction: total > 0 ? ssI / total : 0,
    eta2_residual: total > 0 ? ssE / total : 0,
  };
}

// Spearman rank correlation — used to ask whether the two games rank the field
// the same way. If they do not, "arena skill" is not one quantity.
function spearman(a, b) {
  const rank = (xs) => {
    const order = xs.map((x, i) => ({ x, i })).sort((u, v) => u.x - v.x);
    const r = new Array(xs.length);
    let i = 0;
    while (i < order.length) {
      let j = i;
      while (j + 1 < order.length && order[j + 1].x === order[i].x) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[order[k].i] = avg;
      i = j + 1;
    }
    return r;
  };
  const ra = rank(a), rb = rank(b);
  const ma = mean(ra), mb = mean(rb);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < ra.length; i++) {
    num += (ra[i] - ma) * (rb[i] - mb);
    da += (ra[i] - ma) ** 2;
    db += (rb[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db);
}

function olsSlope(xs, ys) {
  const mx = mean(xs), my = mean(ys);
  let num = 0, den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den === 0 ? 0 : num / den;
}

module.exports = {
  wilson, ci, quantile, mean, pairwise, bradleyTerry, clusterBootstrap,
  ratingsOf, pairedContrast, cyclicity, twoWayEta, spearman, olsSlope,
};
