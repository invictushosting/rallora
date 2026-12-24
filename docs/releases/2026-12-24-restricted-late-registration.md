# Restricted late pairing registration

The invitation-only route is `/clubs/{club-slug}/late-registration`. It never opens ordinary league registration.

- A private, high-entropy single-use code maps to an already reserved team in one specific round and expires at the configured deadline. Store only SHA-256 hashes in the internal table; distribute each code privately to that pairing only.
- The first player on the approved pairing registers as captain using a verified Rallora account. The RPC validates both names, club, expiry, team state, distinct contact details, ratings and duplicate registrations, and locks the invitation to prevent simultaneous redemption. It attaches the captain and partner invitation to the reserved team; match IDs and opponents do not change.
- Unapproved public registrations remain subject to the existing date-window rules. The new RPC is authenticated only and the token table has no client grants.
- For bespoke round creation, create independent successor seasons, copy the approved carrying teams, registrations/rosters and rules, reserve new teams before generating round-robin fixtures, and verify old-season hashes. Store old and new season IDs and historical hashes in `rallora_private.custom_round_batches`. Keep club-specific personal information and raw codes out of the repository.
- If necessary, use `scripts/operations/rollback-custom-round.sql` with the recorded batch key. It aborts on subsequent player or match activity rather than destroying history. It cannot recall emails already delivered; contact affected players separately. Never run it after new-round results have been entered.
