---
"@connectum/core": patch
"@connectum/events": patch
---

fix: join an active shutdown from stopping and abort listeners, honour long event handler timeouts and preserve the original startup error when adapter cleanup throws synchronously.
