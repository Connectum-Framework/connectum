---
"@connectum/core": patch
---

fix(core): `CallOptions.timeoutMs` above 2147483647 is refused with `Code.InvalidArgument`, as 0, a negative number and `NaN` already were. 2147483647 ms is the longest delay a Node.js timer holds, and connect-es 2.3.2 ignores a deadline above it, so such a call would have run without any timeout.

Changed results, as before -> now:

- `ctx.call`, `ctx.stream` and `createCatalogClient().call` / `.stream` with `timeoutMs` of 2147483648 or more, before: accepted. `ctx.call` cut it to the inbound deadline; `createCatalogClient` passed it to the transport, where connect-es 2.3.2 drops a deadline above the limit. Now: `InvalidArgument: CallOptions.timeoutMs must be a finite number of milliseconds greater than 0 and at most 2147483647 (the longest Node.js timer delay)`, and the callee does not run.
- 2147483647 and every smaller positive value are accepted as before.

**BREAKING** only for code that passed a `timeoutMs` above 2147483647. Pass a value up to 2147483647, or omit the option to inherit the inbound deadline.
