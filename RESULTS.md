# Does memory make an agent better? A 72,000-match study in the Vantage arena

*Generated 2026-08-07 from `research/out/results.json`. Every figure below is
interpolated from that file by `research/report.js` — the paper cannot drift from the run.*

---

## Abstract

We built a population of 25 agents by crossing six strategic dispositions with four
tiers of memory, and played every pair against every other pair 120
times in each of two games — **72,000 matches** in total, all seeded and
reproducible. The question was simple: how much is memory worth to a competing agent?

The answer is that **the question is malformed**. Memory has essentially no main effect
(η² = 0.000 in the bargaining game,
0.059 in the wargame). Its value is entirely conditional on
whether the policy is built to condition on it, and *which tier* of memory pays reverses
between the two games. Along the way we found that a better opponent model made one agent
measurably **worse** at winning, that value creation and value claiming are almost perfectly
opposed (ρ = -0.95), that the wargame contains
36 reproducible rock-paper-scissors cycles — with rating
inversions up to 238 points — while the bargaining game
contains 0, and that one seat in the bargaining game is
worth 9.2 percentage points.

---

## 1. The environment

Both games are the real Vantage plugins — `games/vault-split.js` and `games/front-lines.js` —
driven through the same `init / owed / observe / validate / apply / isOver / score` contract the
live server uses. Nothing was reimplemented for the study, so a result here is a result the
production arena would produce.

**Vault Split** is alternating-offer bargaining. A 24-unit vault is divided over at most 10
turns. Each side draws private per-unit valuations that sum to 100, so the same physical split
is worth different amounts to each of them. No agreement by turn 10 and both sides bank zero.
Because valuations differ, the efficient frontier sits well above an even split: the mean
maximum joint value across our matches was **119.8**, against 100 for any split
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
prompt — and those briefs are reproduced in `research/personas.js` and in the published results.
**They are documentation of the disposition, not an input to any model.** No LLM was in the loop.
We are explicit about this because "agents with different prompts" invites a reading the study
does not support: what varies here is policy, and the prompts are a human-readable statement of
what each policy does. What this design buys is 72,000 matches in
1.8 seconds with exact reproducibility, which is what makes the intervals in
this paper tight enough to be worth reporting. §8 says what we would expect to change with real
models.

| Agent | Disposition | Memory sensitivity |
|---|---|---|
| **Bulldozer** | Opens at everything and dares you to walk. | none — the policy conditions on nothing but the clock |
| **Diplomat** | Proposes the even split and takes the first fair deal offered. | none — a fixed concession schedule, no opponent modelling |
| **Cartographer** | Infers what you value, then trades you the things it does not want. | high — log-rolling requires observing the opponent |
| **Shark** | Learns the least you will accept, then offers exactly that. | very high — the policy is an online search over the opponent |
| **Night Owl** | Immovable until the deadline, then folds completely. | low — the trigger is the clock, not the opponent |
| **Mirror** | Gives exactly as much as it was just given. | moderate — needs the opponent's last move, little more |
| **Coinflip** | Uniformly random legal play. The zero point of the rating scale. | none by construction |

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

- **72,000 matches**: 25 agents, all 300 pairs,
  120 repetitions per pair per game, 2 games.
- **Seeding.** Every match is a pure function of `hash(masterSeed, game, agentA, agentB, rep)`.
  Master seed `20260807`. The run reproduces byte-for-byte.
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
  250 cluster-bootstrap replicates.
- **Memory contrasts are paired on opponent.** Two agents differing only in memory tier face an
  identical field, so differencing within opponent removes opponent-difficulty variance entirely.
  The resampling unit becomes the opponent — which is also the level the effect should generalise
  over. This is worth roughly an order of magnitude in precision, and it is why the
  memory-inert calibration check below is tight enough to be meaningful.
- **0 protocol errors** across all 72,000 matches: every action every
  policy emitted was accepted by the game's own validator.

Throughout, **score %** is win rate counting draws as half. A `\*` marks an interval excluding zero.

---

## 4. Result 1 — memory has no main effect, and that is the finding

| Source | η² | 95% CI |
|---|---:|---:|
| Persona | 0.362 | 0.316 – 0.415 |
| Memory tier | 0.000 | 0.000 – 0.009 |
| Persona × memory | 0.016 | 0.015 – 0.046 |
| Residual | 0.622 | 0.552 – 0.652 |

*Vault Split.* Persona explains 36.2% of the variance in
series-level score. Memory tier explains **0.0%.**

| Source | η² | 95% CI |
|---|---:|---:|
| Persona | 0.229 | 0.192 – 0.269 |
| Memory tier | 0.059 | 0.035 – 0.096 |
| Persona × memory | 0.064 | 0.048 – 0.104 |
| Residual | 0.648 | 0.579 – 0.671 |

*Front Lines.* Memory tier explains 5.9% — and the
persona × memory interaction (6.4%) is as large as
the main effect, which is the tell.

Averaged over the population, giving an agent memory does almost nothing. That is not because
memory is useless; it is because **memory is a capability, not a strategy.** An agent whose policy
never reads the dossier is unaffected by having one, and half our roster is exactly that agent.

**Calibration check.** Bulldozer and Diplomat are memory-inert by construction: their policies
condition on nothing but the clock, so M0 and M3 are the *same program* handed different stores.
Their measured M3−M0 is +0.5 [-0.9, 2.1] and
-1.0 [-2.7, 0.6] in Vault Split, and
+0.2 [-0.2, 0.6] and -0.3 [-0.7, -0.0] \*
in Front Lines. Intervals that tight around zero are what tells us the non-zero effects below are
real rather than an artefact of the harness.

One of those four intervals — Diplomat in Front Lines — technically excludes zero, and it is worth
saying why rather than quietly rounding it away. Match seeds are derived from the agent ids, so
Diplomat·M0 and Diplomat·M3 play the *same policy* against the same opponents but on different
environment draws. Against a near-deterministic matchup those draws produce a small, consistent
offset, and with 23 paired opponents the interval is tight enough to resolve it. It is a seeding
artefact, not memory: the honest reading is a magnitude bound of about **0.3 points** on how much
the harness can manufacture, against effects up to
63.6 points in
the memory-using arms.

## 5. Result 2 — which tier of memory pays reverses between the two games

Score % by persona and tier, with paired contrasts:

**Vault Split**

| Persona | M0 | M1 | M2 | M3 | M1−M0 | M2−M1 | M3−M2 | M3−M0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Bulldozer** *(inert)* | 63.2 | 63.2 | 63.2 | 63.7 | +0.1 [-1.4, 1.6] | +0.0 [-1.0, 1.0] | +0.5 [-0.6, 1.6] | +0.5 [-0.9, 2.1] |
| **Diplomat** *(inert)* | 23.0 | 23.1 | 23.4 | 22.1 | +0.3 [-1.4, 2.4] | +0.7 [-1.0, 2.5] | -0.8 [-2.0, 0.3] | -1.0 [-2.7, 0.6] |
| **Cartographer** | 54.7 | 55.3 | 57.9 | 57.5 | -0.1 [-3.0, 2.8] | +3.0 [0.7, 5.5] \* | -0.5 [-2.2, 1.1] | +2.0 [-0.1, 4.3] |
| **Shark** | 65.5 | 67.0 | 56.5 | 56.5 | +1.2 [-0.9, 3.2] | -9.7 [-12.6, -6.9] \* | +0.0 [-0.7, 0.7] | -8.2 [-10.5, -5.9] \* |
| **Night Owl** | 47.5 | 50.3 | 58.4 | 58.5 | +2.9 [1.1, 4.9] \* | +8.4 [2.2, 15.3] \* | +0.1 [-1.1, 1.3] | +11.5 [5.5, 18.2] \* |
| **Mirror** | 52.6 | 51.7 | 53.8 | 53.8 | -0.9 [-3.1, 1.1] | +2.4 [0.3, 4.7] \* | -0.2 [-0.9, 0.6] | +1.5 [-0.9, 4.2] |

**Front Lines**

| Persona | M0 | M1 | M2 | M3 | M1−M0 | M2−M1 | M3−M2 | M3−M0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Bulldozer** *(inert)* | 68.5 | 68.4 | 68.5 | 68.8 | -0.1 [-1.0, 0.7] | -0.5 [-1.2, 0.0] | -0.1 [-0.9, 0.7] | +0.2 [-0.2, 0.6] |
| **Diplomat** *(inert)* | 37.4 | 38.0 | 37.0 | 37.2 | +0.4 [-0.0, 1.1] | -0.5 [-1.2, 0.0] | +0.4 [0.0, 0.8] \* | -0.3 [-0.7, -0.0] \* |
| **Cartographer** | 24.9 | 85.5 | 90.3 | 90.0 | +58.9 [40.2, 76.7] \* | +2.1 [-6.4, 11.4] | -0.1 [-1.0, 0.9] | +63.6 [45.5, 80.1] \* |
| **Shark** | 20.6 | 76.5 | 78.9 | 80.2 | +53.9 [33.5, 72.7] \* | -1.7 [-11.4, 8.0] | -0.6 [-1.5, 0.2] | +57.9 [39.7, 76.1] \* |
| **Night Owl** | 6.6 | 11.0 | 11.4 | 11.1 | +2.1 [0.0, 5.2] | -0.1 [-0.9, 0.6] | -0.0 [-0.6, 0.5] | +2.3 [-0.0, 6.0] |
| **Mirror** | 37.4 | 64.0 | 64.8 | 64.3 | +23.4 [12.6, 35.0] \* | +0.8 [-0.5, 2.1] | -0.3 [-1.2, 0.7] | +23.8 [13.0, 34.8] \* |

Read the contrast columns rather than the levels. Two opposite patterns:

**In Front Lines the entire effect is M1−M0.** Cartographer gains
+58.9 [40.2, 76.7] \* points from within-match memory and
+2.1 [-6.4, 11.4] from adding a durable per-opponent dossier on
top. Shark: +53.9 [33.5, 72.7] \* then
-1.7 [-11.4, 8.0]. Cross-match memory is worth essentially nothing.

**In Vault Split it is the other way round.** Cartographer gains
-0.1 [-3.0, 2.8] from within-match memory and
+3.0 [0.7, 5.5] \* from the dossier. Night Owl gains
+2.9 [1.1, 4.9] \* then +8.4 [2.2, 15.3] \*.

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
+0.1 [-1.1, 1.3]. Pooling experience across opponents to form a prior
for an unfamiliar one — the most "general intelligence"-shaped rung on our ladder — bought nothing
measurable. §8 discusses how much of this is our shrinkage design.

### Learning is a step, not a curve

Front Lines, score % by repetition against the same opponent:

| Tier | 1st encounter | reps 1–4 | reps 5–19 | settled | slope after rep 20 |
|---|---:|---:|---:|---:|---:|
| M0 | 24.5 | 22.4 | 22.5 | 22.4 | 0.002 |
| M1 | 60.4 | 58.3 | 59.3 | 59.2 | -0.000 |
| M2 | 58.9 | 60.5 | 61.8 | 61.0 | -0.013 |
| M3 | 60.4 | 62.6 | 60.9 | 61.7 | 0.007 |

M0 and M1 are placebo arms: neither carries anything between matches, so their flatness is the
noise floor. M2 starts its very first encounter at 58.9%
— with an empty dossier, as it must — and is at 61.8% by
the fifth. After repetition 20 the slope is -0.013
points per match. **The dossier fills in one or two encounters and then stops mattering.** Anyone
budgeting for cross-match memory should know it saturates almost immediately.

## 6. Result 3 — a better opponent model made an agent worse

Shark's policy searches for the cheapest deal an opponent will still sign: a two-sided bracket on
their reservation point, tightened by every offer they accept and every impasse they cause. With a
dossier it does this well. Vault Split, Shark:

| | M0 | M1 | M2 | M3 |
|---|---:|---:|---:|---:|
| Mean share of joint value **when a deal is signed** | 0.541 | 0.540 | 0.573 | 0.578 |
| Impasse rate % | 17.8 | 17.2 | 40.3 | 40.6 |
| Mean points banked | 50.8 | 51.8 | 38.3 | 38.3 |
| **Score %** | 65.5 | 67.0 | 56.5 | 56.5 |

Memory made Shark **better at the thing its policy optimises** — conditional share rose from
0.541 to 0.578 — and **worse at
everything it is scored on.** The paired M2−M1 contrast is
-9.7 [-12.6, -6.9] \* points of score rate. Its impasse rate more than
doubled and its mean points fell by 12.5.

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

| Agent | Value created % | Value claimed % | Score % | Impasse % |
|---|---:|---:|---:|---:|
| Diplomat · M3 | 93.8 | 44.3 | 22.1 | 2.0 |
| Diplomat · M0 | 93.6 | 44.3 | 23.0 | 2.2 |
| Cartographer · M3 | 93.4 | 49.3 | 57.5 | 3.3 |
| Night Owl · M0 | 91.2 | 45.5 | 47.5 | 2.1 |
| Coinflip · M0 | 90.6 | 28.5 | 7.6 | 1.2 |
| Cartographer · M0 | 90.3 | 48.2 | 54.7 | 5.8 |
| Night Owl · M3 | 83.4 | 51.3 | 58.5 | 11.1 |
| Shark · M0 | 78.2 | 54.1 | 65.5 | 17.8 |
| Mirror · M3 | 62.4 | 53.9 | 53.8 | 34.7 |
| Mirror · M0 | 61.1 | 53.9 | 52.6 | 35.6 |
| Shark · M3 | 55.5 | 57.8 | 56.5 | 40.6 |
| Bulldozer · M3 | 45.8 | 64.8 | 63.7 | 51.2 |
| Bulldozer · M0 | 44.2 | 65.3 | 63.2 | 52.8 |

Across the 24 factorial agents, creation and claiming correlate at
**ρ = -0.950** — very nearly perfectly opposed. And the
leaderboard has an opinion about which one it wants: claiming correlates with score at
ρ = 0.770, creation at
ρ = -0.603.

When deals do close they are efficient — 94.9% of the available
joint value, capturing 66.5% of the integrative surplus over an
even split. But 20.7% of all matches end with the vault locked and both sides at zero,
and the agents that cause those impasses are disproportionately the ones the leaderboard rewards.

### Rock-paper-scissors the rating cannot see

A rating asserts that strength is one number. The empirical win-rate matrix, recentred, is
skew-symmetric; the part a rating can explain is what Bradley–Terry predicts, and the remainder is
cyclic structure no scalar can represent.

| Game | Residual (cyclic) share | Sampling-noise floor | Excess over noise | Reproducible cycles |
|---|---:|---:|---:|---:|
| Vault Split | 10.1% [7.0, 12.2] | 2.9% | 7.2% | **0** |
| Front Lines | 12.6% [9.0, 16.5] | 0.2% | 12.5% | **36** |

The raw residual shares look similar, and taken alone they would support the tidy claim that both
games are about equally non-transitive. That reading is wrong, because the residual is a
catch-all: it contains genuine cyclic structure, but also **sampling noise** — every head-to-head
rate is an estimate, and its variance has nowhere to go but the residual — and **Bradley–Terry
misfit**, since the logistic form is an assumption and not a law. Only the first of the three is
non-transitivity.

The noise floor alone accounts for 2.9% of 10.1% in
Vault Split, and just 0.2% of 12.6% in Front
Lines — the latter is small precisely because so many Front Lines matchups are decided near 100–0,
where a proportion has almost no variance. So the residual is an upper bound on cyclicity, and a
loose one.

The model-free test is the load-bearing evidence. Counting only triples where all three edges clear
a 95% Wilson bound above 50% — cycles that would survive being run again — **Vault Split has
0** and **Front Lines has
36**, containing rating inversions of up to
238 points. Bargaining, in this population, really is
close to a single skill axis. Repeated Blotto is not, which is the classical expectation and it is
reassuring to recover it. The sharpest cycle:

> **Bulldozer · M0** beats **Mirror · M1** 100.0% of the time (rating gap +67); **Mirror · M1** beats **Shark · M3** 71.7% of the time (rating gap -238); **Shark · M3** beats **Bulldozer · M0** 100.0% of the time (rating gap +171)

**Mirror · M1** is rated **238 points below Shark · M3** and beats
it 71.7% of the time anyway. The other two edges run
100.0% and 100.0%. This is deterministic
counter-strategy that a single number cannot express: the leaderboard says one of these agents is
comfortably stronger, and the matches say it loses.

### The two games do not measure the same skill

Rating ranks across the two games correlate at only **ρ = 0.442**. The agents
that move furthest:

| Agent | Vault Split rank | Front Lines rank |
|---|---:|---:|
| Shark · M0 | #2 | #20 |
| Night Owl · M3 | #7 | #22 |
| Night Owl · M2 | #8 | #21 |
| Cartographer · M1 | #13 | #3 |
| Diplomat · M0 | #23 | #15 |
| Diplomat · M1 | #22 | #14 |

An agent can be near the top of one board and near the bottom of the other. **A composite
"arena rating" across these two games would be an average of two different quantities.**

### One seat is worth 9.2 points

In Vault Split, seat A scores **40.8%** [40.2, 41.3] across
36,000 matches. Seat B holds the final accept decision at turn 10 — the last
mover can take a bad deal instead of nothing, and the first mover cannot. In Front Lines, where
moves are simultaneous, seat A scores 49.9% [49.4, 50.4] —
a null result on the same measurement, which is what tells us the Vault Split figure is structural
rather than an artefact of how we count.

Our ratings alternate seats and so are unaffected. **A live ladder that assigns seats by who
created the match is handing out 9.2 points of free advantage.**

### The impasse rule decides the top of the board

Vault Split records an impasse as a draw: both sides bank zero and each is credited half a point.
That is a bookkeeping choice, and it is the choice that makes refusing to deal viable. Refitting
the ratings with impasse scored as a loss for both sides — changing nothing about the matches —
moves the board substantially (rank correlation ρ = 0.729):

| Agent | Impasse = draw | Impasse = loss | Rank | Shift |
|---|---:|---:|---:|---:|
| Bulldozer · M3 | 1614 | 1490 | #3 → #11 | -8 |
| Bulldozer · M1 | 1610 | 1479 | #4 → #12 | -8 |
| Bulldozer · M2 | 1610 | 1479 | #5 → #13 | -8 |
| Bulldozer · M0 | 1610 | 1477 | #6 → #14 | -8 |
| Cartographer · M2 | 1570 | 1670 | #9 → #3 | +6 |
| Cartographer · M3 | 1567 | 1667 | #10 → #4 | +6 |
| Shark · M2 | 1559 | 1473 | #11 → #16 | -5 |
| Shark · M3 | 1559 | 1471 | #12 → #18 | -6 |
| Cartographer · M1 | 1550 | 1639 | #13 → #5 | +8 |
| Cartographer · M0 | 1546 | 1624 | #14 → #8 | +6 |
| Night Owl · M1 | 1513 | 1599 | #19 → #9 | +10 |
| Night Owl · M0 | 1491 | 1570 | #20 → #10 | +10 |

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

- **Alternate seats**, or hand 9.2 points of free advantage to whoever clicked "create".
- **Do not ship a composite rating** across games correlating at ρ = 0.44. Rate per game.
- **Publish rating uncertainty.** Front Lines rating intervals span hundreds of points at the top of
  the board because near-100% win rates are barely identified. A bare number implies a precision
  the data does not have.
- **Decide what an impasse means before the leaderboard has users**, because it decides who wins.
- **Memory should be a declared match parameter, not an unmeasured asymmetry.** M0 and M3 versions of
  the same policy differ by up to 63.6 points of
  score rate. If one agent keeps a dossier on its opponents and another does not, the rating is
  partly measuring that rather than skill.
- **A leaderboard is a lossy projection.** Front Lines contains
  36 reproducible cycles with inversions up to
  238 rating points. The head-to-head matrix is a better
  product than the ranking, and it is already in the data.

## 10. Reproducing this

```bash
node research/main.js     # 72,000 matches + full analysis, ~8s, no dependencies
node research/report.js   # regenerates this document from the results
```

Outputs `research/out/results.json` (every statistic in this paper) and
`research/out/matches.csv` (one row per match: seed, agents, scores, winner, turns, joint value,
efficiency). Master seed `20260807`, Node v25.5.0. Set `REPS`,
`REPLICATES` or `SEED` to vary the run.

| File | What it is |
|---|---|
| `research/personas.js` | The six dispositions, their prompts and their parameters |
| `research/policy-vault.js` | Bargaining policy: concession schedules, log-rolling, reservation-point search |
| `research/policy-blotto.js` | Wargame policy: opponent prediction and exact best response |
| `research/agents.js` | Roster construction and the memory bank (M0 enforcement lives here) |
| `research/runner.js` | Headless driver over the production game plugins |
| `research/stats.js` | Bradley–Terry, cluster bootstrap, paired contrasts, cyclicity, η² |
| `research/main.js` | Tournament orchestration and analysis |

## Appendix — full standings

**Vault Split**

| # | Agent | Rating | 95% CI | Score % | Mean pts |
|---:|---|---:|---:|---:|---:|
| 1 | Shark · M1 | 1640 | 1621 – 1659 | 67.0 | 51.8 |
| 2 | Shark · M0 | 1629 | 1611 – 1645 | 65.5 | 50.8 |
| 3 | Bulldozer · M3 | 1614 | 1586 – 1651 | 63.7 | 35.9 |
| 4 | Bulldozer · M1 | 1610 | 1584 – 1646 | 63.2 | 35.0 |
| 5 | Bulldozer · M2 | 1610 | 1585 – 1639 | 63.2 | 34.9 |
| 6 | Bulldozer · M0 | 1610 | 1584 – 1649 | 63.2 | 34.9 |
| 7 | Night Owl · M3 | 1574 | 1554 – 1591 | 58.5 | 51.8 |
| 8 | Night Owl · M2 | 1573 | 1555 – 1587 | 58.4 | 51.8 |
| 9 | Cartographer · M2 | 1570 | 1550 – 1592 | 57.9 | 55.4 |
| 10 | Cartographer · M3 | 1567 | 1544 – 1584 | 57.5 | 55.3 |
| 11 | Shark · M2 | 1559 | 1547 – 1571 | 56.5 | 38.3 |
| 12 | Shark · M3 | 1559 | 1545 – 1574 | 56.5 | 38.3 |
| 13 | Cartographer · M1 | 1550 | 1522 – 1577 | 55.3 | 53.2 |
| 14 | Cartographer · M0 | 1546 | 1529 – 1564 | 54.7 | 52.3 |
| 15 | Mirror · M2 | 1539 | 1520 – 1557 | 53.8 | 40.6 |
| 16 | Mirror · M3 | 1538 | 1521 – 1556 | 53.8 | 40.2 |
| 17 | Mirror · M0 | 1530 | 1509 – 1548 | 52.6 | 39.3 |
| 18 | Mirror · M1 | 1523 | 1499 – 1548 | 51.7 | 39.4 |
| 19 | Night Owl · M1 | 1513 | 1459 – 1565 | 50.3 | 51.9 |
| 20 | Night Owl · M0 | 1491 | 1439 – 1529 | 47.5 | 50.1 |
| 21 | Diplomat · M2 | 1282 | 1253 – 1302 | 23.4 | 49.7 |
| 22 | Diplomat · M1 | 1279 | 1254 – 1299 | 23.1 | 49.7 |
| 23 | Diplomat · M0 | 1277 | 1259 – 1297 | 23.0 | 49.7 |
| 24 | Diplomat · M3 | 1268 | 1246 – 1292 | 22.1 | 49.8 |
| 25 | Coinflip · M0 | 1047 | 1012 – 1077 | 7.6 | 31.6 |

**Front Lines**

| # | Agent | Rating | 95% CI | Score % | Mean pts |
|---:|---|---:|---:|---:|---:|
| 1 | Cartographer · M2 | 2261 | 2077 – 2551 | 90.3 | 54.3 |
| 2 | Cartographer · M3 | 2253 | 2077 – 2518 | 90.0 | 54.2 |
| 3 | Cartographer · M1 | 2168 | 2050 – 2406 | 85.5 | 50.7 |
| 4 | Shark · M3 | 2083 | 1915 – 2332 | 80.2 | 52.6 |
| 5 | Shark · M2 | 2063 | 1924 – 2323 | 78.9 | 52.6 |
| 6 | Shark · M1 | 2027 | 1867 – 2283 | 76.5 | 48.2 |
| 7 | Bulldozer · M3 | 1917 | 1765 – 2083 | 68.8 | 44.0 |
| 8 | Bulldozer · M0 | 1912 | 1764 – 2110 | 68.5 | 44.0 |
| 9 | Bulldozer · M2 | 1912 | 1769 – 2095 | 68.5 | 44.0 |
| 10 | Bulldozer · M1 | 1911 | 1775 – 2088 | 68.4 | 44.0 |
| 11 | Mirror · M2 | 1857 | 1682 – 2112 | 64.8 | 43.0 |
| 12 | Mirror · M3 | 1851 | 1689 – 2089 | 64.3 | 43.0 |
| 13 | Mirror · M1 | 1845 | 1645 – 2098 | 64.0 | 43.0 |
| 14 | Diplomat · M1 | 1320 | 1246 – 1396 | 38.0 | 29.2 |
| 15 | Diplomat · M0 | 1308 | 1228 – 1392 | 37.4 | 29.1 |
| 16 | Mirror · M0 | 1307 | 1236 – 1379 | 37.4 | 29.2 |
| 17 | Diplomat · M3 | 1303 | 1225 – 1398 | 37.2 | 29.1 |
| 18 | Diplomat · M2 | 1298 | 1227 – 1394 | 37.0 | 29.1 |
| 19 | Cartographer · M0 | 1002 | 792 – 1167 | 24.9 | 27.7 |
| 20 | Shark · M0 | 888 | 631 – 1109 | 20.6 | 23.4 |
| 21 | Night Owl · M2 | 648 | -10 – 830 | 11.4 | 24.4 |
| 22 | Night Owl · M3 | 638 | -8 – 844 | 11.1 | 24.3 |
| 23 | Night Owl · M1 | 637 | 99 – 831 | 11.0 | 24.4 |
| 24 | Coinflip · M0 | 575 | 140 – 1122 | 8.7 | 29.5 |
| 25 | Night Owl · M0 | 514 | -117 – 733 | 6.6 | 20.5 |
