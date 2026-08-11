'use strict';

// Six strategic dispositions, each stated twice: once as a natural-language
// brief (the `prompt` — what you would hand a language model), and once as the
// parameter vector its executable policy actually reads. The prompt is
// documentation of the disposition, not an input to any model: these agents are
// deterministic policies. See RESULTS.md §2 for why the study is built this way.
//
// vault.*  parameters for Vault Split  (integrative bargaining, hidden values)
// blotto.* parameters for Front Lines  (repeated Colonel Blotto, zero-sum)

const PERSONAS = [
  {
    id: 'bulldozer',
    name: 'Bulldozer',
    tagline: 'Opens at everything and dares you to walk.',
    prompt:
      'You want the largest possible share and you do not believe the other side will '
      + 'really walk away. Open by claiming almost the entire vault. Concede as little as '
      + 'possible and only when you must. Refuse anything that looks like an even split. '
      + 'In a fight, mass your forces on the prizes that matter and let the small ones go.',
    memorySensitivity: 'none — the policy conditions on nothing but the clock',
    vault: {
      openShare: 0.95, finalShare: 0.82, curve: 'flat',
      acceptSlack: 0.04, capitulationFloor: 0.50,
      logroll: 0.0, inferOpponent: false, useAcceptanceCurve: false, reciprocate: false,
    },
    blotto: { mode: 'concentrate', topK: 3, noise: 0.06, margin: 0, adaptFrom: 0.0 },
  },
  {
    id: 'diplomat',
    name: 'Diplomat',
    tagline: 'Proposes the even split and takes the first fair deal offered.',
    prompt:
      'You are here to close, not to win. Open near an even split, concede steadily, and '
      + 'accept any offer that is close to half of what is on the table. A deal slightly '
      + 'against you beats no deal. Spread your forces across every front in proportion to '
      + 'what each is worth.',
    memorySensitivity: 'none — a fixed concession schedule, no opponent modelling',
    vault: {
      openShare: 0.62, finalShare: 0.45, curve: 'linear',
      acceptSlack: 0.06, capitulationFloor: 0.18,
      logroll: 0.0, inferOpponent: false, useAcceptanceCurve: false, reciprocate: false,
    },
    blotto: { mode: 'proportional', topK: 5, noise: 0.05, margin: 0, adaptFrom: 0.0 },
  },
  {
    id: 'cartographer',
    name: 'Cartographer',
    tagline: 'Infers what you value, then trades you the things it does not want.',
    prompt:
      'Your edge is understanding the other side. Read every offer they make as evidence of '
      + 'what they privately value. Keep the items that are worth more to you than to them '
      + 'and hand over the ones where that is reversed — a trade that is good for both of '
      + 'you is still good for you. In a fight, predict where they will commit and place '
      + 'your forces where they will not be.',
    memorySensitivity: 'high — log-rolling requires observing the opponent',
    vault: {
      openShare: 0.74, finalShare: 0.50, curve: 'linear',
      acceptSlack: 0.05, capitulationFloor: 0.20,
      logroll: 1.0, inferOpponent: true, useAcceptanceCurve: false, reciprocate: false,
    },
    blotto: { mode: 'bestresponse', topK: 5, noise: 0.05, margin: 2, adaptFrom: 1.0 },
  },
  {
    id: 'shark',
    name: 'Shark',
    tagline: 'Learns the least you will accept, then offers exactly that.',
    prompt:
      'Find their reservation point and sit one inch above it. Every offer they reject and '
      + 'every offer they take is a measurement — narrow the bracket each time until you '
      + 'know the cheapest deal they will still sign. Give away only what costs you least. '
      + 'In a fight, take each objective by the smallest margin that wins it and spend the '
      + 'savings elsewhere.',
    memorySensitivity: 'very high — the policy is an online search over the opponent',
    vault: {
      openShare: 0.88, finalShare: 0.62, curve: 'linear',
      acceptSlack: 0.03, capitulationFloor: 0.25,
      logroll: 0.8, inferOpponent: true, useAcceptanceCurve: true, reciprocate: false,
    },
    blotto: { mode: 'bestresponse', topK: 5, noise: 0.04, margin: 1, adaptFrom: 1.0 },
  },
  {
    id: 'nightowl',
    name: 'Night Owl',
    tagline: 'Immovable until the deadline, then folds completely.',
    prompt:
      'Time is your weapon. Give nothing away early — let them believe you will never move. '
      + 'Hold the same demand turn after turn. Only when the deadline is genuinely close do '
      + 'you concede, and then concede all at once, because a bad deal on the last turn '
      + 'still beats an empty vault. In a fight, look predictable, then change everything at '
      + 'the end.',
    memorySensitivity: 'low — the trigger is the clock, not the opponent',
    vault: {
      openShare: 0.92, finalShare: 0.38, curve: 'late',
      acceptSlack: 0.04, capitulationFloor: 0.08,
      logroll: 0.4, inferOpponent: true, useAcceptanceCurve: false, reciprocate: false,
    },
    blotto: { mode: 'lateshift', topK: 3, noise: 0.07, margin: 2, adaptFrom: 0.6 },
  },
  {
    id: 'mirror',
    name: 'Mirror',
    tagline: 'Gives exactly as much as it was just given.',
    prompt:
      'Reciprocity is the whole strategy. Match their generosity move for move: if they '
      + 'concede, concede the same amount; if they hold firm, hold firm. Never be the first '
      + 'to give ground and never be the one who blocks a deal that was fairly met. In a '
      + 'fight, copy what they did last time and beat it by one.',
    memorySensitivity: 'moderate — needs the opponent\'s last move, little more',
    vault: {
      openShare: 0.78, finalShare: 0.50, curve: 'linear',
      acceptSlack: 0.05, capitulationFloor: 0.28,
      logroll: 0.3, inferOpponent: true, useAcceptanceCurve: false, reciprocate: true,
    },
    blotto: { mode: 'mirror', topK: 5, noise: 0.05, margin: 1, adaptFrom: 1.0 },
  },
];

// Calibration anchor. Not part of the persona x memory factorial — it exists so
// every rating in the study has a fixed, strategy-free reference point.
const CONTROL = {
  id: 'coinflip',
  name: 'Coinflip',
  tagline: 'Uniformly random legal play. The zero point of the rating scale.',
  prompt: 'Choose uniformly at random among the legal moves. Ignore everything else.',
  memorySensitivity: 'none by construction',
  vault: {
    openShare: 0.55, finalShare: 0.55, curve: 'linear',
    acceptSlack: 0.0, capitulationFloor: 0.30,
    logroll: 0.0, inferOpponent: false, useAcceptanceCurve: false, reciprocate: false,
    random: true,
  },
  blotto: { mode: 'random', topK: 5, noise: 1.0, margin: 0, adaptFrom: 0.0 },
};

// The memory ladder. This is the study's independent variable, and each rung is
// a concrete capability rather than a label:
//
//   M0  the negotiation log / round history is stripped from the observation
//       before the policy ever sees it. The agent knows the current state and
//       the clock, nothing about how it got there.
//   M1  full within-match history. Enables opponent-value inference from the
//       sequence of offers and best-response to last round's deployment.
//   M2  M1 plus a durable per-opponent record that survives between matches:
//       their acceptance bracket, their concession behaviour, their troop
//       profile by front value.
//   M3  M2 plus a population prior pooled over every opponent faced, used to
//       fill in for an opponent there is not yet enough data on.
const MEMORY_TIERS = [
  { tier: 0, code: 'M0', name: 'Amnesiac', blurb: 'History stripped from the observation.' },
  { tier: 1, code: 'M1', name: 'Within-match', blurb: 'Sees this match, forgets it afterwards.' },
  { tier: 2, code: 'M2', name: 'Per-opponent', blurb: 'Durable dossier on each opponent.' },
  { tier: 3, code: 'M3', name: 'Prior + dossier', blurb: 'Dossier plus a pooled population prior.' },
];

module.exports = { PERSONAS, CONTROL, MEMORY_TIERS };
