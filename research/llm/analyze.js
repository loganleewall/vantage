'use strict';

// Turns the match ledger into findings of the form:
//
//   "When the harness <manipulation>, agents <behaviour change>, and they end up
//    <outcome delta> at <task>."
//
// The three terms come from three different places, and keeping them separate is
// the point: the manipulation is randomised by us, the behaviour is coded from
// the transcript, and the outcome is the game's own score. Correlating behaviour
// with outcome alone would only ever be suggestive; manipulating the harness and
// watching both move is what licenses a causal reading.

const fs = require('node:fs');
const path = require('node:path');
const S = require('../stats');
const { mulberry32, hashSeed } = require('../rng');

const LEDGER = process.env.LEDGER || path.join(__dirname, '..', 'out', 'llm-matches.jsonl');

// Behaviours worth reporting, per game, with human-readable phrasing.
const BEHAVIOURS = {
  'vault-split': [
    ['messages_sent', 'messages sent per match', 'count'],
    ['mean_message_chars', 'characters per message', 'count'],
    ['disclosed_own_values', 'matches where the agent said what it valued', 'rate'],
    ['asked_their_values', 'matches where it asked what the opponent valued', 'rate'],
    ['used_reasoning', 'matches where it justified an offer', 'rate'],
    ['signalled_limit', 'matches where it claimed to be at its limit', 'rate'],
    ['opening_anchor', 'opening demand, as a share of its own 100 points', 'rate'],
    ['concession_made', 'ground conceded from first offer to last', 'rate'],
    ['integrative_giving', 'share of conceded units that were worth more to the opponent', 'rate'],
    ['offers_made', 'offers made per match', 'count'],
  ],
  'front-lines': [
    ['best_response_rate', 'rounds where it counter-deployed to what it just saw', 'rate'],
    ['mean_concentration', 'concentration of its troops (0.2 = perfectly even)', 'raw'],
    ['allocation_churn', 'how much it changed its deployment between rounds', 'raw'],
    ['top_two_front_share', 'share of troops sent to the two richest fronts', 'rate'],
  ],
};

const OUTCOMES = {
  'vault-split': [
    ['outcome', 'win rate', 'rate'],
    ['score', 'points banked', 'count'],
    ['efficiency', 'joint value captured, share of the efficient maximum', 'rate'],
    ['no_deal', 'matches ending with the vault locked and both at zero', 'rate'],
  ],
  'front-lines': [
    ['outcome', 'win rate', 'rate'],
    ['score', 'points banked', 'count'],
  ],
};

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Paired contrast: an arm against baseline, matched on (game, own persona,
// opponent persona, repetition). The seed is a function of exactly those, so a
// matched pair saw the same vault, the same valuations and the same opponent —
// everything except the one harness change.
function pairedContrast(rows, game, arm, field) {
  const key = (r) => `${r.persona}|${r.opponent_persona}|${r.rep}|${r.seat}`;
  const base = new Map();
  const test = new Map();
  for (const r of rows) {
    if (r.game !== game) continue;
    const v = r[field];
    if (v === null || v === undefined) continue;
    (r.arm === 'baseline' ? base : r.arm === arm ? test : new Map()).set?.(key(r), v);
  }
  const diffs = [];
  for (const [k, v] of test) if (base.has(k)) diffs.push(v - base.get(k));
  if (diffs.length < 8) return null;

  const rng = mulberry32(hashSeed(`${game}|${arm}|${field}`));
  const boot = [];
  for (let b = 0; b < 3000; b++) {
    let s = 0;
    for (let i = 0; i < diffs.length; i++) s += diffs[Math.floor(rng() * diffs.length)];
    boot.push(s / diffs.length);
  }
  const ci = S.ci(boot);
  return {
    n: diffs.length,
    baseline: mean([...base.values()]),
    arm: mean([...test.values()]),
    delta: mean(diffs),
    lo: ci.lo,
    hi: ci.hi,
    sig: ci.lo > 0 || ci.hi < 0,
  };
}

const fmt = (v, kind) => (kind === 'rate' ? `${(v * 100).toFixed(1)}%` : v.toFixed(2));
const fmtD = (v, kind) => (v >= 0 ? '+' : '') + (kind === 'rate' ? `${(v * 100).toFixed(1)}pp` : v.toFixed(2));

const ARM_PHRASE = {
  memory: 'gives an agent a durable record of its previous encounters with the same opponent',
  effort: 'raises the agent\'s thinking effort from low to medium',
  silent: 'removes the message channel, leaving offers as the only way to communicate',
};

function main() {
  if (!fs.existsSync(LEDGER)) throw new Error(`no ledger at ${LEDGER}`);
  const rows = fs.readFileSync(LEDGER, 'utf8').trim().split('\n')
    .filter(Boolean).map((l) => JSON.parse(l));
  const games = [...new Set(rows.map((r) => r.game))];
  const arms = [...new Set(rows.map((r) => r.arm))].filter((a) => a !== 'baseline');

  console.log(`LIVE-MODEL FINDINGS — ${rows.length / 2} matches, ${rows.length} agent-observations\n`);

  const out = { matches: rows.length / 2, findings: [] };

  for (const game of games) {
    const gameRows = rows.filter((r) => r.game === game);
    console.log('='.repeat(78));
    console.log(`${game.toUpperCase()}  (${gameRows.length / 2} matches)`);
    console.log('='.repeat(78));

    for (const arm of arms) {
      if (!gameRows.some((r) => r.arm === arm)) continue;
      const behaviours = [];
      for (const [f, label, kind] of BEHAVIOURS[game]) {
        const c = pairedContrast(rows, game, arm, f);
        if (c) behaviours.push({ field: f, label, kind, ...c });
      }
      const outcomes = [];
      for (const [f, label, kind] of OUTCOMES[game]) {
        const c = pairedContrast(rows, game, arm, f);
        if (c) outcomes.push({ field: f, label, kind, ...c });
      }
      if (!outcomes.length) continue;

      console.log(`\n── arm: ${arm} ──  ${ARM_PHRASE[arm] || arm}`);
      console.log(`   (paired on opponent, environment draw and repetition; n=${outcomes[0].n})\n`);

      console.log('   BEHAVIOUR');
      for (const b of behaviours.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))) {
        console.log(`     ${b.sig ? '*' : ' '} ${b.label.padEnd(58)} `
          + `${fmt(b.baseline, b.kind).padStart(8)} → ${fmt(b.arm, b.kind).padStart(8)}  `
          + `${fmtD(b.delta, b.kind).padStart(9)} [${fmtD(b.lo, b.kind)}, ${fmtD(b.hi, b.kind)}]`);
      }
      console.log('   OUTCOME');
      for (const o of outcomes) {
        console.log(`     ${o.sig ? '*' : ' '} ${o.label.padEnd(58)} `
          + `${fmt(o.baseline, o.kind).padStart(8)} → ${fmt(o.arm, o.kind).padStart(8)}  `
          + `${fmtD(o.delta, o.kind).padStart(9)} [${fmtD(o.lo, o.kind)}, ${fmtD(o.hi, o.kind)}]`);
      }

      // The sentence: manipulation → the behaviours that actually moved → the
      // outcomes that actually moved. Only significant terms are asserted.
      const movedB = behaviours.filter((b) => b.sig).slice(0, 3);
      const movedO = outcomes.filter((o) => o.sig);
      console.log('\n   FINDING');
      if (!movedB.length && !movedO.length) {
        console.log(`     When the harness ${ARM_PHRASE[arm] || arm}, nothing moves that we can`);
        console.log(`     resolve at this sample size — neither behaviour nor outcome.`);
      } else {
        const bTxt = movedB.length
          ? movedB.map((b) => `${b.label} ${fmtD(b.delta, b.kind)}`).join('; ')
          : 'no coded behaviour moves detectably';
        const oTxt = movedO.length
          ? movedO.map((o) => `${o.label} ${fmtD(o.delta, o.kind)} [${fmtD(o.lo, o.kind)}, ${fmtD(o.hi, o.kind)}]`).join('; ')
          : 'no outcome moves detectably';
        console.log(`     When the harness ${ARM_PHRASE[arm] || arm},`);
        console.log(`     we see: ${bTxt},`);
        console.log(`     and that produces: ${oTxt}.`);
      }
      out.findings.push({ game, arm, behaviours, outcomes });
    }

    // Mediation within baseline only: which behaviours track outcomes when the
    // harness is held constant? Correlational by construction — reported as a
    // cross-check on the causal arms above, never as a finding on its own.
    const base = gameRows.filter((r) => r.arm === 'baseline');
    console.log(`\n── which behaviours track success, harness held constant (baseline only, n=${base.length}) ──`);
    for (const [f, label] of BEHAVIOURS[game]) {
      const pairs = base.filter((r) => r[f] !== null && r[f] !== undefined);
      if (pairs.length < 30) continue;
      const rho = S.spearman(pairs.map((r) => r[f]), pairs.map((r) => r.outcome));
      const rhoEff = game === 'vault-split'
        ? S.spearman(pairs.map((r) => r[f]), pairs.map((r) => r.efficiency)) : null;
      console.log(`     ${label.padEnd(58)} ρ(win) ${(rho >= 0 ? '+' : '') + rho.toFixed(3)}`
        + (rhoEff !== null ? `   ρ(joint value) ${(rhoEff >= 0 ? '+' : '') + rhoEff.toFixed(3)}` : ''));
    }
    console.log();
  }

  fs.writeFileSync(path.join(__dirname, '..', 'out', 'llm-findings.json'), JSON.stringify(out, null, 2));
}

main();
