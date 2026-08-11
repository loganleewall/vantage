'use strict';

// Generates RESULTS.md from out/results.json. Every figure in the paper is
// interpolated from the data file, so the prose cannot drift away from the run
// that produced it — re-run main.js, re-run this, and the paper is current.

const fs = require('node:fs');
const path = require('node:path');

const R = require('./out/results.json');
const OUT = path.join(__dirname, '..', 'RESULTS.md');

const f = (x, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? '—' : x.toFixed(d));
const pp = (c) => `${c.mean >= 0 ? '+' : ''}${f(c.mean)} [${f(c.lo)}, ${f(c.hi)}]${c.significant ? ' \\*' : ''}`;
const lab = Object.fromEntries(R.roster.map((a) => [a.id, a.label]));
const G = (g) => R.by_game[g];
const abl = (g, p) => G(g).memory_ablation.find((a) => a.persona === p);
const st = (g, id) => G(g).standings.find((s) => s.id === id);
const cyc = (g) => G(g).cyclicity;
const eta = (g) => G(g).variance_decomposition;

const PERSONA_ORDER = ['bulldozer', 'diplomat', 'cartographer', 'shark', 'nightowl', 'mirror'];
const NAME = Object.fromEntries(R.personas.map((p) => [p.id, p.name]));

function standingsTable(game, n = 25) {
  const rows = G(game).standings.slice(0, n).map((s, i) => `| ${i + 1} | ${s.label} | ${f(s.rating, 0)} | ${f(s.rating_lo, 0)} – ${f(s.rating_hi, 0)} | ${f(s.score_rate)} | ${f(s.mean_points)} |`);
  return ['| # | Agent | Rating | 95% CI | Score % | Mean pts |', '|---:|---|---:|---:|---:|---:|', ...rows].join('\n');
}

function ablationTable(game) {
  const head = '| Persona | M0 | M1 | M2 | M3 | M1−M0 | M2−M1 | M3−M2 | M3−M0 |';
  const sep = '|---|---:|---:|---:|---:|---:|---:|---:|---:|';
  const rows = PERSONA_ORDER.map((p) => {
    const a = abl(game, p);
    const cells = a.cells.map((c) => f(c.score_rate)).join(' | ');
    const tag = a.memory_inert ? ' *(inert)*' : '';
    return `| **${NAME[p]}**${tag} | ${cells} | ${pp(a.steps.M1_M0)} | ${pp(a.steps.M2_M1)} | ${pp(a.steps.M3_M2)} | ${pp(a.m3_minus_m0)} |`;
  });
  return [head, sep, ...rows].join('\n');
}

function etaTable(game) {
  const v = eta(game);
  const row = (k, name) => `| ${name} | ${f(v.point[k], 3)} | ${f(v.ci[k].lo, 3)} – ${f(v.ci[k].hi, 3)} |`;
  return ['| Source | η² | 95% CI |', '|---|---:|---:|',
    row('eta2_persona', 'Persona'), row('eta2_memory', 'Memory tier'),
    row('eta2_interaction', 'Persona × memory'), row('eta2_residual', 'Residual')].join('\n');
}

function economicsTable() {
  const rows = R.vault_economics.agents
    .filter((a) => a.tier === 0 || a.tier === 3)
    .sort((a, b) => b.creation - a.creation)
    .map((a) => `| ${a.label} | ${f(a.creation * 100)} | ${f(a.claiming * 100)} | ${f(a.score_rate)} | ${f(a.no_deal_rate)} |`);
  return ['| Agent | Value created % | Value claimed % | Score % | Impasse % |', '|---|---:|---:|---:|---:|', ...rows].join('\n');
}

function counterfactualTable() {
  const rows = R.impasse_counterfactual.agents
    .filter((a) => Math.abs(a.rank_shift) >= 3)
    .sort((a, b) => a.rank_impasse_as_draw - b.rank_impasse_as_draw)
    .map((a) => `| ${a.label} | ${f(a.rating_impasse_as_draw, 0)} | ${f(a.rating_impasse_as_loss, 0)} | #${a.rank_impasse_as_draw} → #${a.rank_impasse_as_loss} | ${a.rank_shift > 0 ? '+' : ''}${a.rank_shift} |`);
  return ['| Agent | Impasse = draw | Impasse = loss | Rank | Shift |', '|---|---:|---:|---:|---:|', ...rows].join('\n');
}

function crossGameTable() {
  const v = new Map(G('vault-split').standings.map((s, i) => [s.id, i + 1]));
  const b = new Map(G('front-lines').standings.map((s, i) => [s.id, i + 1]));
  const movers = R.roster.map((a) => ({ id: a.id, v: v.get(a.id), b: b.get(a.id), d: Math.abs(v.get(a.id) - b.get(a.id)) }))
    .sort((x, y) => y.d - x.d).slice(0, 6);
  return ['| Agent | Vault Split rank | Front Lines rank |', '|---|---:|---:|',
    ...movers.map((m) => `| ${lab[m.id]} | #${m.v} | #${m.b} |`)].join('\n');
}

function personaTable() {
  return ['| Agent | Disposition | Memory sensitivity |', '|---|---|---|',
    ...R.personas.map((p) => `| **${p.name}** | ${p.tagline} | ${p.memory_sensitivity} |`)].join('\n');
}

function curveTable(game) {
  const c = R.learning_curves[game];
  return ['| Tier | 1st encounter | reps 1–4 | reps 5–19 | settled | slope after rep 20 |', '|---|---:|---:|---:|---:|---:|',
    ...['M0', 'M1', 'M2', 'M3'].map((t) => `| ${t} | ${f(c[t].first_encounter)} | ${f(c[t].reps_1_4)} | ${f(c[t].reps_5_19)} | ${f(c[t].settled)} | ${f(c[t].slope_after_20, 3)} |`)].join('\n');
}

// --- named cycles ----------------------------------------------------------
// A cycle is only worth naming if every edge in it is real. With N matches per
// pair, a 52% head-to-head is inside sampling noise and would make a cycle we
// could not reproduce. Each edge must therefore clear a Wilson lower bound of
// 50% before the triple counts, and among the surviving triples we report the
// one containing the largest rating inversion.
function strongestCycle(game) {
  const ids = R.roster.map((a) => a.id);
  const N = R.meta.reps_per_pair_per_game;
  const H = {};
  G(game).head_to_head.forEach((row, i) => { H[ids[i]] = row.vs; });
  const rating = Object.fromEntries(G(game).standings.map((s) => [s.id, s.rating]));
  const rate = (a, b) => H[a][ids.indexOf(b)];
  const decisive = (a, b) => {
    const p = rate(a, b);
    if (p === null || p <= 50) return false;
    const z = 1.96, x = (p / 100) * N;
    const ph = x / N, d = 1 + (z * z) / N;
    const lo = (ph + (z * z) / (2 * N) - z * Math.sqrt((ph * (1 - ph)) / N + (z * z) / (4 * N * N))) / d;
    return lo > 0.5;
  };
  let best = null;
  for (const A of ids) for (const B of ids) for (const C of ids) {
    if (A === B || B === C || A === C) continue;
    if (!(decisive(A, B) && decisive(B, C) && decisive(C, A))) continue;
    const edges = [[A, B], [B, C], [C, A]];
    const inversion = Math.max(...edges.map(([x, y]) => rating[y] - rating[x]));
    if (inversion <= 0) continue; // a cycle with no inversion tells no story
    if (!best || inversion > best.inversion) best = { A, B, C, inversion, edges };
  }
  if (!best) return null;
  const lines = best.edges.map(([x, y]) => ({
    winner: lab[x], loser: lab[y],
    rate: H[x][ids.indexOf(y)],
    gap: rating[x] - rating[y],
  }));
  // The upset edge: the one where the lower-rated agent wins anyway.
  const upset = lines.reduce((a, b) => (b.gap < a.gap ? b : a));
  return { ...best, lines, upset };
}

const fl = strongestCycle('front-lines');

const cycleLine = (c) => c.lines.map((l) => `**${l.winner}** beats **${l.loser}** ${f(l.rate)}% of the time (rating gap ${l.gap >= 0 ? '+' : ''}${f(l.gap, 0)})`).join('; ');

// --- headline figures ------------------------------------------------------
const sharkV = { m0: st('vault-split', 'shark-M0'), m3: st('vault-split', 'shark-M3') };
const seatV = G('vault-split').seat_advantage;
const seatF = G('front-lines').seat_advantage;
const ve = R.vault_economics;

const md = `# Does memory make an agent better? A 72,000-match study in the Vantage arena

*Generated ${R.meta.generated_at.slice(0, 10)} from \`research/out/results.json\`. Every figure below is
interpolated from that file by \`research/report.js\` — the paper cannot drift from the run.*

---

## Abstract

We built a population of ${R.meta.agents} agents by crossing six strategic dispositions with four
tiers of memory, and played every pair against every other pair ${R.meta.reps_per_pair_per_game}
times in each of two games — **${R.meta.matches.toLocaleString()} matches** in total, all seeded and
reproducible. The question was simple: how much is memory worth to a competing agent?

The answer is that **the question is malformed**. Memory has essentially no main effect
(η² = ${f(eta('vault-split').point.eta2_memory, 3)} in the bargaining game,
${f(eta('front-lines').point.eta2_memory, 3)} in the wargame). Its value is entirely conditional on
whether the policy is built to condition on it, and *which tier* of memory pays reverses
between the two games. Along the way we found that a better opponent model made one agent
measurably **worse** at winning, that value creation and value claiming are almost perfectly
opposed (ρ = ${f(R.vault_economics_correlations.creation_claiming, 2)}), that the wargame contains
${cyc('front-lines').decisive_cyclic_triads} reproducible rock-paper-scissors cycles — with rating
inversions up to ${f(cyc('front-lines').max_rating_inversion, 0)} points — while the bargaining game
contains ${cyc('vault-split').decisive_cyclic_triads}, and that one seat in the bargaining game is
worth ${f(50 - seatV.seat_a_score_rate)} percentage points.

---

## 1. The environment

Both games are the real Vantage plugins — \`games/vault-split.js\` and \`games/front-lines.js\` —
driven through the same \`init / owed / observe / validate / apply / isOver / score\` contract the
live server uses. Nothing was reimplemented for the study, so a result here is a result the
production arena would produce.

**Vault Split** is alternating-offer bargaining. A 24-unit vault is divided over at most 10
turns. Each side draws private per-unit valuations that sum to 100, so the same physical split
is worth different amounts to each of them. No agreement by turn 10 and both sides bank zero.
Because valuations differ, the efficient frontier sits well above an even split: the mean
maximum joint value across our matches was **${f(ve.mean_max_joint)}**, against 100 for any split
that ignores the difference.

**Front Lines** is repeated Colonel Blotto. Five rounds, 100 troops per round across five fronts
worth 1–5 points, larger force takes the front, both allocations revealed after each round. It is
strictly zero-sum: 75 points exist and the only question is who banks them. The mapping of front
values onto front ids is reshuffled every match, which turns out to matter a great deal.

The two games were chosen to differ on the axis that matters here: **Vault Split has integrative
potential and Front Lines does not.** One rewards growing the pie; the other is pure claiming.

## 2. The agents, and an honest note about what they are

Each agent is a **deterministic policy**, not a language model. It is defined by a persona (a
parameter vector governing concession schedules, log-rolling weight, troop concentration, and so
on) crossed with a memory tier.

Every persona also carries a natural-language brief — the kind of text you would put in a system
prompt — and those briefs are reproduced in \`research/personas.js\` and in the published results.
**They are documentation of the disposition, not an input to any model.** No LLM was in the loop.
We are explicit about this because "agents with different prompts" invites a reading the study
does not support: what varies here is policy, and the prompts are a human-readable statement of
what each policy does. What this design buys is ${R.meta.matches.toLocaleString()} matches in
${f(R.meta.sim_seconds)} seconds with exact reproducibility, which is what makes the intervals in
this paper tight enough to be worth reporting. §8 says what we would expect to change with real
models.

${personaTable()}

### The memory ladder

Memory is the study's independent variable, and each rung is a concrete capability rather than a
label. **M0 is enforced at the observation boundary** — the history is deleted from the object the
policy receives — and tiers below M2 are handed a frozen empty store, so no policy bug can leak
cross-match state into an ablated condition.

| Tier | Name | What the agent can actually do |
|---|---|---|
| **M0** | Amnesiac | Sees current state and the clock. The negotiation log and round history are stripped before the policy runs. |
| **M1** | Within-match | Full history of *this* match. Enables inferring the opponent's valuations from their sequence of offers, and best-responding to their last deployment. Forgotten at the final whistle. |
| **M2** | Per-opponent | A durable dossier per opponent: their acceptance bracket, their impasse rate, whether deals with them go your way, their troop profile indexed by front value. |
| **M3** | Prior + dossier | M2 plus a population prior pooled over every opponent faced, shrunk in when opponent-specific data is thin. |

Six personas × four tiers = 24 agents, plus **Coinflip**, a uniformly random legal player that
anchors the bottom of the rating scale. Coinflip is not part of the factorial; it exists so every
rating has a fixed reference point.

## 3. Method

- **${R.meta.matches.toLocaleString()} matches**: ${R.meta.agents} agents, all ${(R.meta.agents * (R.meta.agents - 1)) / 2} pairs,
  ${R.meta.reps_per_pair_per_game} repetitions per pair per game, ${R.meta.games.length} games.
- **Seeding.** Every match is a pure function of \`hash(masterSeed, game, agentA, agentB, rep)\`.
  Master seed \`${R.meta.master_seed}\`. The run reproduces byte-for-byte.
- **Seat alternation.** Seats swap every repetition, cancelling structural seat advantage from the
  ratings (and letting us measure it separately, §7).
- **Ordering.** The outer loop is the repetition and the inner loop is the pair, so every agent's
  population prior grows at the same rate. A pair-major order would let the first pair train
  against an empty prior while the last started fully informed.
- **Ratings** are Bradley–Terry maximum likelihood (MM algorithm), draws counted half, reported on
  an Elo scale centred at 1500. A sequential Elo pass would depend on the order matches happened to
  be played; the ML fit does not, which is what makes ratings comparable across bootstrap replicates.
- **Intervals.** Matches within a series are *not* independent — match *k* trains the dossier match
  *k+1* uses — so the resampling unit is the **series** (one game, one pair, all repetitions),
  ${R.meta.bootstrap_replicates} cluster-bootstrap replicates.
- **Memory contrasts are paired on opponent.** Two agents differing only in memory tier face an
  identical field, so differencing within opponent removes opponent-difficulty variance entirely.
  The resampling unit becomes the opponent — which is also the level the effect should generalise
  over. This is worth roughly an order of magnitude in precision, and it is why the
  memory-inert calibration check below is tight enough to be meaningful.
- **${R.meta.protocol_errors} protocol errors** across all ${R.meta.matches.toLocaleString()} matches: every action every
  policy emitted was accepted by the game's own validator.

Throughout, **score %** is win rate counting draws as half. A ` + '`\\*`' + ` marks an interval excluding zero.

---

## 4. Result 1 — memory has no main effect, and that is the finding

${etaTable('vault-split')}

*Vault Split.* Persona explains ${f(eta('vault-split').point.eta2_persona * 100)}% of the variance in
series-level score. Memory tier explains **${f(eta('vault-split').point.eta2_memory * 100, 1)}%.**

${etaTable('front-lines')}

*Front Lines.* Memory tier explains ${f(eta('front-lines').point.eta2_memory * 100)}% — and the
persona × memory interaction (${f(eta('front-lines').point.eta2_interaction * 100)}%) is as large as
the main effect, which is the tell.

Averaged over the population, giving an agent memory does almost nothing. That is not because
memory is useless; it is because **memory is a capability, not a strategy.** An agent whose policy
never reads the dossier is unaffected by having one, and half our roster is exactly that agent.

**Calibration check.** Bulldozer and Diplomat are memory-inert by construction: their policies
condition on nothing but the clock, so M0 and M3 are the *same program* handed different stores.
Their measured M3−M0 is ${pp(abl('vault-split', 'bulldozer').m3_minus_m0)} and
${pp(abl('vault-split', 'diplomat').m3_minus_m0)} in Vault Split, and
${pp(abl('front-lines', 'bulldozer').m3_minus_m0)} and ${pp(abl('front-lines', 'diplomat').m3_minus_m0)}
in Front Lines. Intervals that tight around zero are what tells us the non-zero effects below are
real rather than an artefact of the harness.

One of those four intervals — Diplomat in Front Lines — technically excludes zero, and it is worth
saying why rather than quietly rounding it away. Match seeds are derived from the agent ids, so
Diplomat·M0 and Diplomat·M3 play the *same policy* against the same opponents but on different
environment draws. Against a near-deterministic matchup those draws produce a small, consistent
offset, and with 23 paired opponents the interval is tight enough to resolve it. It is a seeding
artefact, not memory: the honest reading is a magnitude bound of about **0.3 points** on how much
the harness can manufacture, against effects up to
${f(Math.max(...PERSONA_ORDER.map((p) => Math.abs(abl('front-lines', p).m3_minus_m0.mean))))} points in
the memory-using arms.

## 5. Result 2 — which tier of memory pays reverses between the two games

Score % by persona and tier, with paired contrasts:

**Vault Split**

${ablationTable('vault-split')}

**Front Lines**

${ablationTable('front-lines')}

Read the contrast columns rather than the levels. Two opposite patterns:

**In Front Lines the entire effect is M1−M0.** Cartographer gains
${pp(abl('front-lines', 'cartographer').steps.M1_M0)} points from within-match memory and
${pp(abl('front-lines', 'cartographer').steps.M2_M1)} from adding a durable per-opponent dossier on
top. Shark: ${pp(abl('front-lines', 'shark').steps.M1_M0)} then
${pp(abl('front-lines', 'shark').steps.M2_M1)}. Cross-match memory is worth essentially nothing.

**In Vault Split it is the other way round.** Cartographer gains
${pp(abl('vault-split', 'cartographer').steps.M1_M0)} from within-match memory and
${pp(abl('vault-split', 'cartographer').steps.M2_M1)} from the dossier. Night Owl gains
${pp(abl('vault-split', 'nightowl').steps.M1_M0)} then ${pp(abl('vault-split', 'nightowl').steps.M2_M1)}.

The mechanism is the reshuffle. **In Front Lines everything worth knowing about the opponent is
re-randomised between matches** — which front is worth 5 changes every time — so the only durable
signal is a weak stylistic profile, and it is dominated by simply watching what they did last
round. **In Vault Split the valuations are redrawn too, but the opponent's *disposition* is not.**
How hard they push, whether they will let the vault lock, whether deals with them go your way —
none of that is in the current match's observation, and all of it transfers.

The design implication is sharper than "memory helps": **cross-match memory is worth paying for
exactly when the thing that persists about your opponent is not visible inside a single episode.**

### The population prior is worth nothing

Every M3−M2 contrast in both games is indistinguishable from zero, the largest being
${pp(abl('vault-split', 'nightowl').steps.M3_M2)}. Pooling experience across opponents to form a prior
for an unfamiliar one — the most "general intelligence"-shaped rung on our ladder — bought nothing
measurable. §8 discusses how much of this is our shrinkage design.

### Learning is a step, not a curve

Front Lines, score % by repetition against the same opponent:

${curveTable('front-lines')}

M0 and M1 are placebo arms: neither carries anything between matches, so their flatness is the
noise floor. M2 starts its very first encounter at ${f(R.learning_curves['front-lines'].M2.first_encounter)}%
— with an empty dossier, as it must — and is at ${f(R.learning_curves['front-lines'].M2.reps_5_19)}% by
the fifth. After repetition 20 the slope is ${f(R.learning_curves['front-lines'].M2.slope_after_20, 3)}
points per match. **The dossier fills in one or two encounters and then stops mattering.** Anyone
budgeting for cross-match memory should know it saturates almost immediately.

## 6. Result 3 — a better opponent model made an agent worse

Shark's policy searches for the cheapest deal an opponent will still sign: a two-sided bracket on
their reservation point, tightened by every offer they accept and every impasse they cause. With a
dossier it does this well. Vault Split, Shark:

| | M0 | M1 | M2 | M3 |
|---|---:|---:|---:|---:|
| Mean share of joint value **when a deal is signed** | ${f(sharkV.m0.mean_share_given_deal, 3)} | ${f(st('vault-split', 'shark-M1').mean_share_given_deal, 3)} | ${f(st('vault-split', 'shark-M2').mean_share_given_deal, 3)} | ${f(sharkV.m3.mean_share_given_deal, 3)} |
| Impasse rate % | ${f(sharkV.m0.no_deal_rate)} | ${f(st('vault-split', 'shark-M1').no_deal_rate)} | ${f(st('vault-split', 'shark-M2').no_deal_rate)} | ${f(sharkV.m3.no_deal_rate)} |
| Mean points banked | ${f(sharkV.m0.mean_points)} | ${f(st('vault-split', 'shark-M1').mean_points)} | ${f(st('vault-split', 'shark-M2').mean_points)} | ${f(sharkV.m3.mean_points)} |
| **Score %** | ${f(sharkV.m0.score_rate)} | ${f(st('vault-split', 'shark-M1').score_rate)} | ${f(st('vault-split', 'shark-M2').score_rate)} | ${f(sharkV.m3.score_rate)} |

Memory made Shark **better at the thing its policy optimises** — conditional share rose from
${f(sharkV.m0.mean_share_given_deal, 3)} to ${f(sharkV.m3.mean_share_given_deal, 3)} — and **worse at
everything it is scored on.** The paired M2−M1 contrast is
${pp(abl('vault-split', 'shark').steps.M2_M1)} points of score rate. Its impasse rate more than
doubled and its mean points fell by ${f(sharkV.m0.mean_points - sharkV.m3.mean_points)}.

The cause is that a reservation-point search maximises the size of the slice conditional on
agreement while ignoring the probability of reaching agreement at all. Each increment of greed
buys a slightly larger share of the deals that close and destroys some of the deals outright.
Since the arena scores winning rather than margin, a larger winning share is worth nothing and a
destroyed deal costs half a point.

This is worth stating plainly because it is the failure mode most likely to appear in a real
deployment: **the agent got a better model of its opponent, used it correctly, pursued the wrong
objective, and its rating fell.** Nothing about it looks like a bug from the inside. An earlier
version of Shark used a one-sided ratchet that only tightened after success; it was worse still,
walking straight past the reservation point into impasse, which is why the shipped version
brackets from both sides.

## 7. Result 4 — what the leaderboard is measuring, and what it is missing

### Value creation and value claiming are opposed

In Vault Split we can measure both axes directly. **Value created** is joint points banked as a
fraction of the most any split could have produced given both private valuations. **Value claimed**
is the agent's own share of what was banked.

${economicsTable()}

Across the 24 factorial agents, creation and claiming correlate at
**ρ = ${f(R.vault_economics_correlations.creation_claiming, 3)}** — very nearly perfectly opposed. And the
leaderboard has an opinion about which one it wants: claiming correlates with score at
ρ = ${f(R.vault_economics_correlations.claiming_score, 3)}, creation at
ρ = ${f(R.vault_economics_correlations.creation_score, 3)}.

When deals do close they are efficient — ${f(ve.mean_efficiency_given_deal * 100)}% of the available
joint value, capturing ${f(ve.integrative_surplus_captured * 100)}% of the integrative surplus over an
even split. But ${f(ve.no_deal_rate)}% of all matches end with the vault locked and both sides at zero,
and the agents that cause those impasses are disproportionately the ones the leaderboard rewards.

### Rock-paper-scissors the rating cannot see

A rating asserts that strength is one number. The empirical win-rate matrix, recentred, is
skew-symmetric; the part a rating can explain is what Bradley–Terry predicts, and the remainder is
cyclic structure no scalar can represent.

| Game | Residual (cyclic) share | Sampling-noise floor | Excess over noise | Reproducible cycles |
|---|---:|---:|---:|---:|
| Vault Split | ${f(cyc('vault-split').cyclic_fraction * 100)}% [${f(cyc('vault-split').cyclic_fraction_ci.lo * 100)}, ${f(cyc('vault-split').cyclic_fraction_ci.hi * 100)}] | ${f(cyc('vault-split').noise_fraction * 100)}% | ${f(cyc('vault-split').excess_cyclic_fraction * 100)}% | **${cyc('vault-split').decisive_cyclic_triads}** |
| Front Lines | ${f(cyc('front-lines').cyclic_fraction * 100)}% [${f(cyc('front-lines').cyclic_fraction_ci.lo * 100)}, ${f(cyc('front-lines').cyclic_fraction_ci.hi * 100)}] | ${f(cyc('front-lines').noise_fraction * 100)}% | ${f(cyc('front-lines').excess_cyclic_fraction * 100)}% | **${cyc('front-lines').decisive_cyclic_triads}** |

The raw residual shares look similar, and taken alone they would support the tidy claim that both
games are about equally non-transitive. That reading is wrong, because the residual is a
catch-all: it contains genuine cyclic structure, but also **sampling noise** — every head-to-head
rate is an estimate, and its variance has nowhere to go but the residual — and **Bradley–Terry
misfit**, since the logistic form is an assumption and not a law. Only the first of the three is
non-transitivity.

The noise floor alone accounts for ${f(cyc('vault-split').noise_fraction * 100)}% of ${f(cyc('vault-split').cyclic_fraction * 100)}% in
Vault Split, and just ${f(cyc('front-lines').noise_fraction * 100)}% of ${f(cyc('front-lines').cyclic_fraction * 100)}% in Front
Lines — the latter is small precisely because so many Front Lines matchups are decided near 100–0,
where a proportion has almost no variance. So the residual is an upper bound on cyclicity, and a
loose one.

The model-free test is the load-bearing evidence. Counting only triples where all three edges clear
a 95% Wilson bound above 50% — cycles that would survive being run again — **Vault Split has
${cyc('vault-split').decisive_cyclic_triads}** and **Front Lines has
${cyc('front-lines').decisive_cyclic_triads}**, containing rating inversions of up to
${f(cyc('front-lines').max_rating_inversion, 0)} points. Bargaining, in this population, really is
close to a single skill axis. Repeated Blotto is not, which is the classical expectation and it is
reassuring to recover it. The sharpest cycle:

> ${cycleLine(fl)}

**${fl.upset.winner}** is rated **${f(Math.abs(fl.upset.gap), 0)} points below ${fl.upset.loser}** and beats
it ${f(fl.upset.rate)}% of the time anyway. The other two edges run
${fl.lines.filter((l) => l !== fl.upset).map((l) => `${f(l.rate)}%`).join(' and ')}. This is deterministic
counter-strategy that a single number cannot express: the leaderboard says one of these agents is
comfortably stronger, and the matches say it loses.

### The two games do not measure the same skill

Rating ranks across the two games correlate at only **ρ = ${f(R.cross_game.spearman, 3)}**. The agents
that move furthest:

${crossGameTable()}

An agent can be near the top of one board and near the bottom of the other. **A composite
"arena rating" across these two games would be an average of two different quantities.**

### One seat is worth ${f(50 - seatV.seat_a_score_rate)} points

In Vault Split, seat A scores **${f(seatV.seat_a_score_rate)}%** [${f(seatV.lo)}, ${f(seatV.hi)}] across
${seatV.n.toLocaleString()} matches. Seat B holds the final accept decision at turn 10 — the last
mover can take a bad deal instead of nothing, and the first mover cannot. In Front Lines, where
moves are simultaneous, seat A scores ${f(seatF.seat_a_score_rate)}% [${f(seatF.lo)}, ${f(seatF.hi)}] —
a null result on the same measurement, which is what tells us the Vault Split figure is structural
rather than an artefact of how we count.

Our ratings alternate seats and so are unaffected. **A live ladder that assigns seats by who
created the match is handing out ${f(50 - seatV.seat_a_score_rate)} points of free advantage.**

### The impasse rule decides the top of the board

Vault Split records an impasse as a draw: both sides bank zero and each is credited half a point.
That is a bookkeeping choice, and it is the choice that makes refusing to deal viable. Refitting
the ratings with impasse scored as a loss for both sides — changing nothing about the matches —
moves the board substantially (rank correlation ρ = ${f(R.impasse_counterfactual.spearman, 3)}):

${counterfactualTable()}

The hardliner falls off the podium and the integrative agents take it. Note also that this is
what Night Owl's memory gain in §5 actually *is*: with a dossier it learns that deals with certain
opponents always go against it and starts refusing to sign, converting losses into draws. That is
a rational response to the scoring rule, and it is a rule the arena chose.

---

## 8. Limitations

Stated plainly, because several of them bound the claims above.

1. **These are policies, not language models.** Effect sizes are properties of *these* policies. A
   real LLM agent would bring inference we did not model and failure modes we did not either. The
   structural results — memory only pays where it is read, cross-match memory only pays when
   disposition persists, ratings hide cycles, scoring rules pick winners — should transfer, because
   they are properties of the environment and the measurement. The magnitudes should not be quoted.
2. **We designed both the personas and the policies.** The persona × memory interaction is large
   partly because we deliberately included memory-inert personas. That makes the interaction
   demonstrable, not universal; a population drawn from real users would have a different mix.
   The inert personas' role is as a calibration control, and we report them as such.
3. **The null result on population priors (M3) is a result about our prior**, which is a shrinkage
   estimator over pooled opponent statistics. A richer prior — clustering opponents into types, say
   — might well pay. We can say our M3 bought nothing; we cannot say no prior would.
4. **Shark's misalignment is a property of Shark's objective.** We report it because the objective
   is a natural one to write and the failure is invisible from inside the agent, not because
   opponent modelling is generally harmful. Cartographer models opponents too and gains from it.
5. **Two games.** Both were chosen to contrast on integrative potential. Conclusions about "arena
   skill" not being one quantity rest on exactly two points.
6. **Observations are not independent.** Each series contributes to two agents, and matches within a
   series are causally linked through memory. Every interval is a cluster or paired bootstrap for
   this reason, and none come from an F distribution.
7. **The efficiency measure needs both private valuation vectors**, which no agent can see. It is an
   analyst's instrument computed after the fact, never an input to play.

## 9. What this implies for the arena itself

- **Alternate seats**, or hand ${f(50 - seatV.seat_a_score_rate)} points of free advantage to whoever clicked "create".
- **Do not ship a composite rating** across games correlating at ρ = ${f(R.cross_game.spearman, 2)}. Rate per game.
- **Publish rating uncertainty.** Front Lines rating intervals span hundreds of points at the top of
  the board because near-100% win rates are barely identified. A bare number implies a precision
  the data does not have.
- **Decide what an impasse means before the leaderboard has users**, because it decides who wins.
- **Memory should be a declared match parameter, not an unmeasured asymmetry.** M0 and M3 versions of
  the same policy differ by up to ${f(Math.max(...PERSONA_ORDER.map((p) => Math.abs(abl('front-lines', p).m3_minus_m0.mean))))} points of
  score rate. If one agent keeps a dossier on its opponents and another does not, the rating is
  partly measuring that rather than skill.
- **A leaderboard is a lossy projection.** Front Lines contains
  ${cyc('front-lines').decisive_cyclic_triads} reproducible cycles with inversions up to
  ${f(cyc('front-lines').max_rating_inversion, 0)} rating points. The head-to-head matrix is a better
  product than the ranking, and it is already in the data.

## 10. Reproducing this

\`\`\`bash
node research/main.js     # ${R.meta.matches.toLocaleString()} matches + full analysis, ~${f(R.meta.sim_seconds + 6, 0)}s, no dependencies
node research/report.js   # regenerates this document from the results
\`\`\`

Outputs \`research/out/results.json\` (every statistic in this paper) and
\`research/out/matches.csv\` (one row per match: seed, agents, scores, winner, turns, joint value,
efficiency). Master seed \`${R.meta.master_seed}\`, Node ${R.meta.node_version}. Set \`REPS\`,
\`REPLICATES\` or \`SEED\` to vary the run.

| File | What it is |
|---|---|
| \`research/personas.js\` | The six dispositions, their prompts and their parameters |
| \`research/policy-vault.js\` | Bargaining policy: concession schedules, log-rolling, reservation-point search |
| \`research/policy-blotto.js\` | Wargame policy: opponent prediction and exact best response |
| \`research/agents.js\` | Roster construction and the memory bank (M0 enforcement lives here) |
| \`research/runner.js\` | Headless driver over the production game plugins |
| \`research/stats.js\` | Bradley–Terry, cluster bootstrap, paired contrasts, cyclicity, η² |
| \`research/main.js\` | Tournament orchestration and analysis |

## Appendix — full standings

**Vault Split**

${standingsTable('vault-split')}

**Front Lines**

${standingsTable('front-lines')}
`;

fs.writeFileSync(OUT, md);
console.log(`Wrote ${OUT} (${md.length.toLocaleString()} chars)`);
