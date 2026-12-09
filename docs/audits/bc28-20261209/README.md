# BC-28 — LIVE migration ledger, 2026-12-09

Evidence only; no migration replay or history repair is authorized by this report.

* Main compared: 837b420d94dbfce01c080e7f1dc1b00951253d1a; non-shallow history, 2810 reachable commits, 234 SQL blobs and 189 current migration SQL files.
* 397 LIVE entries classified, 45 version/content matches, 91 content aliases, 4 exact wrapped-source aliases; 12 same-version different content, 18 name-only, 227 unmapped. The last three categories are **not** certified SQL equivalences (257 entries).
* All 44 baseline exact matches independently reproduced. Of 107 repository version identifiers absent literally in LIVE, 87 have verified content matches and 20 do not.
* Report includes version, name, raw and LF/trim MD5, lengths, matched Git blob IDs and paths, and verified wrapper evidence. It contains no migration SQL or credentials.
* Isolated encrypted backup/restore evidence: GitHub run 48049735815, job 147420039157, verified schema, RLS, RPCs and data counts. It is not proof of replaying all historical Git migrations or restoring the historical ledger itself.

## Forward reconciliation rules

LIVE schema and applied ledger are the authoritative baseline for existing production. Never infer application from filename alone. Never replay, delete, rename or repair a legacy version just to make identifiers match. An unmatched entry is historical provenance still unresolved, not proof that its effect is missing.

For every future migration: record exact source commit/blob, normalized SQL checksum, expected preflight and postflight, actual LIVE version and raw checksum; compare canonical source to actual applied statements including any wrapper. Preserve existing grants/guards; use a reviewed migration and isolated tests before LIVE. Take verified recovery backups. If an old migration effect is missing, create a fresh narrowly scoped forward migration with a test, rather than replaying the old SQL.

The manifest records the complete classification as of the indicated snapshot. BC-28 must not claim complete historical reproducibility or close the unresolved provenance exception without owner acceptance or additional evidence.
