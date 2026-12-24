# GSM round 2 follow-up — 24 December 2026

The restricted registration page validates the invitation code first and displays
the approved names and division. The existing claim RPC still checks the names,
verified contact account, code, club, expiry, token use and duplicate membership.
The lookup returns only public pairing information after verified sign-in plus a valid
unused token. It never consumes the token.

Men's round 2 fixtures were released on 24 December (planning visibility),
rather than 25 December. The playing round continues to start 25 December and
end 31 January 2027. The existing playing-window checks use the later of the
fixture availability and actual season start. Ladies' round 2 was unchanged.
Do not send a ready notification before fixture availability; check the release
date separately from the competitive start date when preparing a future custom round.

Production checks: all 88 associated roster entries could read their own active
round and fixtures under authenticated role; all three approved codes resolved;
a synthetic account successfully claimed a reserved pairing and a subsequent
lookup was refused, all within a rolled-back transaction. Wrong-club and invalid
codes were refused. No real player claims were consumed by the tests.
