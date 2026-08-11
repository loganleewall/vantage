'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { mulberry32, hashSeed } = require('../rng');
const S = require('../stats');
const G = require('./game');
const A = require('./agents');

const REPS = Number(process.env.REPS || 40);
const MASTER = Number(process.env.SEED || 20260807);
const OUT = path.join(__dirname, '..', 'out');
const ARM_KEYS = Object.keys(A.ARMS);
const TIERS = [0, 2];

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------
function runPair({ styleA, styleB, task, arm, tier, dossier, rng }) {
  const agents = {
    A: A.newAgent(styleA, 'A', task, tier, dossier),
    B: A.newAgent(styleB, 'B', task, tier, dossier),
  };
  let agreementRound = null;
  for (let round = 0; round < task.rounds; round++) {
    // Simultaneous: both choose against the same state, then messages land.
    const acts = { A: A.act(agents.A, task, arm, round, rng), B: A.act(agents.B, task, arm, round, rng) };
    A.receive(agents.A, acts.B, task, arm, rng);
    A.receive(agents.B, acts.A, task, arm, rng);
    if (agreementRound === null) {
      let all = true;
      for (let s = 0; s < task.slots; s++) if (agents.A.iface[s] !== agents.B.iface[s]) all = false;
      if (all) agreementRound = round + 1;
    }
  }

  const sc = G.score(task, agents);
  // How much of the information that had to cross actually crossed?
  const crosswise = task.reqs.filter((r) => r.holder !== G.SEAT_OF_MODULE[r.module]);
  const landed = crosswise.filter((r) => agents[G.SEAT_OF_MODULE[r.module]].known.has(r.id)).length;
  const agreed = [];
  for (let s = 0; s < task.slots; s++) agreed.push(agents.A.iface[s] === agents.B.iface[s]);

  // Carry the settled convention forward for M2. Only slots both sides landed
  // on are remembered — a disagreement teaches nothing worth keeping.
  if (tier >= 2 && dossier) {
    for (let s = 0; s < task.slots; s++) if (agreed[s]) dossier.agreed[s] = agents.A.iface[s];
  }

  return {
    effectiveness: sc.effectiveness,
    unit: sc.unit,
    integration: sc.integration,
    disclosure: crosswise.length ? landed / crosswise.length : 1,
    slotsAgreed: agreed.filter(Boolean).length,
    fullAgreement: agreed.every(Boolean) ? 1 : 0,
    agreementRound,
    messages: agents.A.messages + agents.B.messages,
    items: agents.A.itemsSent + agents.B.itemsSent,
    rework: agents.A.rework + agents.B.rework,
  };
}

// The solo control: one agent, both briefs, both modules, same work capacity per
// round. Its interface is self-consistent by construction, so all it can lose is
// unfinished requirements.
const SOLO = (() => {
  const unit = Math.min(G.ROUNDS * G.WORK_PER_WRITE, G.REQS);
  const s = G.scoreSolo({ reqs: Array.from({ length: G.REQS }, (_, i) => ({ id: i })), slots: G.SLOTS },
    new Set(Array.from({ length: unit }, (_, i) => i)));
  return s.effectiveness;
})();

// ---------------------------------------------------------------------------
// Experiment
// ---------------------------------------------------------------------------
function run() {
  const pairs = [];
  for (let i = 0; i < A.STYLES.length; i++) {
    for (let j = i; j < A.STYLES.length; j++) pairs.push([A.STYLES[i], A.STYLES[j]]);
  }
  console.log(`Split Stack — ${A.STYLES.length} styles, ${pairs.length} pairings, `
    + `${ARM_KEYS.length} harness arms, ${TIERS.length} memory tiers, ${REPS} tasks each`);

  const rows = [];
  const t0 = Date.now();
  for (const arm of ARM_KEYS) {
    for (const tier of TIERS) {
      for (const [sa, sb] of pairs) {
        const pairKey = `${sa.id}|${sb.id}`;
        const dossier = { agreed: new Array(G.SLOTS).fill(null) };
        for (let rep = 0; rep < REPS; rep++) {
          // The task is a pure function of (pair, tier, rep) and NOT of the arm,
          // so every arm sees an identical sequence of tasks. Contrasts are then
          // exactly blocked on task difficulty — the same trick that bought an
          // order of magnitude in the adversarial study.
          const task = G.makeTask(mulberry32(hashSeed(`${MASTER}|task|${pairKey}|${tier}|${rep}`)));
          const rng = mulberry32(hashSeed(`${MASTER}|policy|${pairKey}|${tier}|${rep}|${arm}`));
          const r = runPair({
            styleA: sa, styleB: sb, task, arm: A.ARMS[arm], tier,
            dossier: tier >= 2 ? dossier : null, rng,
          });
          rows.push({
            arm, tier, pair: pairKey, styleA: sa.id, styleB: sb.id, rep,
            block: `${pairKey}|${tier}|${rep}`,
            surplus: r.effectiveness - SOLO,
            ...r,
          });
        }
      }
    }
  }
  console.log(`  ${rows.length} runs in ${((Date.now() - t0) / 1000).toFixed(1)}s`
    + `  ·  solo baseline ${(SOLO * 100).toFixed(1)}%`);
  return rows;
}

// ---------------------------------------------------------------------------
// Paired contrast between two arms, blocked on (pair, tier, task).
// ---------------------------------------------------------------------------
function pairedArmContrast(rows, armHi, armLo, field, tier = null) {
  const pick = (arm) => {
    const m = new Map();
    for (const r of rows) {
      if (r.arm !== arm) continue;
      if (tier !== null && r.tier !== tier) continue;
      m.set(r.block, r[field]);
    }
    return m;
  };
  const hi = pick(armHi), lo = pick(armLo);
  const diffs = [];
  for (const [b, v] of hi) if (lo.has(b)) diffs.push(v - lo.get(b));
  const rng = mulberry32(hashSeed(`${MASTER}|${armHi}|${armLo}|${field}|${tier}`));
  const boot = [];
  for (let k = 0; k < 2000; k++) {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++) sum += diffs[Math.floor(rng() * diffs.length)];
    boot.push(sum / diffs.length);
  }
  const iv = S.ci(boot);
  return { mean: S.mean(diffs), lo: iv.lo, hi: iv.hi, n: diffs.length, sig: iv.lo > 0 || iv.hi < 0 };
}

function meanBy(rows, filter, field) {
  const v = rows.filter(filter).map((r) => r[field]);
  return v.length ? S.mean(v) : null;
}

const pct = (x, d = 1) => (x * 100).toFixed(d);
const signedPct = (x, d = 1) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d);
const fmt = (x, d = 1) => (x === null || x === undefined ? '—' : x.toFixed(d));

function report(rows) {
  const out = { meta: { runs: rows.length, solo: SOLO, reps: REPS, seed: MASTER }, arms: [], styles: [], memory: null, mediation: {} };
  const base = (f, tier = null) => meanBy(rows, (r) => r.arm === 'baseline' && (tier === null || r.tier === tier), f);

  console.log('\n════ HARNESS ARMS (paired on task, vs baseline) ════');
  const MED = [
    ['disclosure', 'information that had to cross actually crossing'],
    ['fullAgreement', 'pairs settling every interface slot'],
    ['rework', 'rework after building had started'],
    ['messages', 'messages sent'],
  ];
  for (const arm of ARM_KEYS) {
    if (arm === 'baseline') continue;
    const eff = pairedArmContrast(rows, arm, 'baseline', 'effectiveness');
    const meds = MED.map(([f, label]) => ({
      field: f, label,
      from: base(f), to: meanBy(rows, (r) => r.arm === arm, f),
      d: pairedArmContrast(rows, arm, 'baseline', f),
    }));
    const rec = { arm, label: A.ARM_LABEL[arm], effect: eff, mediators: meds };
    out.arms.push(rec);
    console.log(`\n▸ ${A.ARM_LABEL[arm]}`);
    console.log(`    app completed   ${signedPct(eff.mean)} pts [${signedPct(eff.lo)}, ${signedPct(eff.hi)}]`
      + `${eff.sig ? '  *' : '  (n.s.)'}   n=${eff.n} blocks`);
    for (const m of meds) {
      const unit = m.field === 'messages' || m.field === 'rework' ? '' : '%';
      const scale = unit === '%' ? 100 : 1;
      console.log(`    ${m.field.padEnd(14)} ${(m.from * scale).toFixed(1)}${unit} → ${(m.to * scale).toFixed(1)}${unit}`
        + `   (${m.d.mean >= 0 ? '+' : ''}${(m.d.mean * scale).toFixed(2)}${m.d.sig ? ' *' : ''})`);
    }
  }

  console.log('\n════ STYLES — partner-averaged (who lifts the pair?) ════');
  console.log('style'.padEnd(15) + 'app done'.padStart(10) + 'vs solo'.padStart(10)
    + 'disclosure'.padStart(12) + 'agreement'.padStart(11) + 'msgs'.padStart(7));
  const styleRows = A.STYLES.map((st) => {
    const f = (r) => r.arm === 'baseline' && r.tier === 0 && (r.styleA === st.id || r.styleB === st.id);
    return {
      id: st.id, name: st.name,
      effectiveness: meanBy(rows, f, 'effectiveness'),
      surplus: meanBy(rows, f, 'surplus'),
      disclosure: meanBy(rows, f, 'disclosure'),
      agreement: meanBy(rows, f, 'fullAgreement'),
      messages: meanBy(rows, f, 'messages'),
    };
  }).sort((a, b) => b.effectiveness - a.effectiveness);
  out.styles = styleRows;
  for (const s of styleRows) {
    console.log(s.name.padEnd(15) + (pct(s.effectiveness) + '%').padStart(10)
      + (signedPct(s.surplus) + 'pt').padStart(10) + (pct(s.disclosure) + '%').padStart(12)
      + (pct(s.agreement) + '%').padStart(11) + fmt(s.messages).padStart(7));
  }

  console.log('\n════ SYMMETRIC vs COMPLEMENTARY DEFERENCE ════');
  const cell = (a, b) => meanBy(rows,
    (r) => r.arm === 'baseline' && r.tier === 0
      && ((r.styleA === a && r.styleB === b) || (r.styleA === b && r.styleB === a)), 'fullAgreement');
  const combos = [
    ['grounder', 'grounder', 'both defer'],
    ['architect', 'architect', 'neither defers'],
    ['grounder', 'architect', 'one defers, one holds'],
    ['grounder', 'builder', 'one defers, one silent'],
  ];
  out.deference = combos.map(([a, b, why]) => ({ a, b, why, agreement: cell(a, b) }));
  for (const [a, b, why] of combos) {
    console.log(`  ${(a + ' × ' + b).padEnd(26)} ${why.padEnd(24)} all slots agreed: ${pct(cell(a, b))}%`);
  }

  console.log('\n════ TEAMMATE MEMORY (M2 vs M0, paired) ════');
  const memBlocks = () => {
    const m0 = new Map(), m2 = new Map();
    for (const r of rows) {
      if (r.arm !== 'baseline') continue;
      const k = `${r.pair}|${r.rep}`;
      (r.tier === 0 ? m0 : m2).set(k, r);
    }
    const d = [];
    for (const [k, v] of m2) if (m0.has(k)) d.push({ eff: v.effectiveness - m0.get(k).effectiveness, rep: v.rep });
    return d;
  };
  const md = memBlocks();
  const rng = mulberry32(1234);
  const bootMem = [];
  for (let k = 0; k < 2000; k++) {
    let s = 0;
    for (let i = 0; i < md.length; i++) s += md[Math.floor(rng() * md.length)].eff;
    bootMem.push(s / md.length);
  }
  const mi = S.ci(bootMem);
  out.memory = { mean: S.mean(md.map((d) => d.eff)), lo: mi.lo, hi: mi.hi, n: md.length };
  console.log(`  overall  ${signedPct(out.memory.mean)} pts [${signedPct(mi.lo)}, ${signedPct(mi.hi)}]`);

  // The question the solo control exists to answer: is two agents ever better
  // than one? Reported per tier, because the answer turns out to depend on it.
  const eff0 = meanBy(rows, (r) => r.arm === 'baseline' && r.tier === 0, 'effectiveness');
  const eff2 = meanBy(rows, (r) => r.arm === 'baseline' && r.tier === 2, 'effectiveness');
  const best = meanBy(rows, (r) => r.arm === 'shared_contract' && r.tier === 2, 'effectiveness');
  out.surplus = { solo: SOLO, m0: eff0 - SOLO, m2: eff2 - SOLO, best: best - SOLO };
  console.log(`\n  solo agent doing both halves alone      ${pct(SOLO)}%`);
  console.log(`  pair, first time working together      ${pct(eff0)}%   surplus ${signedPct(eff0 - SOLO)} pts`);
  console.log(`  pair with an established convention    ${pct(eff2)}%   surplus ${signedPct(eff2 - SOLO)} pts`);
  console.log(`  + shared contract artifact             ${pct(best)}%   surplus ${signedPct(best - SOLO)} pts`);
  const byRep = (from, to) => S.mean(md.filter((d) => d.rep >= from && d.rep < to).map((d) => d.eff));
  console.log(`  1st task with this partner ${signedPct(byRep(0, 1))} pts`
    + `   ·  tasks 2–5 ${signedPct(byRep(1, 5))}  ·  tasks 6+ ${signedPct(byRep(5, REPS))}`);
  out.memory.curve = { first: byRep(0, 1), early: byRep(1, 5), later: byRep(5, REPS) };

  // How much of the outcome is "which agents are these" versus "how are they
  // wired"? One-way η² per factor — descriptive, not an orthogonal partition,
  // because the design is crossed and these will not sum to 1.
  console.log('\n════ WHO vs HOW — variance explained (one-way η², descriptive) ════');
  const grand = S.mean(rows.map((r) => r.effectiveness));
  const ssTotal = rows.reduce((a, r) => a + (r.effectiveness - grand) ** 2, 0);
  const oneWay = (key) => {
    const g = new Map();
    for (const r of rows) {
      const k = key(r);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(r.effectiveness);
    }
    let ss = 0;
    for (const [, v] of g) ss += v.length * (S.mean(v) - grand) ** 2;
    return { eta: ss / ssTotal, levels: g.size };
  };
  const who = oneWay((r) => r.pair);
  const arm = oneWay((r) => r.arm);
  const tier = oneWay((r) => r.tier);
  const how = oneWay((r) => `${r.arm}|${r.tier}`);
  out.variance = { who, arm, tier, how };
  console.log(`  WHO  agent pairing (${who.levels} pairings)        η² = ${who.eta.toFixed(3)}`);
  console.log(`  HOW  harness arm (${arm.levels})                    η² = ${arm.eta.toFixed(3)}`);
  console.log(`  HOW  memory tier (${tier.levels})                    η² = ${tier.eta.toFixed(3)}`);
  console.log(`  HOW  harness × memory combined (${how.levels})      η² = ${how.eta.toFixed(3)}`);

  console.log('\n════ MEDIATION — do the behaviours track the outcome? ════');
  const bl = rows.filter((r) => r.arm === 'baseline' && r.tier === 0);
  for (const [f, label] of [['disclosure', 'information crossing'], ['fullAgreement', 'interface agreed'],
    ['messages', 'messages sent'], ['rework', 'rework']]) {
    const rho = S.spearman(bl.map((r) => r[f]), bl.map((r) => r.effectiveness));
    out.mediation[f] = rho;
    console.log(`  ${label.padEnd(24)} ρ with app completed = ${rho >= 0 ? '+' : ''}${rho.toFixed(3)}`);
  }

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'coop-results.json'), JSON.stringify(out, null, 2));
  console.log(`\nWrote ${path.join(OUT, 'coop-results.json')}`);
  return out;
}

if (require.main === module) report(run());
module.exports = { run, report };
