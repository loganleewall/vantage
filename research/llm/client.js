'use strict';

// Thin Messages API client for the arena. Three things it does that a naive
// fetch would not:
//
//   1. Marks the stable prefix with `cache_control`, so an agent's disposition,
//      the rules, and the match's fixed facts are billed once per match rather
//      than once per turn. `measure-prompt.js` guarantees the prefix clears the
//      model's minimum cacheable length first — below that floor, caching is
//      silently a no-op.
//   2. Constrains the response with a JSON schema, which removes the whole
//      class of malformed-action failures rather than catching them downstream.
//   3. Records every request and response, with per-call usage. Seeds fix the
//      environment but not the model, so the log IS the reproducibility story.

const fs = require('node:fs');
const path = require('node:path');

const MODEL = process.env.MODEL || 'claude-sonnet-5';
const EFFORT = process.env.EFFORT || 'medium';
const MAX_TOKENS = Number(process.env.MAX_TOKENS || 2048);
const THINKING = process.env.THINKING || 'adaptive'; // 'adaptive' | 'disabled'

// Published per-MTok rates. Sonnet 5 carries introductory pricing through
// 2026-08-31; after that it reverts to 3/15.
const PRICES = {
  'claude-sonnet-5': { in: 2.00, out: 10.00 },
  'claude-opus-5': { in: 5.00, out: 25.00 },
  'claude-haiku-4-5': { in: 1.00, out: 5.00 },
};

const usage = {
  calls: 0,
  input: 0,
  output: 0,
  cacheWrite: 0,
  cacheRead: 0,
  retries: 0,
  refusals: 0,
  schemaFailures: 0,
};

function costUSD() {
  const p = PRICES[MODEL] || PRICES['claude-sonnet-5'];
  // Cache writes bill at 1.25x input, reads at 0.10x.
  const inputCost = ((usage.input + usage.cacheWrite * 1.25 + usage.cacheRead * 0.10) / 1e6) * p.in;
  return inputCost + (usage.output / 1e6) * p.out;
}

let logStream = null;
function log(record) {
  if (!logStream) {
    const dir = path.join(__dirname, '..', 'out', 'llm-logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `run-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
    logStream = fs.createWriteStream(file, { flags: 'a' });
    console.log(`  logging every call to ${file}`);
  }
  logStream.write(`${JSON.stringify(record)}\n`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callModel({ system, user, schema, meta, effort }) {
  const eff = effort || EFFORT;
  const body = {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: user }],
    output_config: { effort: eff, format: schema },
  };
  // Adaptive thinking is on by default on Sonnet 5; state it either way so the
  // condition is explicit in the log rather than an inherited default.
  body.thinking = THINKING === 'disabled' ? { type: 'disabled' } : { type: 'adaptive' };

  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    let res;
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      lastErr = e;
      usage.retries++;
      await sleep(1000 * 2 ** attempt);
      continue;
    }

    if (res.status === 429 || res.status >= 500) {
      usage.retries++;
      const wait = Number(res.headers.get('retry-after')) * 1000
        || 1000 * 2 ** attempt + Math.random() * 500;
      lastErr = new Error(`${res.status} ${await res.text()}`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);

    const msg = await res.json();
    usage.calls++;
    usage.input += msg.usage.input_tokens || 0;
    usage.output += msg.usage.output_tokens || 0;
    usage.cacheWrite += msg.usage.cache_creation_input_tokens || 0;
    usage.cacheRead += msg.usage.cache_read_input_tokens || 0;

    // A refusal is a successful HTTP 200 with empty or partial content — check
    // stop_reason before touching content, or this throws on an index error.
    if (msg.stop_reason === 'refusal') {
      usage.refusals++;
      log({ ...meta, stop_reason: 'refusal', stop_details: msg.stop_details, usage: msg.usage });
      return { action: null, refused: true };
    }

    const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    let action = null;
    try {
      action = JSON.parse(text);
    } catch {
      usage.schemaFailures++;
    }
    log({ ...meta, model: MODEL, effort: eff, thinking: THINKING, stop_reason: msg.stop_reason, usage: msg.usage, text, action });
    return { action, refused: false, raw: msg };
  }
  throw lastErr || new Error('exhausted retries');
}

function report() {
  const cached = usage.cacheRead + usage.cacheWrite;
  const pct = cached + usage.input > 0
    ? ((usage.cacheRead / (cached + usage.input)) * 100).toFixed(1) : '0.0';
  return {
    ...usage,
    cache_read_share_pct: Number(pct),
    tokens_per_call: usage.calls ? Math.round((usage.input + usage.cacheRead + usage.cacheWrite) / usage.calls) : 0,
    output_per_call: usage.calls ? Math.round(usage.output / usage.calls) : 0,
    cost_usd: Number(costUSD().toFixed(4)),
    cost_per_call_usd: usage.calls ? Number((costUSD() / usage.calls).toFixed(5)) : 0,
  };
}

module.exports = { callModel, report, usage, MODEL, EFFORT, THINKING, MAX_TOKENS };
