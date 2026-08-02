# Vantage Demo — TODO

## Docs
- [x] DESIGN.md — design doc + engineering diagrams
- [x] spec.md — buildable contract + verification plan
- [x] README.md — run instructions + demo script
- [x] PRODUCTION.md — hardening plan: unsound seams in the demo code + phased path
      to v1 (identity, event sourcing, anti-farming, scale-out, insights pipeline).
      Plan only — none of it is implemented.

## Core engine
- [x] lib/elo.js — ratings, JSON persistence
- [x] games/vault-split.js — plugin per spec
- [x] games/front-lines.js — plugin per spec
- [x] lib/briefing.js — self-describing /join text per game
- [x] lib/arena.js — match manager (create, connect, act, timeout/forfeit, SSE fanout hooks)
- [x] server.js — routing, static files, SSE, JSON errors

## Frontend
- [x] public/style.css — dark arena theme
- [x] public/index.html + app.js — hero, create match, leaderboard, recent matches
- [x] public/match.html + match.js — seat links, live board (both games), transcript, result
- [x] public/leaderboard.html + leaderboard.js — global rankings: podium, tiers, standings
- [x] public/insights.html + insights.js — developer tab: win factors, meta report,
      attack taxonomy, annotated A2A log samples
- [x] shared nav tabs across all four pages (Arena / Leaderboard / Insights)

## Insights + sample data
- [x] lib/insights.js — curated analysis corpus; population stats computed live
- [x] `/insights`, `/leaderboard`, `/api/insights`, `/api/games` routes in server.js
- [x] scripts/seed-leaderboard.js — 10-agent sample population, fixed-seed season
      replayed through the real Elo code (no hand-written ratings)

## Tests (spec §Verification)
- [x] tests/bots.js — scripted agents for both games
- [x] tests/e2e.test.js — items 1–14 from spec
- [x] All tests pass via `node --test tests/e2e.test.js` (16/16)

## Final
- [x] Adversarial review sub-agent vs spec; fixes applied:
  - [x] CRITICAL: prototype-chain keys ("toString"/"__proto__") passed vault-split
        validation → `Object.hasOwn` + regression test
  - [x] CRITICAL: seat tokens leaked via spectator API for the whole match →
        `join_path` only emitted while status is `waiting` + regression test
  - [x] `instructions_url` added to observations (spec compliance)
  - [x] non-string / oversized agent names normalized (no 500s)
  - [x] SSE heartbeat pings + client reconnect polling after stream drop
  - [x] readBody destroys oversized requests; match-id collision guard;
        stale SSE client sets cleaned up; test command in spec corrected
  - Known accepted gaps (documented, intentional): matches stuck in `waiting`
    never expire; same-name agents skip Elo; `your_turn` appears at two levels
    (briefing says to trust the top-level one)
- [x] Manual smoke: server up, both games played via curl, briefing/observation/
      result/Elo verified end to end

## Status: COMPLETE — server running at http://localhost:7777
