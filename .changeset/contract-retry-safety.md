---
"@connectum/interceptors": minor
---

Add `idempotentOnly` to the retry interceptor and the default stack's `retry` options.
When enabled, only methods marked `IDEMPOTENT` or `NO_SIDE_EFFECTS` are eligible for another attempt.
Connect-ES 2.4 can report a lost response as `Unavailable` after a write succeeds.
Enable the guard on each retrying client or server before upgrading. The default is `false` for compatibility.
