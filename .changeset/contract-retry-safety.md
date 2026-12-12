---
"@connectum/interceptors": minor
---

**Breaking change:** enabled RPC retries now default to `idempotentOnly: true`.
Unmarked methods run once, even with `retry: true`. The default stack still leaves retry off.
Connect-ES 2.4 can report a lost response as `Unavailable` after a write succeeds.
Mark safe methods `IDEMPOTENT` or `NO_SIDE_EFFECTS` and regenerate descriptors before upgrading.
Only set `idempotentOnly: false` on chains where all calls are independently safe to replay.
See the [migration checklist](https://github.com/Connectum-Framework/connectum/blob/main/packages/interceptors/README.md#migrating-retries-to-140).
