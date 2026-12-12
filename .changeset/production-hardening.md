---
"@connectum/auth": minor
"@connectum/events": minor
"@connectum/interceptors": minor
---

feat: isolate circuit breakers by service or method, report completed event bus shutdowns and tighten authentication configuration.

The internal auth interceptor now removes declared trust headers from public and JWT-protected routes too. Move any unrelated data off these header names. Built-in sources declare their own credentials. For custom sources or wrappers, list dedicated names in `trustHeaders`. Keep ingress filtering in place. Set `requireIssuerAndAudience: true` to reject missing or empty JWT expectations at startup.

Use `keyBy: "service"` or `keyBy: "method"` for independent recovery probes. Without this option the breaker remains shared. Separate endpoints of the same service still need separate instances.

Pass `onStopped` to a bus or broadcast subscribers for elapsed time and abandoned work counts after successful disconnect. The existing observer union and shutdown timeouts are unchanged.
