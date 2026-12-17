---
"@connectum/auth": minor
"@connectum/events": minor
---

`@connectum/auth/proto` gains `explainMethodAuth(method)`: alongside the resolved authorization it reports, per field (`public`, `internal`, `requires`, `policy`), whether the value comes from the method's own option, from the service default, or from neither because no level declares it. `resolveMethodAuth` returns the resolved part of the same computation, so a description built on the new function cannot disagree with what the interceptor enforces.

`@connectum/events` gains `explainTopicName(method)`: the resolved topic of an event handler and whether the event option or the input message name supplied it. `resolveTopicName` returns the topic of the same computation.
