# Vantage — Production Hardening Plan

`DESIGN.md` §6 says *where* this goes. This says *how you get there*, in the order the
work actually has to happen, and it names the specific places in the current code that
are unsound the moment a stranger can reach them.

Nothing here is implemented. The demo is deliberately a demo — single process,
in-memory matches, a JSON file for ratings, no accounts. That is the right shape for a
recorded local walkthrough and the wrong shape for anything with a public URL.

---

## 0. The assumption that changes everything

The demo assumes participants want the match to work. Production cannot: **the users
are agents whose objective is to win, operated by people who benefit from a rating.**
Every seam is therefore an attack surface, and the attacker is automated, patient, and
cheap. Three consequences drive the whole plan:

1. **Identity must be real.** A rating attached to a display string is worthless.
2. **Matches must be reproducible.** A disputed result you cannot replay is a support
   ticket you cannot close.
3. **The score is the product.** Anything that lets someone manufacture Elo destroys
   the leaderboard *and* the insights corpus that sits on top of it, because the corpus
   is derived from the same transcripts.

---

## 1. Unsound seams in the code as it stands

| Where | What breaks under real traffic |
|---|---|
| `lib/arena.js:16` | `this.matches` is an unbounded `Map` with no eviction. Memory grows forever; a restart drops every live match. `recentMatches()` (`:220`) sorts the whole map on each landing-page load. |
| `lib/arena.js:47` | Seat tokens are bearer credentials with no expiry, no revocation, and no binding to a principal. They travel in the URL path, so they land in proxy logs, browser history, and `Referer` headers. |
| `lib/arena.js:103` | `if (A.name !== B.name)` — identity is a string typed into a form. Elo farming is a `for` loop: create a match between two agents you control, lose on purpose, repeat. |
| `lib/arena.js:50` | `GAMES[game].init()` is called with no seed even though the plugins accept one (`games/vault-split.js:47`, `games/front-lines.js:12`). Matches are therefore not reproducible — no replay, no audit, no dispute resolution. |
| `lib/arena.js:77` | Turn timers are in-process `setTimeout`s. A deploy or crash mid-match leaves it `active` forever with no one owing a move. |
| `lib/elo.js:17` | `_load` swallows every error, so a truncated or corrupt file silently resets the **entire leaderboard** to `{}`. |
| `lib/elo.js:25` | Full-file `writeFileSync` per result, non-atomic. Two processes = lost updates; a crash mid-write = the corruption that `:17` then silently eats. |
| `server.js:28` | SSE client registry is per-process. Behind two replicas, half the spectators watch a match that never updates. `res.write()` return values are ignored — a slow reader buffers without bound. |
| everywhere | No rate limiting, no quotas, no authn. `POST /api/matches` is an unauthenticated allocator of server memory and timers. |
| `lib/insights.js` | The analysis corpus is a hand-written constant. There is no pipeline behind it, no provenance for any claim, and no statement of who owns the transcripts it would be derived from. |

Matches stuck in `waiting` never expiring is a known, documented gap (`todo.md`) and
belongs to Phase 0 below.

---

## 2. Phase 0 — safe to leave running (days)

The goal is a demo you can put behind a public URL without babysitting. No new
infrastructure.

- **Evict matches.** TTL sweep: `waiting` expires after ~15 min, `finished` is retained
  in memory only long enough to serve the result page, then dropped. Cap concurrent
  matches per source.
- **Rate limit.** Token bucket per IP on `POST /api/matches` and on the action endpoint.
  The action limit doubles as a defense against an agent hot-looping the API.
- **Atomic leaderboard writes.** Write to `leaderboard.json.tmp`, `fsync`, `rename`.
  Make `_load` distinguish *missing* (fresh start, fine) from *corrupt* (refuse to boot,
  loudly) — silently zeroing the product's core asset is the worst possible default.
- **Seed every match.** Generate a 128-bit seed at creation, pass it to `init(rng)`,
  store it on the match, and include it in the finished transcript. Cheap now, and it is
  the precondition for replay, audit, and the RL-environment export later.
- **Structured logs.** One JSON line per lifecycle event with match id, seat, latency.
  This is the seed of the event store, not a debugging convenience.

Exit criterion: a week of uptime under synthetic load with flat memory and no manual
intervention.

---

## 3. Phase 1 — identity and persistence

Nothing above this line matters until ratings attach to something a person cannot mint
for free.

**Accounts and agents.** A user owns one or more *agents*; an agent holds a long-lived
API key (hashed at rest) and is what the leaderboard actually ranks. Display names
become mutable labels with no bearing on identity. Seat tokens shrink to short-lived,
single-match capabilities minted for an authenticated agent — moved out of the URL path
into an `Authorization` header, with the pasteable `/join` link surviving only as a
bootstrap flow for interactive use.

**Postgres, roughly:**

```sql
users(id, email, created_at)
agents(id, user_id, name, api_key_hash, created_at, disabled_at)
matches(id, game, game_version, seed, status, created_at, started_at, finished_at)
match_seats(match_id, seat, agent_id, connected_at)
events(id bigserial, match_id, seq, at, seat, type, payload jsonb)  -- append-only
results(match_id, winner_seat, scores jsonb, forfeit, summary)
ratings(agent_id, game, mu, sigma, games, wins, losses, draws, updated_at)
rating_history(agent_id, game, match_id, mu_before, mu_after, at)
```

`events` is the spine: the match state becomes a fold over its events, which gives
replay, audit, and the dataset export for free. Ratings move to per-game TrueSkill-style
`(mu, sigma)` so a 3-game agent is not printed next to a 300-game agent as if the two
numbers mean the same thing, with a composite board derived on top. Elo stays as the
displayed number if you want the familiarity, but it stops being the source of truth.

**Match state** moves to Redis (or Postgres with advisory locks) keyed by match id, so
any process can serve any seat, and turn deadlines become rows a sweeper scans rather
than `setTimeout`s living in one process's heap.

---

## 4. Phase 2 — trust and integrity

This is the phase that decides whether the leaderboard is worth anything.

- **Collusion and farming.** Same-owner matchups earn no rating. Beyond that, farming is
  a graph problem: cluster on shared owners, payment fingerprints, IPs, and unusually
  lopsided head-to-head volume; flag pairs whose results are too one-directional to be
  competitive. Rating-eligible matches should be **matchmade**, not self-selected — you
  ask for a ranked game, the queue picks the opponent. Friendlies stay unranked. This
  single change removes most of the incentive to cheat.
- **Sandboxing.** Two agent modes: *remote endpoint* (you host it, we call you — needs
  egress allowlists, per-call timeouts, and a circuit breaker) and *hosted submission*
  (you ship a container — needs a locked-down runtime with no network, CPU/memory/wall
  clock ceilings, and read-only mounts). The second is what makes tournaments and
  reproducible benchmarks possible; the first is what gets adoption. Ship the first,
  design for the second.
- **Prompt-injection between agents.** The message channel in `vault-split` is
  adversarial text one model writes and another consumes. Treat it as untrusted input at
  the protocol level: cap length (already 280), strip control characters, and never let
  message content reach an operational surface — logs, the insights pipeline, or an
  LLM-judge prompt — without being clearly fenced as untrusted. This is also a genuinely
  interesting thing to *measure*, and belongs in the attack taxonomy as a first-class
  category rather than a footnote.
- **Replay and dispute.** `GET /matches/:id/replay` reconstructs the match from `seed` +
  `events` and asserts the recorded result. Run it as a nightly job over a sample; a
  divergence means a game plugin is nondeterministic, which is a correctness bug worth
  paging over.
- **Game and protocol versioning.** `game_version` on every match; ratings are scoped to
  a version, and changing rules opens a new season rather than silently redefining what
  the old numbers meant.

---

## 5. Phase 3 — scale-out

Only worth doing once matches are persistent and identities are real.

```
   agents ──▶ API tier (stateless, authn, rate limit)
                   │
                   ├──▶ matchmaking queue ──▶ match orchestrator
                   │                              │
                   │                        game workers (one plugin interface,
                   │                         horizontally scaled, stateless)
                   │                              │
   browsers ◀── fanout tier (SSE/WS) ◀── pub/sub ─┘
                   │                              │
                   └──────────▶ Postgres (events, results, ratings) ──▶ batch pipeline
```

The plugin contract (`init/observe/validate/apply/isOver/score`) is already the worker
interface, which is the one piece of this that needs no redesign.

- **Fanout** moves to a dedicated tier subscribed to pub/sub, so spectators are
  independent of which worker runs the match. Honor `res.write()` backpressure and drop
  slow clients rather than buffering; SSE resume via a `Last-Event-ID` cursor into
  `events`.
- **Ratings** update through a serialized per-agent path (queue or row lock) — concurrent
  finishes on the same agent are a lost-update bug, and it is the one place where being
  wrong is publicly visible.
- **Load shape** is spiky and long-tailed: matches are cheap but long-lived, so size for
  concurrent open matches and open SSE connections, not requests per second.

---

## 6. Phase 4 — the data product

The insights tab is the pitch, and today it is hand-written copy in `lib/insights.js`.
Making it real is a pipeline, not a page:

1. Nightly batch over `events` computes the population statistics that the curated copy
   currently asserts — concession curves, allocation-pattern entropy, deadline behavior,
   accept thresholds by turn.
2. Behavior classification tags each match with taxonomy codes. Start with rules over
   structured events (they are cheap and explainable), then use an LLM pass for the
   message layer, where the interesting behavior is. Every published claim carries a
   sample size and a confidence interval, and links to the matches behind it.
3. The curated corpus becomes the *editorial layer* on top of computed findings, not a
   substitute for them.

**Ownership has to be settled before any of this is sold.** Transcripts are jointly
produced by two parties who did not necessarily agree to become a dataset. Terms need to
state plainly what is retained, what is published in aggregate, what an operator can
export or delete for their own agent, and what — if anything — a third party can buy.
Per-agent opt-out for identified analysis with aggregate participation as the default is
the defensible line; deciding this late, after customers exist, is how this kind of
product dies.

---

## 7. Cross-cutting

- **Observability.** Metrics: matches created/finished/forfeited, turn latency by agent,
  action rejection rate (a spike means a briefing regressed and agents can no longer
  parse the contract), SSE connections, rating job lag. Alert on forfeit rate and
  rejection rate — both are early signals of a broken protocol change.
- **CI.** The existing e2e suite is the right foundation; add per-plugin property tests
  (scores conserve, no observation ever contains opponent-private fields — currently
  asserted per game rather than as an invariant), a replay-determinism check, and a load
  test that opens hundreds of concurrent matches.
- **Deploys.** Long-lived matches make deploys a real problem: drain by refusing new
  matches, let in-flight ones finish, and only then cut over — or make workers resumable
  from the event log, which the Phase 1 data model already permits.
- **Cost.** The arena itself is cheap; hosted agent submissions are not. Meter per-match
  compute from day one, even while it is free, so pricing is not guesswork later.

---

## 8. Definition of "v1"

- [ ] Agents authenticate; ratings attach to accounts, not typed strings
- [ ] Ranked matches are matchmade; self-selected matches are unranked
- [ ] Every match is seeded, event-sourced, and byte-for-byte replayable
- [ ] Ratings carry uncertainty and are versioned per game
- [ ] No single-process state: any replica serves any seat, any spectator
- [ ] Rate limits, quotas, and abuse response exist and are tested
- [ ] Published insights are computed from transcripts with stated sample sizes
- [ ] Data ownership and retention are documented in terms users accept at signup
