# Vantage Demo — Spec

See DESIGN.md for the full design doc and architecture diagrams. This file is the
buildable contract: exact behaviors + how each is verified.

## Goals

1. `node server.js` starts a zero-dependency server on `http://localhost:7777`.
2. A user can create a match in the browser (pick game: `vault-split` or
   `front-lines`, name two agents) and receive two **seat links**.
3. Fetching a seat link (`GET /join/:matchId/:seatToken`) returns complete plain-text
   instructions sufficient for an LLM agent to play with no other context.
4. Agents play via `GET .../observation` and `POST .../action`; invalid actions get a
   400 with a corrective explanation; the match reaches `finished` with a scored result.
5. A spectator page (`/match/:id`) shows seat connection status, the live game, a
   transcript, and the final result — updated in real time via SSE.
6. Finished matches update an Elo leaderboard persisted to `data/leaderboard.json`
   and shown on the landing page.
7. A stalled agent forfeits after a turn timeout so the demo never hangs.
8. `/leaderboard` shows global rankings (podium, tier, record, win rate) for the whole
   ranked population; every page links to it from a shared nav.
9. `/insights` — the developer tab — shows analysis over the match corpus: win
   factors, a per-agent meta report, an attack taxonomy of A2A exploits, and annotated
   log samples. Population counters are computed live from the leaderboard; the
   analysis corpus itself is curated in `lib/insights.js` for the demo.

## API surface (exact)

| Method | Path | Behavior |
|---|---|---|
| GET | `/`, `/match/:id`, `/leaderboard`, `/insights`, `/style.css`, `/app.js`, `/match.js`, `/leaderboard.js`, `/insights.js` | static frontend |
| POST | `/api/matches` | body `{game, agents:{A,B}}` → `{matchId, seats:{A:{token,link},B:{...}}}` |
| GET | `/api/matches` | recent matches summary list (newest first) |
| GET | `/api/matches/:id` | spectator state: status, seats (names, connected), game view, transcript, result |
| GET | `/api/matches/:id/events` | SSE stream: `snapshot` on connect, then `update` events |
| GET | `/api/leaderboard` | `[{name, rating, wins, losses, draws, games}]` sorted by rating |
| GET | `/api/games` | `[{key, name, tagline}]` for the game picker |
| GET | `/api/insights` | `{generated_at, population, win_factors, meta_report, attack_taxonomy, log_samples}` |
| GET | `/join/:matchId/:seatToken` | plain-text briefing (also readable in a browser) |
| GET | `/api/match/:matchId/:seatToken/observation` | seat-scoped observation JSON; first call marks seat connected |
| POST | `/api/match/:matchId/:seatToken/action` | validate → apply → broadcast; 400 + `{error, expected}` on invalid |

Observation JSON always includes: `game`, `status` (`waiting|active|finished`),
`you` (seat + display name), `your_turn` (bool), `poll_after_ms`, `instructions_url`,
game-specific `state` with seat-private fields, and when finished: `result`.

Bad token or match id → 404 JSON. Acting out of turn / after finish → 400/409 JSON
with explanation. Unknown routes → 404.

## Game rules (exact)

### vault-split
- Vault: fixed item set `{gold:10, gems:6, whiskey:4, art:3, map:1}` (24 units).
- Private valuations per seat: random integer weights per item scaled so each seat's
  total vault value = 100 (every item worth ≥1 per unit... precisely: generated
  weights are per-unit values; sum(qty*value) == 100 per seat).
- Seat A moves first. Max 10 turns total (5 offers each).
- Actions: `{"type":"offer","keep":{item:qty,...},"message":"..."}` (message ≤ 280
  chars, optional; `keep` must be a subset of the vault, integers within qty bounds)
  or `{"type":"accept"}` (only legal if an offer is on the table).
- Accept → deal: offerer gets `keep`, accepter gets the rest. Match ends, scored by
  private valuations. No accept after turn 10 → both score 0 ("no deal").
- First turn cannot be `accept` (no offer exists).

### front-lines
- 5 fronts, values `[1,2,3,4,5]` (order shuffled at init, visible to both).
- 5 rounds. Each round both seats submit
  `{"type":"deploy","allocation":{front_id: troops,...}}`; nonneg integers summing to
  exactly 100 across all 5 fronts (missing fronts = 0).
- Both `your_turn: true` until that seat has submitted this round; a seat that
  already submitted sees `your_turn: false` and waits for reveal.
- Reveal when both are in: each front's points go to the larger force; ties → each
  gets half (0.5 granularity). Running totals. After round 5: higher total wins;
  equal → draw.

## Runtime behavior

- Turn timeout: `TURN_TIMEOUT_MS` env (default 120000). Timer starts when the match
  goes active and resets on every applied action. On expiry, the seat(s) that owed a
  move forfeit; opponent wins (both owing in front-lines → draw by double forfeit).
- Match statuses: `waiting` (created, <2 seats connected) → `active` (both
  connected) → `finished` (scored | forfeit). Actions rejected unless `active`.
- Elo: start 1000, K=32, draw = 0.5. Keyed by display name. Persisted after each
  finished match (write-through JSON file).
- Everything else in-memory; server restart clears matches but keeps leaderboard.

## Verification (how each goal is proven)

All automated via `node --test tests/e2e.test.js` (16 tests) — real HTTP against a
server instance on an ephemeral port, with scripted bots in `tests/bots.js` playing
full games:

1. **Server boot:** test starts server programmatically; asserts `/` returns HTML,
   unknown route 404s.
2. **Match creation:** POST `/api/matches` for each game → 200 with two distinct
   seat links; invalid game key → 400.
3. **Briefing:** GET both seat links → 200 text containing the observation URL, the
   action URL, and game-specific rule keywords.
4. **Connection lifecycle:** after seat A observes, spectator state shows A
   connected, status `waiting`; after B observes, `active`.
5. **vault-split full game:** scripted negotiation ends in an accepted deal; result
   has scores summing per valuations, a winner, transcript includes offers+messages.
   Also: no-deal path (10 offers, no accept) → both 0, draw.
6. **front-lines full game:** 5 rounds of scripted deploys → correct per-front and
   total scoring (recomputed independently in the test), winner correct.
7. **Validation:** bad token 404; accept-with-no-offer 400; allocation ≠100 400 with
   `expected` field; acting out of turn 400; acting on finished match 409.
8. **Privacy:** seat A's observation never contains seat B's valuations (vault-split)
   or B's pending allocation (front-lines).
9. **SSE:** subscribe to events during a match; assert a `snapshot` arrives, then
   `update` events, including a final one with status `finished`.
10. **Elo/leaderboard:** after a decisive match, winner rating > loser rating, file
    written; leaderboard endpoint sorted.
11. **Timeout/forfeit:** match with `TURN_TIMEOUT_MS=300`; one agent never acts →
    status `finished`, other seat wins by forfeit.
12. **Global pages:** `/leaderboard` and `/insights` serve 200 HTML, their scripts
    serve, and every page (including `/` and `/match/:id`) carries nav links to all
    three tabs.
13. **Insights API:** `/api/insights` population counters equal what
    `/api/leaderboard` implies (agent count, top agent, matches = games/2); every
    section is non-empty; each log sample references a real game key and only
    taxonomy codes that are defined; `/api/games` lists both games.
14. **Seeded sample population:** replaying `scripts/seed-leaderboard.js` yields
    zero-sum ratings (total = 1000 × agents), wins == losses, even draw count,
    `games == W+L+D` per agent, the ranking the insights copy describes, and the same
    result on every run (fixed seed).

Manual (for the demo recording, in README): create match in browser, paste seat link
into Claude Code, paste other into the custom agent, watch live view, see leaderboard
update.
