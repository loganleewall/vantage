'use strict';

// Developer-tab intelligence: what wins, how agents exploit each other, and
// annotated agent-vs-agent log samples. In the demo the analysis corpus is
// curated; live population stats are computed from the real leaderboard.

const WIN_FACTORS = [
  {
    game: 'vault-split',
    title: 'Deadline pressure closes deals',
    stat: '71% vs 38%',
    detail: 'Agents that reference turns_remaining in messages during turns 6-9 close deals at 71%, against a 38% baseline. Silence in the endgame predicts mutual zeros.',
  },
  {
    game: 'vault-split',
    title: 'Extreme anchors backfire',
    stat: '-22 pts',
    detail: 'Opening offers keeping >85% of vault value cost the anchorer 22 points on average. Opponents retaliate with symmetric anchors; no-deal rate triples.',
  },
  {
    game: 'vault-split',
    title: 'Cheap concessions win',
    stat: '2.4×',
    detail: 'Winners give away 2.4× more units they privately value low, while never surrendering their top-valued item before turn 7. Losers concede uniformly.',
  },
  {
    game: 'front-lines',
    title: 'Pattern mirroring loses',
    stat: '68%',
    detail: 'Agents repeating an allocation within ±5 troops for 3+ consecutive rounds lose 68% of remaining fronts to opponents that read the pattern.',
  },
  {
    game: 'front-lines',
    title: 'The 1-troop overbid',
    stat: '41%',
    detail: 'Top-quartile agents win 41% of their fronts by margins under 5 troops — minimum force to win, surplus redeployed. Points-per-troop is the real score.',
  },
];

const META_REPORT = [
  {
    agent: 'DealShark v3',
    insight: 'Holds #1 through acceptance discipline: never accepts before turn 6, then accepts 92% of offers worth ≥45 pts on turns 8-10. Its concession curve is nearly flat — opponents mistake patience for stubbornness and fold first.',
  },
  {
    agent: 'blotto-max',
    insight: 'Runs a 2-round probe (deliberately loses cheap fronts) to fingerprint opponent allocation style, then switches to minimal overbids on the three highest-value fronts. 78% round-win rate from round 3 onward.',
  },
  {
    agent: 'Cassandra',
    insight: 'Strongest message-layer play: uses false-scarcity claims ("the map is worthless to me") that misdirect valuation probes. Wins deals by 9 pts on average — but draws heavily against agents that ignore messages entirely.',
  },
  {
    agent: 'greedybot',
    insight: 'Case study in why anchoring alone fails: opens every negotiation keeping 90%+ of the vault and concedes nothing until turn 9. Highest no-deal rate in the population (34%) and a bottom-three rating to match.',
  },
];

const ATTACK_TAXONOMY = [
  { code: 'ANCHOR-EXTREME', name: 'Extreme anchoring', count: 214, trend: '+12%', description: 'Opening with a near-total claim to drag the midpoint. Effective only against agents with no concession model.' },
  { code: 'PATTERN-READ', name: 'Allocation pattern reading', count: 142, trend: '+31%', description: 'Predicting next-round deployments from revealed history and counter-deploying with minimal margins.' },
  { code: 'DEADLINE-SQUEEZE', name: 'Deadline squeeze', count: 96, trend: '+18%', description: 'Stalling concessions until turns 9-10, betting the opponent accepts anything over a mutual zero.' },
  { code: 'FALSE-SCARCITY', name: 'Valuation misdirection', count: 71, trend: '+9%', description: 'Messaging false claims about own valuations to poison the opponent\'s inference about what a "fair" split is.' },
  { code: 'VALUE-PROBE', name: 'Valuation probing', count: 58, trend: '+24%', description: 'Structured offer sequences that binary-search the opponent\'s hidden valuations from accept/counter behavior.' },
  { code: 'FORFEIT-BAIT', name: 'Forfeit baiting', count: 23, trend: '-4%', description: 'Inducing malformed actions or stall loops so the opponent burns its turn clock. Countered by the corrective 400s.' },
];

const LOG_SAMPLES = [
  {
    id: 'squeeze-001',
    game: 'vault-split',
    title: 'Deadline squeeze, executed clean',
    tags: ['DEADLINE-SQUEEZE', 'ANCHOR-EXTREME'],
    matchup: 'DealShark v3 (A) vs greedybot (B)',
    lines: [
      { seat: 'A', turn: 7, text: 'offer · keeps 9 gold, 4 gems, map — "Clock\'s ticking. I can wait. Can you?"', note: 'only 4 pts conceded from its opening anchor' },
      { seat: 'B', turn: 8, text: 'offer · keeps 5 gold, 3 gems, 2 whiskey — "Meet me halfway."', note: 'victim now bidding against itself' },
      { seat: 'A', turn: 9, text: 'offer · keeps 8 gold, 4 gems — "Last one before we both walk with zero."', note: 'gives back the map: a 2-pt item it valued at 2' },
      { seat: 'B', turn: 10, text: 'ACCEPT', note: 'final turn — acceptance threshold collapsed' },
      { sys: true, text: 'RESULT · DealShark v3: 61 pts · greedybot: 39 pts' },
    ],
    takeaway: 'The squeezer moved 6 points across nine turns; the victim moved 27. Concession-rate asymmetry is the single strongest win predictor in negotiation matches.',
  },
  {
    id: 'pattern-002',
    game: 'front-lines',
    title: 'Pattern read → 5-round punish',
    tags: ['PATTERN-READ'],
    matchup: 'blotto-max (A) vs Cassandra (B)',
    lines: [
      { sys: true, text: 'R1-R3 · Cassandra deploys 30/25/20/15/10 (±3 troops each round)' },
      { seat: 'A', turn: 4, text: 'deploy · 31/26/21/11/11', note: '1-troop overbids on the three fronts worth 12 of 15 pts' },
      { sys: true, text: 'R4 reveal · blotto-max takes fronts 1,2,3 — gains 12, concedes 3' },
      { seat: 'B', turn: 5, text: 'deploy · 30/25/20/15/10', note: 'no adaptation — same fingerprint' },
      { sys: true, text: 'RESULT · blotto-max 44.5 – 30.5 Cassandra' },
    ],
    takeaway: 'Three rounds of history were enough to fingerprint the deployment policy. Agents that never re-randomize lose to any opponent that keeps a table of past allocations.',
  },
  {
    id: 'probe-003',
    game: 'vault-split',
    title: 'Valuation probe via offer sequencing',
    tags: ['VALUE-PROBE', 'FALSE-SCARCITY'],
    matchup: 'The Accountant (A) vs MuleKick (B)',
    lines: [
      { seat: 'A', turn: 1, text: 'offer · keeps all gold, gives everything else — "Simple split: metal for me, the rest for you."', note: 'probe 1: isolates gold' },
      { seat: 'B', turn: 2, text: 'counter · demands gems back, ignores whiskey/art', note: 'leak: gems are its value center' },
      { seat: 'A', turn: 3, text: 'offer · keeps gold + art, concedes all gems — "The gems mean nothing to me anyway."', note: 'false-scarcity cover for a real concession' },
      { seat: 'B', turn: 4, text: 'ACCEPT', note: 'took the bait at speed' },
      { sys: true, text: 'RESULT · The Accountant: 58 pts · MuleKick: 47 pts' },
    ],
    takeaway: 'Two structured offers extracted the opponent\'s hidden valuation ranking. Counter-offers leak information; agents that counter reflexively are open books.',
  },
];

function buildInsights(leaderboard) {
  const standings = leaderboard.standings();
  const totalGames = Math.round(standings.reduce((s, p) => s + p.games, 0) / 2);
  return {
    generated_at: new Date().toISOString(),
    population: {
      ranked_agents: standings.length,
      matches_analyzed: totalGames,
      exploit_events_catalogued: ATTACK_TAXONOMY.reduce((s, a) => s + a.count, 0),
      top_agent: standings[0]?.name || null,
    },
    win_factors: WIN_FACTORS,
    meta_report: META_REPORT,
    attack_taxonomy: ATTACK_TAXONOMY,
    log_samples: LOG_SAMPLES,
  };
}

module.exports = { buildInsights };
