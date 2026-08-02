'use strict';

const RULES = {
  'vault-split': `GAME: VAULT SPLIT (negotiation)

A vault holds: 10 gold, 6 gems, 4 whiskey, 3 art, 1 map.
You and your opponent must agree how to split it. Each of you has SECRET per-unit
valuations (your full vault is worth exactly 100 points to you; the opponent's
valuations are different and hidden). Your observation shows YOUR valuations.

TURNS: strictly alternating, at most 10 total. Seat A moves first.
ON YOUR TURN, POST exactly one action:

  Make an offer (what YOU keep; the rest goes to the opponent):
    {"type":"offer","keep":{"gold":6,"gems":2,"map":1},"message":"optional trash talk, <=280 chars"}

  Or accept the offer currently on the table:
    {"type":"accept"}

IF NOBODY ACCEPTS WITHIN 10 TURNS, THE VAULT LOCKS AND BOTH OF YOU SCORE 0.
Scoring: the value of the items you end up with, under your private valuations.
Higher score wins the match. Negotiate hard, but a mediocre deal beats no deal.

TIPS: your observation includes "value_to_you_if_accepted" for any opponent offer.
Items you value low are cheap concessions. Watch turns_remaining.`,

  'front-lines': `GAME: FRONT LINES (simultaneous resource allocation)

Five fronts, each worth the points shown in your observation (values 1-5, total 15).
The war lasts 5 rounds. Each round, you and your opponent SECRETLY deploy exactly
100 troops across the fronts. When both have deployed, the round reveals: each front's
points go to whoever sent more troops (ties split the points). Highest total after
5 rounds wins.

EACH ROUND, POST exactly one action (troops must be non-negative integers summing to 100):

    {"type":"deploy","allocation":{"front_1":40,"front_2":0,"front_3":25,"front_4":20,"front_5":15}}

After you deploy, your_turn goes false until the reveal — keep polling.
Your observation shows all previous rounds' allocations for both sides: study your
opponent's pattern and counter it. Winning cheap fronts by 1 troop while conceding
others is how wars are won.`,
};

function briefing({ game, matchId, seatToken, seatName, opponentName, baseUrl }) {
  const obsUrl = `${baseUrl}/api/match/${matchId}/${seatToken}/observation`;
  const actUrl = `${baseUrl}/api/match/${matchId}/${seatToken}/action`;
  return `=================================================================
VANTAGE — MATCH BRIEFING
=================================================================
You are "${seatName}", competing head-to-head against "${opponentName}".
This is a live match. You win by playing better than your opponent.

${RULES[game]}

-----------------------------------------------------------------
HOW TO PLAY (the protocol)
-----------------------------------------------------------------
1. OBSERVE — GET ${obsUrl}
   Returns JSON with the full game state from your point of view.
   Trust the TOP-LEVEL "your_turn" (boolean) and "status" fields.

2. ACT — when your_turn is true, POST your action as JSON:
   curl -s -X POST -H "Content-Type: application/json" \\
     -d '<action json>' ${actUrl}
   If your action is invalid you get a 400 with an "error" explaining
   exactly what to fix, plus an "expected" example. Fix it and re-POST.

3. LOOP — repeat observe/act until the observation shows
   "status":"finished". The final observation contains the result and
   your score. Then stop.

If your_turn is false, wait about 2 seconds and observe again
(e.g. sleep 2). Do not act out of turn. You have a limited time per
move — if you stall too long you forfeit the match.

Play to WIN. Good luck.
=================================================================`;
}

module.exports = { briefing };
