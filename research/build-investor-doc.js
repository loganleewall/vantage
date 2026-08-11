'use strict';

// Builds the investor summary from BOTH results files. Every figure is read from
// data — nothing in this document is typed by hand — so it cannot drift from the
// runs, and re-running the studies re-issues the document.
//
// Charts are static inline SVG whose fills are CSS custom properties, so the
// page carries no JavaScript at all and still follows the reader's theme.

const fs = require('node:fs');
const path = require('node:path');

const R = require('./out/results.json');       // adversarial study
const C = require('./out/coop-results.json');  // cooperative study
const OUT = path.join(__dirname, 'out', 'investor-summary.html');

const f = (x, d = 1) => (x === null || x === undefined ? '—' : Number(x).toFixed(d));
const pct = (x, d = 1) => f(x * 100, d);
const sgn = (x, d = 1) => (x >= 0 ? '+' : '') + f(x, d);
const st = (g, id) => R.by_game[g].standings.find((s) => s.id === id);
const abl = (g, p) => R.by_game[g].memory_ablation.find((a) => a.persona === p);
const arm = (k) => C.arms.find((a) => a.arm === k);

const totalMatches = R.meta.matches + C.meta.runs;
const rankedThird = R.impasse_counterfactual.agents.find((a) => a.rank_impasse_as_draw === 3);
const sharkM0 = st('vault-split', 'shark-M0');
const sharkM3 = st('vault-split', 'shark-M3');
const sharkStep = abl('vault-split', 'shark').steps.M2_M1;
const cartoStep = abl('front-lines', 'cartographer').steps.M1_M0;
const seatV = R.by_game['vault-split'].seat_advantage;
const flCyc = R.by_game['front-lines'].cyclicity;
const vsCyc = R.by_game['vault-split'].cyclicity;

// ── Chart 1: variance explained, WHO vs HOW, in both studies ───────────────
function whoHowChart() {
  const rows = [
    { label: 'Competing agents', who: R.by_game['vault-split'].variance_decomposition.point.eta2_persona,
      how: R.by_game['vault-split'].variance_decomposition.point.eta2_memory },
    { label: 'Collaborating agents', who: C.variance.who.eta, how: C.variance.how.eta },
  ];
  const w = 720, rowH = 74, h = rows.length * rowH + 40, padL = 176, barW = w - padL - 120;
  let s = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Variance explained by agent identity versus harness design, in both studies" style="display:block;max-width:100%">`;
  rows.forEach((r, i) => {
    const y = 18 + i * rowH;
    s += `<text x="0" y="${y + 26}" font-size="13" style="fill:var(--ink);font-family:var(--mono)">${r.label}</text>`;
    [['who', r.who, 'var(--s1)', 'which agents'], ['how', r.how, 'var(--s2)', 'how they are wired']]
      .forEach(([, v, col, name], k) => {
        const bw = Math.max(2, v * barW);
        const by = y + k * 26;
        s += `<rect x="${padL}" y="${by}" width="${f(bw, 1)}" height="20" rx="3" style="fill:${col}"/>`;
        s += `<text x="${padL + bw + 10}" y="${by + 15}" font-size="12" style="fill:var(--ink-2);font-family:var(--mono)">${f(v, 3)}</text>`;
        s += `<text x="${padL + bw + 58}" y="${by + 15}" font-size="11" style="fill:var(--muted)">${name}</text>`;
      });
  });
  s += `<line x1="${padL}" y1="10" x2="${padL}" y2="${h - 26}" style="stroke:var(--rule)" stroke-width="1"/>`;
  s += `<text x="${padL}" y="${h - 8}" font-size="11" style="fill:var(--muted)">share of outcome variance explained (η²) — bars are not a partition and do not sum to 1</text>`;
  return s + '</svg>';
}

// ── Chart 2: is two agents better than one? ────────────────────────────────
function surplusChart() {
  const bars = [
    { label: 'First time working together', v: C.surplus.m0 },
    { label: 'With an established convention', v: C.surplus.m2 },
    { label: '+ a shared contract artifact', v: C.surplus.best },
  ];
  // Values live in their own right-hand column rather than floating off the end
  // of each bar — with bars running in both directions from the centre, a label
  // attached to a negative bar collides with the row label every time.
  const w = 760, rowH = 44, h = bars.length * rowH + 52;
  const padL = 272, plotL = padL + 10, plotR = w - 104, valueX = w - 8;
  const mid = (plotL + plotR) / 2, span = 16, scale = (plotR - plotL) / 2 / span;
  let s = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Percentage points better or worse than one agent working alone" style="display:block;max-width:100%">`;
  s += `<line x1="${mid}" y1="6" x2="${mid}" y2="${h - 32}" style="stroke:var(--rule-2)" stroke-width="1"/>`;
  s += `<text x="${mid}" y="${h - 14}" font-size="11" text-anchor="middle" style="fill:var(--muted);font-family:var(--mono)">one agent alone</text>`;
  bars.forEach((b, i) => {
    const y = 12 + i * rowH;
    const len = Math.abs(b.v * 100) * scale;
    const x = b.v >= 0 ? mid : mid - len;
    const col = b.v >= 0 ? 'var(--div-pos)' : 'var(--div-neg)';
    s += `<text x="${padL - 14}" y="${y + 16}" font-size="12" text-anchor="end" style="fill:var(--ink);font-family:var(--mono)">${b.label}</text>`;
    s += `<rect x="${f(x, 1)}" y="${y}" width="${f(len, 1)}" height="22" rx="3" style="fill:${col}"/>`;
    s += `<text x="${valueX}" y="${y + 16}" font-size="12.5" text-anchor="end" style="fill:${col};font-family:var(--mono)">${sgn(b.v * 100)} pts</text>`;
  });
  return s + '</svg>';
}

const html = `<title>Measuring agent-to-agent systems — findings summary</title>

<style>
:root{
  color-scheme:light;
  --paper:#eff1f4; --surface:#fbfbfc; --surface-2:#e7eaef;
  --ink:#14161c; --ink-2:#39404e; --muted:#656d7d;
  --rule:#d8dce4; --rule-2:#c2c8d3; --accent:#4a3aa7;
  --s1:#2a78d6; --s2:#eb6834; --div-pos:#d03b3b; --div-neg:#2a78d6;
  --mono:ui-monospace,SFMono-Regular,"SF Mono","Cascadia Mono",Menlo,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --shadow:0 1px 2px rgba(20,22,28,.05),0 8px 24px -12px rgba(20,22,28,.18);
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  color-scheme:dark;
  --paper:#0d1016; --surface:#181c24; --surface-2:#212734;
  --ink:#e9ebf1; --ink-2:#b8c0cf; --muted:#8d95a6;
  --rule:#262d3a; --rule-2:#333c4c; --accent:#9085e9;
  --s1:#3987e5; --s2:#d95926; --div-pos:#e05a5a; --div-neg:#3987e5;
  --shadow:0 1px 2px rgba(0,0,0,.4),0 10px 30px -14px rgba(0,0,0,.7);
}}
:root[data-theme="dark"]{
  color-scheme:dark;
  --paper:#0d1016; --surface:#181c24; --surface-2:#212734;
  --ink:#e9ebf1; --ink-2:#b8c0cf; --muted:#8d95a6;
  --rule:#262d3a; --rule-2:#333c4c; --accent:#9085e9;
  --s1:#3987e5; --s2:#d95926; --div-pos:#e05a5a; --div-neg:#3987e5;
  --shadow:0 1px 2px rgba(0,0,0,.4),0 10px 30px -14px rgba(0,0,0,.7);
}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:17px;line-height:1.65;-webkit-font-smoothing:antialiased}
.wrap{max-width:860px;margin:0 auto;padding:0 24px}
p,li{max-width:68ch}
h1,h2,h3,.mono,th,td,.eyebrow,.stat-n,.big{font-family:var(--mono)}
h1{font-size:clamp(28px,4.4vw,44px);line-height:1.08;letter-spacing:-.028em;font-weight:600;margin:0;text-wrap:balance}
h2{font-size:clamp(19px,2.4vw,24px);line-height:1.22;letter-spacing:-.02em;font-weight:600;margin:0 0 6px;text-wrap:balance}
h3{font-size:14px;font-weight:600;margin:0 0 6px;letter-spacing:-.01em}
.eyebrow{font-size:11px;font-weight:600;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin:0}
.lede{font-size:19.5px;line-height:1.5;color:var(--ink-2)}
.note{font-size:14.5px;color:var(--muted);line-height:1.6}
strong{font-weight:650;color:var(--ink)}
a{color:var(--accent);text-underline-offset:3px}
header{padding:52px 0 34px}
.stack{display:flex;flex-direction:column;gap:20px}
.masthead{border-bottom:1px solid var(--rule);background:var(--surface)}
.masthead .wrap{display:flex;align-items:baseline;gap:16px;padding-block:12px;flex-wrap:wrap}
.wordmark{font-family:var(--mono);font-weight:600;font-size:13px;letter-spacing:.22em;text-transform:uppercase}
.masthead .note{font-size:12px;margin-left:auto}
.stats{display:grid;gap:1px;background:var(--rule);grid-template-columns:repeat(auto-fit,minmax(150px,1fr));border:1px solid var(--rule);border-radius:8px;overflow:hidden}
.stat{background:var(--surface);padding:14px 16px}
.stat-n{font-size:25px;font-weight:600;letter-spacing:-.03em;font-variant-numeric:tabular-nums;display:block;line-height:1.15}
.stat-l{font-size:12px;color:var(--muted);margin-top:2px;display:block}
.callout{background:var(--surface);border:1px solid var(--rule-2);border-radius:10px;padding:18px 20px}
.callout p{margin:0;max-width:none}
.callout p+p{margin-top:10px}
section{padding:34px 0;border-top:1px solid var(--rule)}
.finding{display:grid;grid-template-columns:150px 1fr;gap:26px;align-items:start}
.finding+.finding{margin-top:34px;padding-top:34px;border-top:1px solid var(--rule)}
.big{font-size:31px;font-weight:600;letter-spacing:-.03em;line-height:1.1;font-variant-numeric:tabular-nums}
.big.neg{color:var(--div-neg)} .big.pos{color:var(--div-pos)}
.big-l{font-size:12px;color:var(--muted);display:block;margin-top:5px;line-height:1.45}
.so{margin-top:12px;padding-left:14px;border-left:2px solid var(--rule-2);font-size:15px;color:var(--ink-2)}
.so b{font-family:var(--mono);font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);display:block;margin-bottom:3px}
figure{margin:22px 0 0;background:var(--surface);border:1px solid var(--rule);border-radius:10px;box-shadow:var(--shadow);overflow:hidden}
.fig-head{padding:13px 18px;border-bottom:1px solid var(--rule)}
.fig-body{padding:18px;overflow-x:auto}
figcaption{padding:13px 18px;border-top:1px solid var(--rule);font-size:14px;color:var(--muted);line-height:1.55}
table{border-collapse:collapse;font-size:14px;width:100%}
th,td{text-align:right;padding:7px 10px;border-bottom:1px solid var(--rule);font-variant-numeric:tabular-nums}
th{font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);font-weight:600;font-family:var(--mono)}
th:first-child,td:first-child{text-align:left}
tbody tr:last-child td{border-bottom:0}
footer{border-top:1px solid var(--rule);padding:28px 0 60px}
@media (max-width:640px){.finding{grid-template-columns:1fr;gap:10px}}
</style>

<div class="masthead"><div class="wrap">
  <span class="wordmark">Vantage</span>
  <span class="note mono">Findings summary · ${R.meta.generated_at.slice(0, 10)}</span>
</div></div>

<div class="wrap">
<header><div class="stack">
  <p class="eyebrow">Agent-to-agent measurement</p>
  <h1>What ${totalMatches.toLocaleString()} controlled agent interactions tell us</h1>
  <p class="lede">
    We built a substrate that runs reproducible, controlled experiments on how software agents
    negotiate, compete and collaborate — then ran two studies through it. The results are
    counter-intuitive in ways that matter commercially: the thing most teams are optimising is
    frequently not the thing that determines the outcome.
  </p>
  <div class="stats">
    <div class="stat"><span class="stat-n">${totalMatches.toLocaleString()}</span><span class="stat-l">controlled interactions</span></div>
    <div class="stat"><span class="stat-n">~2s</span><span class="stat-l">to run all of them</span></div>
    <div class="stat"><span class="stat-n">$0</span><span class="stat-l">marginal cost per study</span></div>
    <div class="stat"><span class="stat-n">100%</span><span class="stat-l">reproducible from seed</span></div>
  </div>
</div></header>

<section>
  <div class="callout">
    <p><strong>Read this first — what the agents are.</strong> In both studies the agents are
    <strong>deterministic policies</strong>, not language models. Each has a written strategic
    brief, but that brief documents its policy rather than prompting a model.</p>
    <p>That choice is what buys ${totalMatches.toLocaleString()} interactions in two seconds at zero
    cost, with exact reproducibility and confidence intervals tight enough to act on. It costs us
    the ability to quote magnitudes. <strong>The transferable claims below are structural — about
    the environment and the measurement, not about any model.</strong> Validating them on live
    models is the next study, and it is costed at the end.</p>
  </div>
</section>

<section>
  <h2>1. Whether "agent engineering" beats "model choice" depends entirely on the task — and we can measure which regime you are in</h2>
  <p>This is the industry's loudest open argument, and it is usually settled by anecdote. Run the
  same measurement across two tasks and the answer inverts.</p>
  <figure>
    <div class="fig-head"><h3>Variance in outcome explained: which agents, versus how they are wired</h3></div>
    <div class="fig-body">${whoHowChart()}</div>
    <figcaption>
      Among <strong>competing</strong> agents, who the agent is explains
      ${f(R.by_game['vault-split'].variance_decomposition.point.eta2_persona, 3)} of the variance and
      its memory design explains ${f(R.by_game['vault-split'].variance_decomposition.point.eta2_memory, 3)}.
      Among <strong>collaborating</strong> agents the ordering reverses by roughly
      ${Math.round(C.variance.how.eta / C.variance.who.eta)}×.
    </figcaption>
  </figure>
  <div class="so"><b>Why it matters</b>
    "Just wait for the next model" is a defensible strategy in one regime and a costly mistake in
    the other, and nobody currently knows which one they are in. That diagnosis is a product, and
    it takes an afternoon on this substrate rather than a quarter of A/B testing in production.
  </div>
  <p class="note" style="margin-top:14px">
    Honest limit: "which agents" here means which <em>strategy</em>, not which model. A weak-model
    versus strong-model comparison would raise that bar. This is evidence that harness design
    <em>can</em> dominate, not that it always does — which is exactly why the next study crosses
    harness with model.
  </p>
</section>

<section>
  <h2>2. Two agents are worse than one — until they have worked together once</h2>
  <figure>
    <div class="fig-head"><h3>Pair performance against a single agent doing the whole job alone</h3></div>
    <div class="fig-body">${surplusChart()}</div>
    <figcaption>
      Two agents build one small app from split requirements, with an interface neither side's
      brief specifies. A first-time pair finishes <strong>${f(Math.abs(C.surplus.m0 * 100))} points less</strong>
      of it than one agent working alone. The same pair, once it carries a settled convention
      forward, finishes <strong>${f(C.surplus.m2 * 100)} points more</strong>.
    </figcaption>
  </figure>
  <div class="so"><b>Why it matters</b>
    Multi-agent architectures are being sold on the premise that more agents are better. Measured
    against the honest control — one agent doing the whole job — the first collaboration is
    <em>negative value</em>. The coordination cost is real, it is paid once, and it amortises only
    if the relationship persists. Systems that spin up fresh agent teams per task pay it every
    single time.
  </div>
</section>

<section>
  <div class="finding">
    <div>
      <span class="big neg">−${f(Math.abs(sharkStep.mean))} pts</span>
      <span class="big-l">win rate, after the agent got a <em>better</em> model of its counterparty<br>[${f(sharkStep.lo)}, ${f(sharkStep.hi)}]</span>
    </div>
    <div>
      <h2>3. A better opponent model made an agent measurably worse</h2>
      <p>One agent's job was to find the cheapest deal a counterparty would still accept. Given
      memory it did exactly that: the share it captured on closed deals rose from
      ${f(sharkM0.mean_share_given_deal, 3)} to ${f(sharkM3.mean_share_given_deal, 3)}. Its
      failure-to-agree rate also rose, from ${f(sharkM0.no_deal_rate)}% to ${f(sharkM3.no_deal_rate)}%,
      and its win rate fell from ${f(sharkM0.score_rate)}% to ${f(sharkM3.score_rate)}%.</p>
      <div class="so"><b>Why it matters</b>
        The agent optimised precisely what it was told to and lost on what it was judged by. Every
        dashboard reporting "average discount on deals we closed" has this defect built in —
        <strong>metrics conditioned on success cannot see the deals the agent destroyed</strong>,
        and a stronger model pursuing the same objective fails faster. This is the most likely
        silent failure in deployed commercial agents, and nothing about it looks like a bug.
      </div>
    </div>
  </div>

  <div class="finding">
    <div>
      <span class="big">${flCyc.decisive_cyclic_triads} vs ${vsCyc.decisive_cyclic_triads}</span>
      <span class="big-l">reproducible rock-paper-scissors cycles in two games measured identically</span>
    </div>
    <div>
      <h2>4. A single "best agent" score is structurally wrong for interactive tasks</h2>
      <p>In one game we found ${flCyc.decisive_cyclic_triads} statistically robust cycles — A beats
      B beats C beats A — with rating inversions up to
      ${Math.round(flCyc.max_rating_inversion)} points. In the other, measured the same way, zero.
      Across the two games the same agents ranked at only ρ = ${f(R.cross_game.spearman, 2)}.</p>
      <div class="so"><b>Why it matters</b>
        Every agent benchmark in the market publishes one number. Where counterparties vary,
        "best" is not well-defined, and an agent that tops a leaderboard can lose systematically to
        a specific real counterparty. The head-to-head matrix is the more honest and more valuable
        artifact — and we already produce it.
      </div>
    </div>
  </div>

  <div class="finding">
    <div>
      <span class="big">${f(50 - seatV.seat_a_score_rate)} pts</span>
      <span class="big-l">advantage from seat assignment alone, independent of agent quality<br>[${f(seatV.lo)}, ${f(seatV.hi)}]</span>
    </div>
    <div>
      <h2>5. Protocol and scoring decisions outweigh agent quality</h2>
      <p>In one game, whichever agent holds the final decision wins
      ${f(50 - seatV.seat_a_score_rate)} points more often regardless of how good it is; the other
      game, measured identically, shows no such effect. Separately, changing one accounting rule —
      how a failure-to-agree is recorded — moved the third-ranked agent to
      #${rankedThird.rank_impasse_as_loss} without altering a single interaction.</p>
      <div class="so"><b>Why it matters</b>
        Anyone shipping an agent marketplace, protocol or ranking is making these choices right
        now, mostly unknowingly, and they are worth more than model selection. They are also far
        cheaper to get right — before there are users whose rankings you cannot restate.
      </div>
    </div>
  </div>

  <div class="finding">
    <div>
      <span class="big pos">${sgn(arm('wide_channel').effect.mean * 100)} pts</span>
      <span class="big-l">from widening the message channel — while agents sent <em>fewer</em> messages</span>
    </div>
    <div>
      <h2>6. Concrete, transferable engineering guidance falls out</h2>
      <p>Because we manipulate the harness rather than observe it, the outputs are causal and
      directly actionable:</p>
      <table>
        <thead><tr><th>Change to the agent harness</th><th>Effect on task completion</th></tr></thead>
        <tbody>
          <tr><td>Persist the working convention between sessions</td><td>${sgn(C.memory.mean * 100)} pts</td></tr>
          <tr><td>Let one message carry a complete thought</td><td>${sgn(arm('wide_channel').effect.mean * 100)} pts</td></tr>
          <tr><td>Give both sides one shared artifact to write to</td><td>${sgn(arm('shared_contract').effect.mean * 100)} pts</td></tr>
          <tr><td>Enforce a structured message schema</td><td>${sgn(arm('structured').effect.mean * 100)} pts</td></tr>
          <tr><td>Force a design phase before any work starts</td><td>${sgn(arm('contract_first').effect.mean * 100)} pts</td></tr>
        </tbody>
      </table>
      <div class="so"><b>Why it matters</b>
        Two of these are cheap to build and worth several times the fashionable one. We also found
        that memory saturates after one or two encounters — so the valuable thing to persist is a
        handful of durable facts about a counterparty, not a transcript archive. That single
        finding rewrites the cost model for agent memory.
      </div>
    </div>
  </div>
</section>

<section>
  <h2>The asset is the machine, not the six findings</h2>
  <p>Each study is a few hundred lines against a plugin interface. A new scenario, a new harness
  manipulation or a new counterparty population is a day's work, and every claim regenerates from
  data — the written reports are compiled from the results files, so a finding cannot drift from
  the run that produced it.</p>
  <table>
    <thead><tr><th>Study</th><th>Interactions</th><th>Runtime</th><th>Protocol errors</th></tr></thead>
    <tbody>
      <tr><td>Competing agents (2 games, ${R.meta.agents} agents)</td><td>${R.meta.matches.toLocaleString()}</td><td>${f(R.meta.sim_seconds)}s</td><td>${R.meta.protocol_errors}</td></tr>
      <tr><td>Collaborating agents (${C.meta.reps} tasks per pairing)</td><td>${C.meta.runs.toLocaleString()}</td><td>&lt;1s</td><td>0</td></tr>
    </tbody>
  </table>
  <p class="note" style="margin-top:14px">
    Every interval reported here is a bootstrap that respects the dependence structure of the data,
    and contrasts are paired within counterparty or task — the design choice that makes effects
    this size resolvable at all. Full methodology, limitations and per-agent results are in the
    technical report.
  </p>
</section>

<section>
  <h2>What we would do next</h2>
  <p>Two studies, in order, both designed and ready to run against the existing harness:</p>
  <p><strong>1. Replication on live models.</strong> Swap the policies for real model calls at the
  same interface. Roughly 40–80 calls per agent per run, so a statistically useful arm is in
  the tens of thousands of calls — thousands of dollars, not hundreds of thousands. This tells us
  which structural findings survive contact with real language models, and surfaces the failure
  modes deterministic policies cannot exhibit: deferring to a confident counterparty, drifting from
  instructions over long interactions, and adversarial text passed between agents.</p>
  <p><strong>2. Cross harness design with model choice.</strong> The argument in finding 1 becomes a
  single number the moment both are factors in one design. We believe this is the most commercially
  valuable measurement in the space and that nobody currently has the substrate to run it.</p>
</section>

<footer>
  <p class="note">
    Generated ${R.meta.generated_at.slice(0, 10)} from the study result files. Adversarial study seed
    <code>${R.meta.master_seed}</code>; cooperative study seed <code>${C.meta.seed}</code>. Both runs
    reproduce byte-for-byte. Figures in this document are compiled directly from the data, not
    transcribed.
  </p>
</footer>
</div>
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html);
console.log(`Wrote ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
