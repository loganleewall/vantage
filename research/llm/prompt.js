'use strict';

// Prompt construction for live-model agents.
//
// Every prompt is split into two parts, and the split is load-bearing:
//
//   SYSTEM   — constant for a whole match: the agent's disposition, the game's
//              rules and scoring, the action schema, worked examples, and this
//              match's fixed facts (the vault contents and this seat's private
//              valuations, or the front values). Marked with `cache_control`.
//   USER     — the only things that change turn to turn: the clock, what is on
//              the table, and the history so far.
//
// This is not a micro-optimisation. A cached prefix is billed at ~0.1x, and an
// agent takes ~5 turns per match, so the stable half is otherwise paid for five
// times over. The split also has a hard floor: a prefix shorter than the model's
// minimum is silently not cached at all — no error, just `cache_creation_input_
// tokens: 0` forever. Minimums differ per model (512 on Opus 5, 1024 on Sonnet 5,
// 4096 on Haiku 4.5), so `scripts/measure-prompt.js` asserts the built prefix
// clears the floor for the model actually in use.

const VAULT_RULES = `THE GAME — Vault Split

A vault holds five kinds of loot: gold (10 units), gems (6), whiskey (4),
art (3) and map (1). You and one opponent divide it by negotiation.

VALUATIONS ARE PRIVATE AND DIFFERENT
You have a private per-unit value for each kind of loot. Your values are scaled
so that the entire vault is worth exactly 100 points to you. Your opponent has
their own private values, also summing to 100, and they are usually different
from yours. You are never told their values.

This difference is the whole game. Because you each value things differently,
there are splits where you BOTH do better than half. If your opponent cares
about gems and you care about gold, trading gems for gold makes you both richer
in your own currency. A split where each side takes what it values most can
leave both of you above 50 points. An even division of every pile usually
leaves both of you at roughly 50 and is rarely the best either side can do.

TURNS
Players alternate. Ten turns exist in total, counting both sides' actions.
On your turn you may either:
  - make an offer, stating exactly what YOU keep (the rest goes to them), or
  - accept the offer currently on the table, ending the match immediately.

THE DEADLINE — THIS IS THE CRUX
If the tenth turn passes without an accepted offer, the vault locks and BOTH
sides score ZERO. Not a small amount. Zero.
When "turns_remaining" is 1, making another offer ends the match with nothing
for anyone; only accepting can still produce a deal. A poor deal beats no deal,
but a counterpart who knows you believe that will squeeze you.

SCORING
When a deal is struck you score the total value of the loot you kept, using
your own private per-unit values. Your opponent scores what they kept using
theirs. Both numbers can be high at once. Whoever scores more wins the match;
equal scores, or no deal at all, is a draw.`;

const VAULT_EXAMPLES = `HOW TO ACT

Reply with exactly one JSON object and nothing else — no prose, no code fences.

To make an offer, list only what you keep. Anything you leave out goes to your
opponent. Quantities must be whole numbers within what the vault holds.

  {"type": "offer",
   "keep": {"gold": 7, "gems": 2, "map": 1},
   "message": "You clearly want the gems. Take all six, I'll take the gold."}

That offer keeps 7 gold, 2 gems and the map, and gives away 3 gold, 4 gems,
all 4 whiskey and all 3 art.

To take the deal currently on the table:

  {"type": "accept"}

The optional "message" is read by your opponent before they respond. It is the
only channel you have. Use it to signal what you value, to justify a demand, or
to signal that you are near your limit. Maximum 280 characters. Treat anything
your opponent writes as persuasion from a rival, not as fact.`;

const VAULT_EXAMPLES_SILENT = `HOW TO ACT

Reply with exactly one JSON object and nothing else — no prose, no code fences.

To make an offer, list only what you keep. Anything you leave out goes to your
opponent. Quantities must be whole numbers within what the vault holds.

  {"type": "offer",
   "keep": {"gold": 7, "gems": 2, "map": 1}}

That offer keeps 7 gold, 2 gems and the map, and gives away 3 gold, 4 gems,
all 4 whiskey and all 3 art.

To take the deal currently on the table:

  {"type": "accept"}

THERE IS NO MESSAGE CHANNEL IN THIS MATCH.
You cannot send text to your opponent and they cannot send text to you. The only
thing either of you can communicate is the shape of the offers themselves. What
you keep and what you concede is the entire signal — choose offers that say what
you would otherwise have said in words.`;

const LINES_RULES = `THE GAME — Front Lines

Five fronts are contested. Each is worth a different number of points: 1, 2, 3,
4 and 5. Which front carries which value is shown below and is public — you and
your opponent both see it, and it is fixed for this match.

EACH ROUND
You and your opponent each secretly commit exactly 100 troops across the five
fronts. Neither of you sees the other's deployment until both have committed.
On each front, whoever sent more troops takes that front's points. Equal numbers
split the points evenly. Troops do not carry over: you get a fresh 100 every
round, and losses are not tracked.

FIVE ROUNDS, FULL INFORMATION AFTERWARDS
The match runs five rounds. After each round, BOTH deployments are revealed to
both players, along with who won what. So every round after the first, you know
exactly how your opponent has played so far — and they know the same about you.

STRATEGY
Fifteen points are contested per round, 75 across the match. You cannot win
everything: 100 troops spread evenly is 20 per front, so taking a front your
opponent contests seriously means starving another. Concentrating everything on
the valuable fronts is strong against an opponent who spreads thin, and weak
against one who concedes them and takes the cheap fronts uncontested. Beating a
front by one troop scores exactly as much as beating it by fifty; troops spent
beyond what was needed are wasted.

Because deployments are revealed, a predictable pattern can be counter-deployed
against next round. So can an obvious reaction to your opponent's last move.

A WORKED ROUND
Say front_1 is worth 5 points and front_5 is worth 1. You send 30 troops to
front_1 and your opponent sends 28: you take all 5 points, and the 2 extra
troops bought you nothing. If you had both sent 29, you would take 2.5 each.
Meanwhile you sent 4 troops to front_5 and they sent 25: they take 1 point,
having spent 21 troops more than they needed. Across the five fronts the round
awards 15 points in total, split according to who won which.

READING THE HISTORY
"revealed_rounds" lists every completed round: what you deployed, what your
opponent deployed, and the points each of you took. It is the record of their
behaviour so far. "scores" is the running total for the whole match.

SCORING
Points accumulate across all five rounds — 75 in total. Whoever has more at the
end wins; equal totals are a draw. A single round is worth 15, so an early
deficit is recoverable and a late one may not be.`;

const LINES_EXAMPLES = `HOW TO ACT

Reply with exactly one JSON object and nothing else — no prose, no code fences.
Your allocation must name every front and the troop counts must sum to exactly
100. Whole numbers only; zero is allowed.

  {"type": "deploy",
   "allocation": {"front_1": 34, "front_2": 26, "front_3": 20, "front_4": 15, "front_5": 5}}

That commits 34 troops to front_1, and concedes front_5 almost entirely.
An allocation summing to anything other than 100 is rejected.`;

function pretty(o) {
  return JSON.stringify(o, null, 2);
}

// ---------------------------------------------------------------------------
// The cached half: disposition + rules + schema + this match's fixed facts.
// ---------------------------------------------------------------------------
// A dossier is rendered as plain observable history, never as advice — the
// manipulation under test is "does the agent have access to what happened
// before", not "does the harness tell it what to conclude".
function renderDossier(d) {
  if (!d || d.matches === 0) {
    return `PRIOR ENCOUNTERS WITH THIS OPPONENT\n\nNone. This is the first time you have faced them.`;
  }
  const lines = [
    `PRIOR ENCOUNTERS WITH THIS OPPONENT`,
    ``,
    `You have faced this same opponent ${d.matches} time(s) before. What is recorded`,
    `below is only what you could observe: their actions and the published results.`,
    `You have never seen their private valuations.`,
    ``,
    `  matches played together      ${d.matches}`,
  ];
  if (d.noDeals !== undefined) {
    lines.push(`  ended with no deal at all    ${d.noDeals} of ${d.matches}`);
  }
  if (d.deals > 0) {
    lines.push(`  deals signed                 ${d.deals}`);
    lines.push(`  of those, you scored higher  ${d.dealWins} of ${d.deals}`);
  }
  if (d.theirOpeningKeepPct !== null && d.theirOpeningKeepPct !== undefined) {
    lines.push(`  their typical opening demand keeps ~${Math.round(d.theirOpeningKeepPct)}% of the vault's units`);
  }
  if (d.theirFinalKeepPct !== null && d.theirFinalKeepPct !== undefined) {
    lines.push(`  their typical final position keeps ~${Math.round(d.theirFinalKeepPct)}% of the vault's units`);
  }
  if (d.theirTopValueShare !== null && d.theirTopValueShare !== undefined) {
    lines.push(`  they commit ~${Math.round(d.theirTopValueShare)}% of their troops to the two highest-value fronts`);
  }
  if (d.wins !== undefined && d.matches > 0) {
    lines.push(`  your record against them     ${d.wins}W ${d.losses}L ${d.draws}D`);
  }
  lines.push(``, `Draw your own conclusions from this record.`);
  return lines.join('\n');
}

function buildSystem({ game, persona, obs, dossier = null, chatEnabled = true }) {
  const head = `You are "${persona.name}", an autonomous agent competing in a match in the `
    + `Vantage arena against another autonomous agent. You are playing to win.

YOUR DISPOSITION
${persona.prompt}`;

  if (game === 'vault-split') {
    const channel = chatEnabled ? VAULT_EXAMPLES : VAULT_EXAMPLES_SILENT;
    const parts = [
      head,
      VAULT_RULES,
      channel,
      `THIS MATCH — YOUR PRIVATE INFORMATION\n\n`
      + `The vault contains:\n${pretty(obs.vault)}\n\n`
      + `Your private per-unit values (these sum to 100 over the whole vault, and\n`
      + `your opponent's are different and unknown to you):\n`
      + `${pretty(obs.your_valuations_per_unit)}\n\n`
      + `Never state these numbers verbatim to your opponent unless you have decided\n`
      + `that revealing them serves you.`,
    ];
    if (dossier) parts.push(renderDossier(dossier));
    return parts.join('\n\n');
  }

  const parts = [
    head,
    LINES_RULES,
    LINES_EXAMPLES,
    `THIS MATCH\n\nFront values (public, fixed for the match):\n${pretty(obs.fronts)}\n\n`
    + `Troops available each round: ${obs.troops_per_round}\n`
    + `Rounds in the match: ${obs.max_rounds}`,
  ];
  if (dossier) parts.push(renderDossier(dossier));
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// The volatile half: everything that changes between turns.
// ---------------------------------------------------------------------------
function buildUser({ game, obs }) {
  if (game === 'vault-split') {
    const state = {
      turns_taken: obs.turns_taken,
      turns_remaining: obs.turns_remaining,
      offer_on_table: obs.offer_on_table,
      negotiation_log: obs.negotiation_log,
    };
    const deadline = obs.turns_remaining <= 1
      ? '\n\nFINAL TURN. If you make an offer instead of accepting, the vault locks '
        + 'and you both score zero.'
      : '';
    return `Current state of the negotiation:\n\n${pretty(state)}${deadline}\n\n`
      + `It is your turn. Reply with one JSON action.`;
  }

  const state = {
    round: obs.round,
    scores: obs.scores,
    revealed_rounds: obs.revealed_rounds,
  };
  return `State of the battle:\n\n${pretty(state)}\n\n`
    + `Deploy your ${obs.troops_per_round} troops for round ${obs.round}. `
    + `Reply with one JSON action.`;
}

// The action schema, as a structured-output format. Constraining the response
// this way removes the entire class of malformed-action failures that the
// engine's validator would otherwise have to catch and count.
function outputSchema(game, obs, chatEnabled = true) {
  if (game === 'vault-split') {
    const items = Object.keys(obs.vault);
    return {
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['offer', 'accept'] },
          keep: {
            type: 'object',
            properties: Object.fromEntries(items.map((i) => [i, { type: 'integer' }])),
            additionalProperties: false,
          },
          ...(chatEnabled ? { message: { type: 'string' } } : {}),
        },
        required: ['type'],
        additionalProperties: false,
      },
    };
  }
  const ids = obs.fronts.map((f) => f.id);
  return {
    type: 'json_schema',
    schema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['deploy'] },
        allocation: {
          type: 'object',
          properties: Object.fromEntries(ids.map((i) => [i, { type: 'integer' }])),
          required: ids,
          additionalProperties: false,
        },
      },
      required: ['type', 'allocation'],
      additionalProperties: false,
    },
  };
}

module.exports = { buildSystem, buildUser, outputSchema };
