# @connectum/interceptors

## 1.4.0

### Minor Changes

- [#730](https://github.com/Connectum-Framework/connectum/pull/730) [`1c5afec`](https://github.com/Connectum-Framework/connectum/commit/1c5afecb170840a74f555d3f8ff931708b21ccc2) Thanks [@intech](https://github.com/intech)! - feat: isolate circuit breakers by service or method, report completed event bus shutdowns and tighten authentication configuration.
  
  The internal auth interceptor now removes declared trust headers from public and JWT-protected routes too. Move any unrelated data off these header names. Built-in sources declare their own credentials. For custom sources or wrappers, list dedicated names in `trustHeaders`. Keep ingress filtering in place. Set `requireIssuerAndAudience: true` to reject missing or empty JWT expectations at startup.
  
  Use `keyBy: "service"` or `keyBy: "method"` for independent recovery probes. Without this option the breaker remains shared. Separate endpoints of the same service still need separate instances.
  
  Pass `onStopped` to a bus or broadcast subscribers for elapsed time and abandoned work counts after successful disconnect. The existing observer union and shutdown timeouts are unchanged.

### Patch Changes

- [#723](https://github.com/Connectum-Framework/connectum/pull/723) [`fa0d9cb`](https://github.com/Connectum-Framework/connectum/commit/fa0d9cb60d506ed3ea04e97cd90093bb8aa87d7a) Thanks [@intech](https://github.com/intech)! - chore(deps): raise the ranges of the connect-es and protobuf-es libraries these packages depend on, and keep `@connectum/interceptors` off `@bufbuild/protovalidate` 1.3.0. Only `dependencies` ranges change; the `peerDependencies` floors of every package stay as they are.
  
  - `@connectum/cli`: `@bufbuild/protobuf` `^2.16.0` -> `^2.17.0`, `@connectrpc/connect` and `@connectrpc/connect-node` `^2.3.0` -> `^2.3.2`.
  - `@connectum/protoc-gen-catalog`: `@bufbuild/protobuf` and `@bufbuild/protoplugin` `^2.16.0` -> `^2.17.0`.
  - `@connectum/interceptors`: `@bufbuild/protovalidate` `^1.2.0` -> `~1.2.0`. With `^1.2.0` a fresh install resolves 1.3.0. In 1.3.0, validation of mutually recursive messages stops at the outer level, so a request whose nested message breaks a rule reached the handler instead of failing with `InvalidArgument`. A regression test pins the expected rejection. Before -> now: a fresh install of `@connectum/interceptors` 1.3.0 could resolve protovalidate 1.3.0. Now it resolves 1.2.x. If your lockfile already has protovalidate 1.3.0, add an override to 1.2.0 until a fixed release is out.

## 1.3.0

### Minor Changes

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: `createDefaultInterceptors` now throws a `TypeError` for an option key it does not know, naming the key and listing the known ones (`errorHandler`, `timeout`, `bulkhead`, `circuitBreaker`, `retry`, `fallback`, `validation`, `serializer`). Before, a mistyped key such as `timout` or `circuitbreaker` was ignored, so the protection the caller asked for was silently off. Keys such as `logger` and `methodFilter`, which are not part of the default chain, are refused the same way: create those interceptors with their own factories. A `null` or otherwise non-object argument is refused too, with an error that names the function instead of a raw `Cannot read properties of null`. Calls that pass only known keys behave as before.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: the value a `fallback` handler returns must now be the response message of the called method. A plain object with that message's fields (the form the documentation shows) is turned into the message, so `handler: () => ({ items: [] })` works; a message made with `create(OutputSchema, ...)` is used as it is. A plain object is checked field by field before the message is built, because `create()` alone drops unknown keys and coerces wrong values (a number in a string field becomes `"5"`). `undefined`, `null`, a string, a key that is not a field, a value of another kind than its field takes (a number in a string field, a non-boolean in a bool field, a non-array in a repeated field, an enum name for an enum) and a number the encoder cannot write (a fraction in an int32, `NaN`) fail the call with a `TypeError` that names `createFallbackInterceptor`, the expected type and the path of the problem, instead of a `serialize binary: ...` text from the protocol layer. A field of a oneof is set as `{ case, value }` under the name of the oneof; the bare member name is refused. Map keys must be the canonical form the encoder writes back unchanged (`"01"` or `""` for an int32, `"yes"` for a bool are refused), and so must a 64-bit integer given as a string; a string with a lone surrogate, bytes given as an `ArrayBuffer` or as an array with holes or values outside 0 to 255, and a oneof object with keys other than `case` and `value` are refused too. The forms are those of protobuf-es: a wrapper such as `StringValue` in a singular field outside a oneof is its bare value and a `Struct` is a plain JSON object. Behind the error handler the client receives `Internal: internal error` and `onError` sees the full text. On a client transport the handler's value used to be passed on without a check; a plain object with fields the response type lacks is now refused.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: with `fallback` enabled in `createDefaultInterceptors`, a request that fails validation is no longer answered with the fallback value as a successful response. The chain order is now `errorHandler, timeout, bulkhead, circuitBreaker, retry, validation, fallback, serializer`: validation stands outside the fallback, so the caller receives `INVALID_ARGUMENT` and neither the handler nor the fallback handler runs. The fallback still answers failures of the handler, timeouts and bugs. The array differs from before only when `fallback` is enabled; if you compose the chain yourself, put the validation interceptor before the fallback interceptor.

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: the interceptor factories now check the options that are not numbers when they are called, and throw an error that names the factory and the option. Before, a wrong value was accepted and showed up later as an `Internal` error on the first failing call, a missing log line, a flag read as true because it was a non-empty string, or a raw `Cannot read properties of null`. Now refused: an options argument that is not an object (`createTimeoutInterceptor(null)` and the same for the bulkhead, circuit breaker, retry, logger, serializer and fallback factories); `skipStreaming`, `skipHealthCheck`, `includeTransport`, `includeBodies`, `skipGrpcServices`, `alwaysEmitImplicit` and `ignoreUnknownFields` that are not booleans (`TypeError`); a `logger` sink or `failurePredicate` that is not a function (`TypeError`); a `level` that is not `debug`, `info`, `warn` or `error` (`TypeError` for a non-string, `RangeError` for any other string); `retryableCodes` that is not an array of Connect codes (`TypeError`, or `RangeError` for a number that is not a code). Valid options behave as before.

- [#378](https://github.com/Connectum-Framework/connectum/pull/378) [`9b29b71`](https://github.com/Connectum-Framework/connectum/commit/9b29b7134ea499ccd420c2b19d3f7ad4cc958d6c) Thanks [@intech](https://github.com/intech)! - fix: `createErrorHandlerInterceptor` (the first interceptor of `createDefaultInterceptors()`) no longer sends the text of a failure that is not a `ConnectError` or a `SanitizableError` to the client over gRPC, Connect and `server.localClient()`. Such text often carries a connection string, a query or a request value (CWE-209). A thrown `Error` or string now reaches the client as code `Internal` with the text `internal error`; an error with a numeric `code` keeps that code and reaches the client with an empty text. The original failure stays on the server: as `cause` of the thrown `ConnectError` (it is never serialized), as `info.error` of `onError` with its original text, and in the console log.
  
  **BREAKING** behaviour correction for clients that read the text of such an error. Shipped as minor on purpose: the `@connectum/*` packages are one fixed version group, so a major here would release every package as 2.0.0. A `ConnectError` (text, details, metadata) and a `SanitizableError` (`clientMessage`) are unchanged. To send the original text again, set the new `exposeErrorMessages: true` on the error handler (`createDefaultInterceptors({ errorHandler: { exposeErrorMessages: true } })` or `createErrorHandlerInterceptor({ exposeErrorMessages: true })`); use it only for trusted internal callers or while debugging. The option is server-side, defaults to `false` and does not depend on `NODE_ENV`. To send a message deliberately, throw a `ConnectError` or a `SanitizableError`.

- [#671](https://github.com/Connectum-Framework/connectum/pull/671) [`4532675`](https://github.com/Connectum-Framework/connectum/commit/45326754e91274e525b568eac7c9de1b1b253989) Thanks [@intech](https://github.com/intech)! - fix: in `createDefaultInterceptors`, the `fallback` interceptor now stands outside `circuitBreaker` and `retry`, so enabling it no longer disables them. Before, the fallback sat inside both and turned the first failure of the handler into a success: the handler ran once with `retry: { maxRetries: 3 }` (not four times), and the breaker never saw a failure, so it never opened. Now the handler is retried first, the fallback value is served after the retries are exhausted, and the breaker opens at its threshold; while it is open, the fallback value answers the refused calls without calling the handler. The fallback handler receives the error that ended the call (the last failure after the retries, or for an open breaker the `Unavailable` "Circuit breaker is open" error). It is now also called with the `Canceled` or `DeadlineExceeded` error that retry raises after the caller cancelled or the deadline passed (the client still gets that cancellation), an error thrown by the handler itself is no longer retried or counted by the breaker, and with the breaker open an invalid request gets `InvalidArgument` instead of `Unavailable`. A call that succeeds on a retry is served as it is and the fallback is not asked.
  
  When a fallback is enabled, validation moves out with it and stands directly outside the fallback, so a request that breaks a validation rule is still rejected with `InvalidArgument` and never answered by the fallback value: `errorHandler, timeout, bulkhead, validation, fallback, circuitBreaker, retry, serializer`. The chain is unchanged when no `fallback` is given.
  
  This changes the result for anyone who combines `fallback` with `retry` or `circuitBreaker` (published 1.2.0 behaviour: no retries and a breaker that never opens; now retries run and the breaker opens), hence a minor release. If you compose the chain yourself, list `createFallbackInterceptor` before `createCircuitBreakerInterceptor` and `createRetryInterceptor`, and a validation interceptor before the fallback.

- [#395](https://github.com/Connectum-Framework/connectum/pull/395) [`c17d85c`](https://github.com/Connectum-Framework/connectum/commit/c17d85caba4bda9700463b3b19ada4e23f4a7562) Thanks [@intech](https://github.com/intech)! - fix: the resilience interceptors and `createDefaultInterceptors` refuse option values that used to run with silently different behaviour, and the bulkhead refusal text states its limits.
  
  **BREAKING** (shipped as minor on purpose: the `@connectum/*` packages are one fixed version group, so a major here would release every package as 2.0.0):
  
  - **Numeric options are validated when the factory is called.** `createTimeoutInterceptor` `duration` is an integer from 1 to 2147483647 ms; `createBulkheadInterceptor` `capacity` is an integer >= 1 and `queueSize` an integer >= 0; `createCircuitBreakerInterceptor` `threshold` is an integer >= 1 and `halfOpenAfter` an integer from 0 to 2147483647 ms; `createRetryInterceptor` `initialDelay` and `maxDelay` are integers from 0 to 2147483647 ms. A fractional value, or a delay above 2147483647 ms (the platform timer fires such a timer after 1 ms, so a "very long" timeout used to expire at once), now throws. A value that is not a number throws `TypeError`; a number outside the rule throws `RangeError`; the message names the factory, the option, the rule and the received value. Before, every refusal was a plain `Error`. `maxRetries` keeps accepting the same values (a fraction such as `0.5` is still valid); only the error class for an invalid one changes to `RangeError` / `TypeError`.
  - **`createDefaultInterceptors({ fallback: true })` throws `TypeError`** instead of being ignored; the type of `fallback` is now `false | FallbackOptions`. `createFallbackInterceptor` without a `handler` throws `TypeError` instead of `Error`.
  - **A value that is not understood no longer disables an interceptor.** For every key of `createDefaultInterceptors` except `validation`, only `true`, `false`, `undefined` or an options object is accepted; `validation` accepts only a boolean. `null`, a number, a string, an array or a function throws `TypeError` naming the key (`timeout must be true, false or an options object, got null`).
  - **`connectum init --resilience fallback` is refused** with the existing `invalid --resilience` message and a hint: a fallback needs an application-specific handler, so add `createFallbackInterceptor({ handler })` to `src/server.ts`. The accepted values are `timeout`, `bulkhead`, `circuitBreaker` and `retry`. Before, the flag scaffolded `fallback: true`, which did nothing.
  
  Also changed, not a contract: the bulkhead refusal text is now `Bulkhead capacity exceeded (capacity: N, queueSize: M)` with the configured limits; it used to print the policy's free slots under the label `active`, so a full bulkhead read as idle. The code stays `ResourceExhausted`; branch on the code, not on the text.
  
  **Migration.** Round fractional values and cap long delays at 2147483647 ms (about 24.8 days); for "no time limit" omit `timeout` instead of passing a huge number. Replace `fallback: true` with `fallback: { handler }` or remove it, and replace `null`, `0` and other non-object values of a `createDefaultInterceptors` key with `false` (disabled), `true` (defaults) or an options object. Remove `fallback` from `--resilience` and add the interceptor by hand. If anything matches on the old bulkhead text, match the `ResourceExhausted` code. See the interceptor options migration guide.

- [#320](https://github.com/Connectum-Framework/connectum/pull/320) [`7243ba4`](https://github.com/Connectum-Framework/connectum/commit/7243ba49a4784e2b5c6d283607c086e5f360ed6e) Thanks [@intech](https://github.com/intech)! - feat!: the logger interceptor no longer logs request and response bodies unless `includeBodies: true` is set
  
  **BREAKING.** `createLoggerInterceptor` used to hand the request and response message of every call (and the JSON form of every streamed response message) to the log sink. Bodies carry credentials, tokens and personal data, so they are now off by default. The log lines keep their text (`RPC <path> request`, `RPC <path> response`, `STREAM <path> request|response`, completion, failure); only the extra body argument is gone, and streamed response messages are no longer converted to JSON when bodies are off.
  
  To get the previous output, set the new option:
  
  ```typescript
  createLoggerInterceptor({ includeBodies: true });
  ```
  
  See the migration guide for details.

- [#272](https://github.com/Connectum-Framework/connectum/pull/272) [`0d98fbd`](https://github.com/Connectum-Framework/connectum/commit/0d98fbd1dd304a362d446996c5d433bea7ffb664) Thanks [@intech](https://github.com/intech)! - feat: opt-in `includeTransport` on `createLoggerInterceptor`
  
  With `includeTransport: true` every log line of a call is tagged with the
  transport that carried it, right after the `RPC` / `STREAM` prefix:
  `[in-process]` for calls made through `server.localClient()` /
  `createLocalTransport()` of `@connectum/core`, `[http]` for every other call.
  A forged in-process marker on an inbound HTTP request is stripped by the
  server, so such a call is still logged as `[http]`.
  
  The tag is telemetry only — do not base authorization or other security
  decisions on it; use `req.service.typeName` and `req.method.name`.
  
  Off by default: without the option the log lines are unchanged.

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: `createMethodFilterInterceptor` now refuses at creation a key that can never match a call, such as `/Unary`, `acme.v1.Svc/`, `*/*`, `acme.v1.Svc/Un*`, `a/b/*` or a key with a space. Before, such a key was accepted and its interceptors silently never ran, so a guard (authorization, audit) registered under a mistyped key was inactive. A key must be `*`, `Service/*` or `Service/Method`, with a non-empty `Service` and `Method` that contain no `*`, `/` or whitespace. A value that is not an array of functions (a string, `null`, a `null` or `undefined` entry that used to be skipped) and a map that is not an object now throw a `TypeError` naming the key. Valid maps behave as before. Names are still compared exactly, so a well-formed key with the wrong case is not caught.

- [#282](https://github.com/Connectum-Framework/connectum/pull/282) [`36ce828`](https://github.com/Connectum-Framework/connectum/commit/36ce828cd36d84285e657b843b65ddbf28111107) Thanks [@intech](https://github.com/intech)! - feat: declare protobuf and Connect as peer dependencies, so an application runs with one copy of each
  
  `@bufbuild/protobuf`, `@connectrpc/connect` and `@connectrpc/connect-node` were regular dependencies. An application that pinned its own version could end up with a second copy that nothing reported: message and service types generated against one copy then stopped type-checking against the other, and a `connect-node` next to a different `connect` formed a pair `connect-node` does not support (it requires one exact `connect` version).
  
  - `@connectum/core`, `auth`, `events`, `healthcheck`, `interceptors`, `otel`, `reflection`, `testing` and `test-fixtures` now declare `@bufbuild/protobuf` `^2.16.0` and `@connectrpc/connect` `^2.2.0` in `peerDependencies`; `core` and `testing` also declare `@connectrpc/connect-node` `^2.2.0`.
  - `auth`, `events` and `interceptors` declare `@connectum/core` as a peer dependency instead of a dependency, so they use the application's own `@connectum/core`.
  - `@connectum/interceptors` now depends on `@bufbuild/protovalidate` directly. The validation interceptor imports it whether or not validation is enabled; it used to install only because npm, pnpm and Bun add missing peers of `@connectrpc/validate`.
  - `@connectum/cli` and `@connectum/protoc-gen-catalog` are unchanged: they are executables, and `@bufbuild/protoplugin` pins `@bufbuild/protobuf` exactly, so they keep their own copy and are outside the single-copy guarantee.
  
  With pins inside these ranges, or no pins at all, npm, pnpm and Bun now install exactly one copy of each library for the application and every Connectum runtime package. This includes `@connectum/reflection`, which now serves gRPC Server Reflection with Connectum's own implementation instead of a third-party library that kept its own protobuf / Connect copy.
  
  `createServer()` now checks the `@bufbuild/protobuf`, `@connectrpc/connect` and `@connectrpc/connect-node` that `@connectum/core` actually loaded against these ranges, and throws `PeerDependencyVersionError` (exported from `@connectum/core`) naming the package, the loaded version and its location, the required range and the fix. Lockstep is checked at startup too: the `@connectrpc/connect` that `@connectrpc/connect-node` itself loads must be the exact version connect-node declares, and the same copy `@connectum/core` loads. This makes an out-of-range version a visible startup failure on every package manager, including the ones that only warn at install time. When the version cannot be determined — `@connectum/core` bundled into the application, or a runtime without `import.meta.resolve` — the check is skipped rather than guessed.
  
  **BREAKING (installation and startup):** an install or a start that worked before can now fail.
  
  - npm refuses an application whose `@bufbuild/protobuf`, `@connectrpc/connect` or `@connectrpc/connect-node` pin is outside the ranges above, with `ERESOLVE unable to resolve dependency tree`. pnpm prints `Issues with peer dependencies found` (`pnpm peers check` names the library) and keeps the application's too-old copy; Bun warns in the same way, but stays silent about a too-old `@bufbuild/protobuf` when a code generator such as `protoc-gen-es` brings its own in-range copy. On pnpm and Bun the application then stops at `createServer()` with `PeerDependencyVersionError`.
  
  Under strict Semantic Versioning this is a major change, and Connectum's breaking-changes strategy does not plan breaking changes for minor versions. It ships in 1.3.0 as an explicit, recorded exception, so that applications get the single-copy fix now rather than with 2.0.
  
  Migration: raise any pin of `@bufbuild/protobuf` to `^2.16.0` and of `@connectrpc/connect` / `@connectrpc/connect-node` to `^2.2.0`, keeping `connect` and `connect-node` on the same version — or remove the pins and let npm, pnpm or Bun install the peers. Do not work around a conflict with `--legacy-peer-deps` or `--force`: that reinstates the duplicate copies. Generate code with `protoc-gen-es` 2.16 or later.

- [#330](https://github.com/Connectum-Framework/connectum/pull/330) [`7f5317a`](https://github.com/Connectum-Framework/connectum/commit/7f5317a80c262048acefbb3eb3562704b4c95d3d) Thanks [@intech](https://github.com/intech)! - fix!: timeout now cancels downstream work and retry stops on cancellation, so a timed-out or cancelled call no longer retries or returns a late success
  
  **Behaviour change.** Before, the timeout interceptor only stopped the caller from waiting: the downstream chain and the handler received no signal and kept running, and retry could start another attempt or return a late success after the caller had already been told the call failed. Now:
  
  - When the timeout expires, `req.signal` (and `ctx.signal` in the handler) is aborted with a `DeadlineExceeded` `ConnectError` ("Request timeout after Nms"). Caller cancellation is forwarded the same way. The first cancellation cause decides the error: an existing caller `ConnectError` keeps its code, message, metadata and details; any other caller reason becomes `Canceled`.
  - Retry interrupts a pending backoff, never starts another attempt after cancellation, and turns a late success of cancelled work into a cancellation error. Retry still waits for a running signal-unaware handler to settle, so a surrounding bulkhead keeps counting that work as active.
  - Code that relied on a late successful response, or on one more retry after a timeout or cancellation, now receives `DeadlineExceeded` or `Canceled`. Handlers and I/O must observe the signal to stop work; cancellation does not roll back side effects of code that ignores it.
  
  **Timeout and circuit breaker.** With the default order (`timeout` outside `circuitBreaker`, which wraps `retry`), an expired timeout now reaches the breaker as a `DeadlineExceeded` failure, and `DeadlineExceeded` is one of the codes the default failure predicate counts. Repeated timeouts of a cooperative handler therefore open the circuit; before, the breaker never saw the timeout and only saw whatever the abandoned handler eventually returned. For a handler that ignores the signal, the failure is recorded when that handler settles (not when the caller gets its deadline error), and only because `retry` turns the late result into the cancellation error. A caller cancellation with the default `Canceled` code is not a circuit failure; a caller `ConnectError` reason that carries an infrastructure code (for example `Unavailable`) is counted under its own code. If timeouts must not trip the breaker, pass a `failurePredicate` that excludes `DeadlineExceeded`.
  
  Public options, defaults and chain order are unchanged. Streaming stays skipped by default; with `skipStreaming: false` the timeout and retry cover opening the response only, and caller cancellation still reaches an opened stream. See "Cancellation behavior in 1.3" in the interceptors README for migration notes.
  
  `@connectum/test-fixtures`: mock requests now carry an independent, non-aborted `signal`, as the ConnectRPC request contract requires.

### Patch Changes

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: a call that waits in the `createBulkheadInterceptor` queue and is abandoned by its client now leaves the queue at once. Before, it kept its queue place until a slot freed, so a later caller could be refused with `ResourceExhausted` although the queue held only a dead entry, and its handler then ran with an already aborted `ctx.signal`. The abandoned call now fails with `Canceled` (the abort reason itself when it is a `ConnectError`) and its handler never runs; a call that arrives with an already aborted signal fails the same way without taking a slot or a queue place. Capacity, queue size, queue order and the `ResourceExhausted` text are unchanged.

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: `createCircuitBreakerInterceptor` now lets only the half-open probe through, as documented. Before, every caller that arrived while the probe was running waited for it: a slow probe held them all, and a successful one released them to the handler together. Such callers are now rejected at once with the same `Unavailable` error as in the open state ("Circuit breaker is open (N consecutive failures)") and never reach the handler. A successful probe still closes the circuit and a failed one opens it again.

- [#243](https://github.com/Connectum-Framework/connectum/pull/243) [`10a3e58`](https://github.com/Connectum-Framework/connectum/commit/10a3e584a1f8c6c80d96c533d88dc02300805289) Thanks [@intech](https://github.com/intech)! - Clear the remaining dependency advisories, and keep one `@bufbuild/protobuf` in the
  workspace.
  
  `@bufbuild/buf` moves to 1.72.0. `@bufbuild/protoplugin` now moves together with
  `@bufbuild/protobuf` and `@bufbuild/protoc-gen-es` under the single-instance pin: it
  had lagged one release behind and pinned a second copy of `@bufbuild/protobuf`, which
  is exactly the split the pin exists to prevent -- two instances break
  `@connectrpc/connect`'s protobuf peer and the reflection DTS build. The protobuf-es and
  connect-es versions this release requires are in the protobuf-es 2.16 / Connect 2.2
  entry.
  
  Several `overrides` were pinned to the version that closed an *earlier* advisory
  and had since been superseded: `brace-expansion` 5.0.5 -> 5.0.9, `js-yaml` 4.2.0 ->
  4.3.0 (plus a new pin for the 3.x line `@changesets/cli` pulls), `fast-uri` 3.1.2 ->
  3.1.5, `basic-ftp` 5.2.2 -> 5.3.1, `protobufjs` 7.6.3 -> 7.6.5, and new pins for
  `ip-address`, `linkify-it`, `undici` and `ws`. Every target is published and stays
  inside the major already installed.
  
  `pnpm audit` now reports no vulnerabilities at any severity, dev included; it
  previously reported 1 critical, 21 high and 14 moderate.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: an `async` `onError` callback of `createErrorHandlerInterceptor` that rejects no longer ends the Node process with an unhandled rejection. The interceptor handles the rejection and writes the first failure once to `console.error`; later failures of the callback are not reported again. The error the caller receives is unchanged.

- [#417](https://github.com/Connectum-Framework/connectum/pull/417) [`93b125f`](https://github.com/Connectum-Framework/connectum/commit/93b125fe672a49219ce20491fdfde41cf09f4f32) Thanks [@intech](https://github.com/intech)! - fix: `errorHandler` adopts the numeric `code` of a thrown value that is not a `ConnectError` only when it is an integer from 1 to 16 (`Canceled` to `Unauthenticated`). Any other number (`0`, `17`, a fraction, `NaN`, an HTTP status, a system errno) now counts as no code: every client (gRPC, Connect, gRPC-Web, `localClient()`) receives `Internal` with the text `internal error`, and `onError` receives `Internal`; the original error keeps its own `code`. `onError` now always gets the code the client receives: for an `AbortError` (a `DOMException` with the numeric code 20) that is `Canceled`, as Connect maps it, not `Internal`.
  
  Behaviour change for handlers that threw an object with such a number: the client used to get a transport-dependent result (over gRPC and gRPC-Web `0` became a protocol error with `Unimplemented`, `17` or `404` became `Internal` with the text `invalid grpc-status: N`, `1.5` or `1e21` became `Canceled`; over Connect and in-process every one of them became `Unknown`). To send a specific code, throw a `ConnectError`.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: when the `onError` callback of `createErrorHandlerInterceptor` throws, the client now receives the error the handler threw (a `ConnectError` unchanged, a `SanitizableError` with its `clientMessage` and code) instead of `Internal: internal error`. The first failure of the callback is written once to `console.error`; later ones are not reported again.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: with default options outside production, `createErrorHandlerInterceptor` now writes one console entry per handled error instead of three. The failure is logged once, as the error object with its stack and `cause`; the separate `Stack trace:` line is gone, and the `Transformed ConnectError:` line appears only when the client receives something other than what was thrown, as a short text (`[internal] internal error`) instead of a second copy of the error. A `ConnectError` that leaves unchanged, such as a validation failure, is one entry. `includeStackTrace` now only controls `info.stack` passed to `onError`.

- [#419](https://github.com/Connectum-Framework/connectum/pull/419) [`c718907`](https://github.com/Connectum-Framework/connectum/commit/c718907f2cf444d88d55e7fb2f8b4054310d63cd) Thanks [@intech](https://github.com/intech)! - fix: `createFallbackInterceptor` no longer answers a refusal of access with the fallback value. A failure with the code `Unauthenticated` or `PermissionDenied` is rethrown as it is and the fallback handler is not called for it, wherever the authentication or authorization interceptor stands relative to the fallback interceptor. Failures with other codes, and errors that are not `ConnectError`, keep using the fallback. A configuration whose fallback handler used to answer a refusal of its own service now returns the refusal to the caller. Put the authentication and authorization interceptors in front of the default interceptors, as the guides show.

- [#407](https://github.com/Connectum-Framework/connectum/pull/407) [`7d9e22f`](https://github.com/Connectum-Framework/connectum/commit/7d9e22fd682bf144214baa3fe0e0adf2560599be) Thanks [@intech](https://github.com/intech)! - fix: the response synthesised by the fallback interceptor carries only the protocol headers it needs. Its header holds the request `content-type` and, for gRPC and gRPC-web, its trailer holds `grpc-status: 0`; no other header of the request is copied into it. Connect, gRPC and gRPC-web clients now accept the response over HTTP/2 and HTTP/1.1. Code that read its own request headers back from a fallback response, on a server chain or on a client transport, no longer finds them there; metadata the caller needs belongs in the message the `handler` returns.
  
  Why: until now the interceptor answered with a copy of the live request header object and an empty trailer. That had two effects.
  
  - **Request headers came back to the caller.** The copy contained every header of the call at that point of the chain, including the `x-auth-*` identity headers that the authentication interceptors write with `propagateHeaders: true` (the documented order puts authentication outside the default interceptors, so they were already there) and the request's own `authorization` and cookie headers. They were returned to the caller in the response header. The interceptor did not forward these headers to another backend, but the response carrying them went back to the caller through whatever sits on the path (proxies, caches, client-side logging), and a header that exists to reach downstream services should not travel back to the client at all.
  - **Most clients rejected the response.** The copied request headers and the empty trailer replaced what the protocol layer had prepared: the response lost its own `content-type` handling and, for gRPC and gRPC-web, `grpc-status`, so those clients reported a missing status, and Connect over chunked HTTP/1.1 failed as well. Measured with six client configurations (Connect over HTTP/2 with JSON and with protobuf, gRPC over HTTP/2, gRPC-web over HTTP/2, Connect over HTTP/1.1 with a chunked request body, gRPC-web over HTTP/1.1), four of them got a protocol error from the old response.
  
  The fix is an allow-list of what the response needs, not a copy: `content-type`, and `grpc-status: 0` for `application/grpc*` content types (matched case-insensitively). A Connect GET request carries no `content-type`, so it is taken from the `encoding` query parameter (`json` or `proto`). The interceptor is opt-in (it needs a `handler`), and streaming calls are still skipped unless configured otherwise.

- [#466](https://github.com/Connectum-Framework/connectum/pull/466) [`67167b5`](https://github.com/Connectum-Framework/connectum/commit/67167b50a3054558d085282f009033cfdf931e10) Thanks [@intech](https://github.com/intech)! - fix: `createFallbackInterceptor({ skipStreaming: false })` now answers a streaming call whose opening failed with a streaming response. The `handler`'s message is the call's only message (the single response of a client-streaming call), and the caller receives it over gRPC and Connect instead of `Internal: internal error` with no message that replaced the original failure.
  
  Why: the interceptor built a unary-shaped response (`stream: false`, the message as a plain object) for every call, and the protocol layer cannot send that for a streaming call. Reproduced over real gRPC and Connect connections for server-streaming, client-streaming and bidirectional calls. Only configurations with `skipStreaming: false` on a streaming call change; unary calls, the default (streaming calls skipped), the refusal of access (`Unauthenticated`, `PermissionDenied`, never replaced) and a failure after the first message (not replaced) behave as before.

- [#315](https://github.com/Connectum-Framework/connectum/pull/315) [`698db2a`](https://github.com/Connectum-Framework/connectum/commit/698db2a04a34f087600747bfe8e34e55e6ae537a) Thanks [@intech](https://github.com/intech)! - fix: the logger interceptor can no longer change the outcome of a call, and it now logs failures and stream ends correctly
  
  - A log sink that throws, or returns a promise that rejects (an `async` function), no longer turns a successful response into `Internal`, replaces the real error of a failed call or surfaces as an unhandled rejection. The first sink failure is reported once on the console; later ones are dropped, and a console that throws while reporting changes nothing either.
  - A failed call is logged as `RPC <path> failed with <Code>` (the Connect code name, `Unknown` for a plain error); the original error reaches the caller unchanged.
  - For a streamed response the `completed in N ms` line is written when the stream ends (fully read, failed midway, or abandoned by the reader), so the duration covers the stream. Before, it was written when the stream was created, ahead of the first message.
  - A streamed message that cannot be converted to JSON is logged as a marker instead of ending the stream with an error.
  
  What is printed for a call by default is unchanged apart from the new failure line and the position of the completion line of streams.

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: the `skipHealthCheck` option of `createLoggerInterceptor` now skips a service only when `grpc.health` appears in its type name as whole package segments (`grpc.health.v1.Health`, or the same package under a prefix). Before, any name containing the text was skipped, so a service such as `acme.grpc.healthcare.v1.Svc` was missing from the log while the option was on (the default). Such services are now logged.

- [#651](https://github.com/Connectum-Framework/connectum/pull/651) [`70b91ca`](https://github.com/Connectum-Framework/connectum/commit/70b91caeffef5753cef81dccd1bfe2fdd7b50a93) Thanks [@intech](https://github.com/intech)! - fix: every package manifest now carries `homepage` (the package page on https://connectum.dev), `bugs.url` (the repository issue tracker) and one `repository` form (`git+https://github.com/Connectum-Framework/connectum.git` plus the package `directory`). Before, none of the 15 packages declared `homepage` or `bugs`, so the npm package page had no documentation or issue links and `npm docs` / `npm bugs` had nothing to open; the four events adapters also wrote `repository.url` without the `git+` prefix. The release gate now fails if any installed package differs from this form.

- [#325](https://github.com/Connectum-Framework/connectum/pull/325) [`3591014`](https://github.com/Connectum-Framework/connectum/commit/35910149aa614a388cfadbb11968b3deb57aad13) Thanks [@intech](https://github.com/intech)! - docs: the package READMEs are short entry points (install, a runnable start, constraints, links) and the long reference tables now live on the documentation site and in the API reference. The facts that exist only in a README stay there: the cancellation migration notes of `@connectum/interceptors`, the request initializer migration of `@connectum/protoc-gen-catalog`, the dependency injection and testing section of `@connectum/events`, the verified RabbitMQ and Kafka broker lines and the integration-suite instructions of the AMQP and Kafka adapters. Examples in the READMEs of eight packages and the Quickstart are executed against the packed packages by `pnpm docs:check`. JSDoc of a few exports was corrected to match the code; no runtime behavior changes.

- [#277](https://github.com/Connectum-Framework/connectum/pull/277) [`90a5a5f`](https://github.com/Connectum-Framework/connectum/commit/90a5a5fcddb895b8ca2b5a922ea5ca54bdad6ba5) Thanks [@intech](https://github.com/intech)! - Require `@bufbuild/protobuf`, `@bufbuild/protoc-gen-es` and `@bufbuild/protoplugin` `^2.16.0` and `@connectrpc/connect` / `@connectrpc/connect-node` `^2.2.0`. Generate your code with `protoc-gen-es` 2.16 and keep one `@bufbuild/protobuf` version in your project. When an application pins an older `@bufbuild/protobuf` than the one Connectum resolves, two copies get installed, and message and service types generated against one copy no longer match the other.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - docs: the README of `@connectum/interceptors` now states which numeric `code` the error handler passes on: an integer from 1 to 16 is sent with an empty text, any other number (`0`, `17`, `1.5`, `NaN`, an HTTP status, an errno) becomes `Internal` with the text `internal error`.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: a `SanitizableError` whose `code` is not an integer from 1 to 16 (`0`, `99`, `NaN`) now reaches the client as `Internal` with its `clientMessage`, as every other failure with an invalid code does. Before it reached the client as `Unknown`. `onError` receives the same code the client gets.

- [#631](https://github.com/Connectum-Framework/connectum/pull/631) [`a9610e7`](https://github.com/Connectum-Framework/connectum/commit/a9610e7a718e72e3419b52c83a5a36c7c2553ef4) Thanks [@intech](https://github.com/intech)! - fix: `createSerializerInterceptor` (and `serializer` in `createDefaultInterceptors`) with `ignoreUnknownFields: false` no longer fails every call with `Internal`. The response a handler returns is already a protobuf message, and parsing it again as JSON made strict mode reject its `$typeName` marker. A response that is already a message of the output type is now passed on as it is, for unary and streaming calls; a JSON response is still parsed with the option, so an unknown key in it is still refused.

- [#292](https://github.com/Connectum-Framework/connectum/pull/292) [`b555978`](https://github.com/Connectum-Framework/connectum/commit/b5559789145656d823b9277f0406e51a14c6251a) Thanks [@intech](https://github.com/intech)! - Each package now evaluates its modules once, whichever subpath you import.
  
  These packages were built with one bundle per subpath, and every bundle carried its own copy of the modules it used. In `@connectum/otel` that meant one provider singleton per subpath: `getProvider()` from `@connectum/otel` and from `@connectum/otel/provider` returned different providers, and the second one's global registration failed with `Attempted duplicate registration of API: trace`, so a tracer or meter taken through a subpath belonged to a provider OpenTelemetry was not using. Likewise `ServerState` from `@connectum/core` and `@connectum/core/types` were two objects, and collectors created by `@connectum/testing/parity` were not `instanceof` the classes exported by `@connectum/testing`.
  
  The builds now share modules between subpaths, so every subpath hands out the same provider, classes and functions. The `exports` maps are unchanged; `dist` gains shared chunk files.

- [#642](https://github.com/Connectum-Framework/connectum/pull/642) [`7e6f1be`](https://github.com/Connectum-Framework/connectum/commit/7e6f1be7a5d610509c1a11d84df6982afdfaafe4) Thanks [@intech](https://github.com/intech)! - fix: `createTimeoutInterceptor` no longer retains about 8 KB per call when many calls share one long-lived `AbortSignal` (an application-wide shutdown signal, for example). The leak showed on Node with `server.localClient()` calls and was never freed by garbage collection: after 6000 calls the heap had grown by about 50 MB, and it now grows by under 1 MB. A unary call gets a per-call signal that follows the caller's abort only while the call runs, and the caller's abort reaches downstream work with the caller's own reason as before. While the handler is still running, the caller's abort reaches it as before. One consequence: an abort of the caller's signal that arrives only after the call has already returned (over HTTP, a signal-unaware handler can finish before the server learns of the cancellation; measured on the previous release, the handler's signal was not aborted at the moment it returned and was aborted later only through the lingering link) no longer flips the signal that finished call's handler held. Streaming calls (opt-in with `skipStreaming: false`) keep following the caller's signal for as long as the stream is being read and let go of it when the reader is done.

- [#661](https://github.com/Connectum-Framework/connectum/pull/661) [`ab5ef95`](https://github.com/Connectum-Framework/connectum/commit/ab5ef9513e7d0bbb3b25dd7c5ff44ae6addc8bcf) Thanks [@intech](https://github.com/intech)! - fix: `createTimeoutInterceptor` with `skipStreaming: false` no longer retains memory for every stream when many calls share one long-lived `AbortSignal` (an application-wide shutdown signal, for example). Measured with 6000 in-process server-stream calls on Node 26: the heap grew by 190.6 MB before and by under 1 MB now, against 0.7 MB without the interceptor. Caller cancellation still reaches an opened stream while it is being read. The interceptor lets go of the caller's signal when the reader is done with the stream: read to the end, failed, or closed early. A stream that nobody reads keeps following the caller's signal until that signal aborts.

## 1.2.0

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.2.0

## 1.1.0

### Patch Changes

- [#184](https://github.com/Connectum-Framework/connectum/pull/184) [`2e22eca`](https://github.com/Connectum-Framework/connectum/commit/2e22eca2425050a2eff4c9b741e3f7d3bbe176ae) Thanks [@intech](https://github.com/intech)! - Bump protobuf-es (`@bufbuild/protobuf`, `@bufbuild/protoc-gen-es`, `@bufbuild/protoplugin`) to 2.12.1. A workspace `overrides` entry pins `@bufbuild/protobuf` to a single version so transitive consumers (`@lambdalisue/connectrpc-grpcreflect`, `@bufbuild/protovalidate`) don't split `@connectrpc/connect`'s protobuf peer into two incompatible instances. Generated code is unchanged; published packages now declare `@bufbuild/protobuf` `^2.12.1`.

- Updated dependencies [[`4b0dccc`](https://github.com/Connectum-Framework/connectum/commit/4b0dccc5463220b1ee0ddf7983fb7a64108ebd39), [`2e22eca`](https://github.com/Connectum-Framework/connectum/commit/2e22eca2425050a2eff4c9b741e3f7d3bbe176ae)]:
  - @connectum/core@1.1.0

## 1.0.0

### Major Changes

- [#138](https://github.com/Connectum-Framework/connectum/pull/138) [`748b804`](https://github.com/Connectum-Framework/connectum/commit/748b804da89bbdd179bfdbb389cd4d2efc79d06a) Thanks [@intech](https://github.com/intech)! - **BREAKING** (behavioral, ×2): explicit-over-hidden resilience defaults and infrastructure-only circuit breaker classification.

  1. **`createDefaultInterceptors()` no longer enables resilience interceptors implicitly.** `timeout`, `bulkhead`, `circuitBreaker`, and `retry` now default to disabled; only `errorHandler` and `validation` remain enabled by default. Hidden behavioral logic is unacceptable — enable each interceptor explicitly:

     ```typescript
     // Before (implicit): createDefaultInterceptors()
     // After (explicit):
     createDefaultInterceptors({
       timeout: true,
       bulkhead: true,
       circuitBreaker: true,
       retry: true,
     });
     ```

  2. **Circuit breaker now classifies errors.** Only infrastructure codes trip the breaker by default (`unknown`, `deadline_exceeded`, `internal`, `unavailable`, `data_loss`, `resource_exhausted`, plus non-`ConnectError` values). Business codes (`invalid_argument`, `not_found`, `failed_precondition`, `already_exists`, ...) no longer open the circuit, and in half-open state they close it. New `failurePredicate(error, defaultPredicate)` option composes with or replaces the default policy; `defaultFailurePredicate` is exported. Restore legacy all-errors counting with:

     ```typescript
     createCircuitBreakerInterceptor({ failurePredicate: () => true });
     ```

  The circuit breaker is repositioned in the docs as an outbound/client-transport pattern; for inbound protection prefer explicit `timeout` + `bulkhead`. Guaranteed ordering: the breaker wraps retry, so one logical request increments the failure counter at most once.

- [#129](https://github.com/Connectum-Framework/connectum/pull/129) [`4cef99b`](https://github.com/Connectum-Framework/connectum/commit/4cef99b469f7399993319a436fa11fd4747ffd2f) Thanks [@intech](https://github.com/intech)! - chore: raise minimum supported Node.js to 22.13.0

  The `engines.node` requirement for all packages is raised from `>=20.0.0` to
  `>=22.13.0`. Node.js 20 reached end-of-life on 2026-04-30 and no longer receives
  security updates.

  Node.js 22 is the current LTS line. Consumers on Node.js 20 or earlier must
  upgrade to Node.js 22.13.0 or later. Packages continue to ship compiled
  JavaScript, so no build-step changes are required on the consumer side.

  Marked as a major change because raising the runtime floor is breaking for
  consumers on Node.js 20; it lands in the upcoming 1.0.0 baseline.

- [#77](https://github.com/Connectum-Framework/connectum/pull/77) [`6d8a763`](https://github.com/Connectum-Framework/connectum/commit/6d8a763ae6d22b0a065be21dbada5521ba526145) Thanks [@intech](https://github.com/intech)! - **BREAKING**: Serializer interceptor is now disabled by default in `createDefaultInterceptors()`.

  Previously enabled automatically (opt-out via `serializer: false`), now requires explicit opt-in via `serializer: true` or `serializer: { ... }`.

  **Migration**: Add `serializer: true` to `createDefaultInterceptors()` if JSON serialization is needed:

  ```typescript
  // Before (serializer was auto-enabled)
  createDefaultInterceptors();

  // After — if you need JSON serialization
  createDefaultInterceptors({ serializer: true });
  ```

  Thanks to @jusandi for identifying the issue with implicit JSON serialization causing problems in streaming between microservices.

### Minor Changes

- [#24](https://github.com/Connectum-Framework/connectum/pull/24) [`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667) Thanks [@intech](https://github.com/intech)! - Migrate to compile-before-publish with tsup (ADR-001 revision).

  All packages now publish compiled .js + .d.ts + source maps instead of raw .ts source.
  Consumer Node.js requirement lowered from >=25.2.0 to >=18.0.0.

  REMOVED: `@connectum/core/register` — no longer needed, packages ship compiled JS.

### Patch Changes

- [#144](https://github.com/Connectum-Framework/connectum/pull/144) [`06923a9`](https://github.com/Connectum-Framework/connectum/commit/06923a9003e2778ad2a91188829e7dca27096871) Thanks [@intech](https://github.com/intech)! - Bump `cockatiel` to `4.0.0`.

  `cockatiel` 4.0.0 is ESM-only and raises its minimum Node.js to 22 (aligned with
  the framework's `>=22.13.0` floor). The circuit-breaker interceptor remains
  behaviorally identical: the policy executor still invokes the error filter
  without guarding it (so the mandatory fail-closed `try/catch` around the failure
  predicate is retained), and predicate-rejected errors are still rethrown as
  unhandled — they do not increment the breaker and, in half-open, close the
  circuit. Verified against the 4.0.0 sources; the full interceptors test suite
  (158 tests) passes unchanged.

- [`3cb0fcd`](https://github.com/Connectum-Framework/connectum/commit/3cb0fcd5139dd645856902b15b955b99caa59df2) Thanks [@intech](https://github.com/intech)! - Code review: critical fixes, ServerImpl decomposition, HealthcheckManager factory, unit tests

  **core:**

  - Fix Promise.race error swallowing in graceful shutdown
  - Fix error listener leak on synchronous throw in listen()
  - Add concurrent stop() guard
  - Decompose ServerImpl → TransportManager, buildRoutes, gracefulShutdown
  - TLS path validation, emit error instead of process.exit(1)

  **healthcheck:**

  - Add createHealthcheckManager() factory pattern
  - Fix broad catch → AbortError-only in watch stream
  - httpPath → httpPaths: string[] (multiple HTTP paths)
  - Re-initialization merge strategy in HealthcheckManager

  **interceptors:**

  - Add errorHandler unit tests
  - Fix console.time → performance.now() + custom logger
  - Copy request headers in fallback response
  - Improve bulkhead error message
  - Consistent await in serializer
  - Fix double type cast in errorHandler

- [#70](https://github.com/Connectum-Framework/connectum/pull/70) [`752f6f5`](https://github.com/Connectum-Framework/connectum/commit/752f6f565d5a555d340df68283e0de96ffb1adda) Thanks [@intech](https://github.com/intech)! - Comprehensive test coverage improvements across 10 packages (+225 tests).

  **New test files:**

  - `core/envSchema.test.ts` — env config validation (50 tests)
  - `core/server-lifecycle.test.ts` — server integration with eventBus, protocols, shutdown (24 tests)
  - `auth/errors.test.ts` — AuthzDeniedError (14 tests)
  - `auth/authz-utils.test.ts` — satisfiesRequirements() (12 tests)
  - `cli/proto-sync.test.ts` — CLI unit tests (33 tests, was 4 integration-only)
  - `events/topic.test.ts` — resolveTopicName() (3 tests)
  - `healthcheck/healthcheck-grpc.test.ts` — gRPC Health Check + HTTP E2E (11 tests)

  **Extended existing tests:**

  - `core` — Server state transitions, ShutdownManager deps/cycles, graceful shutdown edge cases (+17)
  - `healthcheck` — gRPC handlers, manager merge, HTTP handler scenarios (+17)
  - `reflection` — circular deps, empty registry, multiple services (+6)
  - `interceptors` — error handler, timeout, retry, bulkhead, fallback, defaults (+20)
  - `events-nats/kafka/amqp` — adapter utility functions (+15)

- [#151](https://github.com/Connectum-Framework/connectum/pull/151) [`a839d37`](https://github.com/Connectum-Framework/connectum/commit/a839d3700e76a83e243f5a7154991c72add266b4) Thanks [@intech](https://github.com/intech)! - chore(deps): bump in-range production dependencies

  Raise the lower bounds of catalog-managed production dependencies within their
  existing `^` ranges (minor/patch, no breaking changes). On publish, pnpm rewrites
  each `catalog:` specifier to the concrete range, so raising the floor changes the
  dependency contract surfaced to consumers — hence a patch bump.

  - `@connectrpc/connect` `^2.1.1 → ^2.1.2`
  - `@connectrpc/connect-node` `^2.1.1 → ^2.1.2`
  - `@bufbuild/protobuf` `^2.11.0 → ^2.12.0`
  - `zod` `^4.3.6 → ^4.4.3`

  Affected packages (production `dependencies` referencing the above via `catalog:`):
  auth, cli, core, events, healthcheck, interceptors, otel, reflection,
  test-fixtures, testing. Build, typecheck, lint, unit/integration tests, the
  Bun/esbuild cross-runtime suites, and the HTTP ↔ in-process parity gate all pass
  with no behavioural changes (including ConnectRPC cancellation and unary-GET
  query handling paths).

  Dev-only tooling bumps in the same change (not part of the published dependency
  contract, so no version impact): `@biomejs/biome`, `@bufbuild/buf`,
  `@bufbuild/protoc-gen-es`, `@bufbuild/protovalidate`, `tsup`, `@types/node`.

- [#159](https://github.com/Connectum-Framework/connectum/pull/159) [`66164ac`](https://github.com/Connectum-Framework/connectum/commit/66164acd3709fd1e1ec61ab12142b46e5dedb9bb) Thanks [@intech](https://github.com/intech)! - fix: preserve the `node:` protocol prefix on builtin imports

  tsup strips the `node:` prefix from builtin imports by default (`removeNodeProtocol: true`). The bare forms (`crypto`, `fs`, `http2`, …) are valid Node aliases, but the `node:` prefix is the portable specifier across runtimes — Deno resolves builtins prefix-first (bare forms are not guaranteed), and prefix-only builtins like `node:test` have no bare alias at all. Every package now sets `removeNodeProtocol: false`, so the published artifacts keep the prefix on every builtin import for maximum cross-runtime portability (Node / Bun / Deno). No runtime behavior change on Node. (`@connectum/testing` already carried this fix.)

- [#24](https://github.com/Connectum-Framework/connectum/pull/24) [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177) Thanks [@intech](https://github.com/intech)! - Security improvements and review fixes.

  **core:**

  - Add `SanitizableError` base class for safe error messages in responses
  - Input validation improvements (code validation, spread pattern)

  **auth:**

  - Header value length limits (256 chars for subject/name/type)
  - Claims JSON size limit in header propagation

  **interceptors:**

  - Error handler respects `SanitizableError` for safe client-facing messages

- [#117](https://github.com/Connectum-Framework/connectum/pull/117) [`0f98dfa`](https://github.com/Connectum-Framework/connectum/commit/0f98dfa5f77c37fa995c4b63b7bd5c3f613f2d3e) Thanks [@intech](https://github.com/intech)! - Extract mock factories, assertion helpers, and protobuf descriptor fixtures
  from `@connectum/testing` into a new transport-free package
  `@connectum/test-fixtures`.

  **Why**: `@connectum/interceptors` depended on `@connectum/testing` in
  devDependencies for its unit tests (via `assertConnectError`, `createMockNext*`,
  `createMockRequest`), while `@connectum/testing` depended on
  `@connectum/interceptors` for parity tests — creating a workspace build cycle
  that broke `turbo build` and forced the workspace build to fall back to
  `pnpm -r --workspace-concurrency=1 build`.

  **What moved** (from `@connectum/testing` → `@connectum/test-fixtures`):

  - `assertConnectError`
  - `createMockFn`, `MockCall`, `MockFn`
  - `createMockRequest`, `createMockNext`, `createMockNextError`, `createMockNextSlow`
  - `createMockStream`
  - `createMockDescMessage`, `createMockDescField`, `createMockDescMethod`
  - `createFakeService`, `createFakeMethod`
  - All mock/fixture option types (`MockRequestOptions`, `MockNextOptions`, etc.)

  **Backwards compatible**: all the above symbols are re-exported from
  `@connectum/testing` so existing imports continue to work unchanged. The
  parity driver, in-process transport helper, test server, and OTel collectors
  remain in `@connectum/testing`.

  **Internal**: `@connectum/interceptors` now depends on
  `@connectum/test-fixtures` in devDependencies instead of `@connectum/testing`.
  Its public API is unchanged.

- Updated dependencies [[`9313d14`](https://github.com/Connectum-Framework/connectum/commit/9313d1445aa22135ba04c0c1dd089f9123e1ab06), [`3cb0fcd`](https://github.com/Connectum-Framework/connectum/commit/3cb0fcd5139dd645856902b15b955b99caa59df2), [`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667), [`752f6f5`](https://github.com/Connectum-Framework/connectum/commit/752f6f565d5a555d340df68283e0de96ffb1adda), [`917dca7`](https://github.com/Connectum-Framework/connectum/commit/917dca78e2554299026efe6c66c487e2b97ed302), [`2ea8170`](https://github.com/Connectum-Framework/connectum/commit/2ea8170443a942a7c897e707595786c25c262180), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177), [`76eb476`](https://github.com/Connectum-Framework/connectum/commit/76eb476298b2bcbbf5cfbd8de682f9dfec9a248e), [`a839d37`](https://github.com/Connectum-Framework/connectum/commit/a839d3700e76a83e243f5a7154991c72add266b4), [`25992b4`](https://github.com/Connectum-Framework/connectum/commit/25992b4d8beaf6921b9497536cc758b5144d1a7c), [`ce69056`](https://github.com/Connectum-Framework/connectum/commit/ce6905671cf15b14f65e57f3f533e13249967cc4), [`66164ac`](https://github.com/Connectum-Framework/connectum/commit/66164acd3709fd1e1ec61ab12142b46e5dedb9bb), [`0f98dfa`](https://github.com/Connectum-Framework/connectum/commit/0f98dfa5f77c37fa995c4b63b7bd5c3f613f2d3e), [`4cef99b`](https://github.com/Connectum-Framework/connectum/commit/4cef99b469f7399993319a436fa11fd4747ffd2f), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177), [`21deccd`](https://github.com/Connectum-Framework/connectum/commit/21deccda4e401b044c5886cd22fdc65a4aad6837), [`e3459f8`](https://github.com/Connectum-Framework/connectum/commit/e3459f8d1ed9324a84387c6d298d810803975f95)]:
  - @connectum/core@1.0.0

## 1.0.0-rc.11

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.11

## 1.0.0-rc.10

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.10

## 1.0.0-rc.9

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.9

## 1.0.0-rc.8

### Major Changes

- [#77](https://github.com/Connectum-Framework/connectum/pull/77) [`6d8a763`](https://github.com/Connectum-Framework/connectum/commit/6d8a763ae6d22b0a065be21dbada5521ba526145) Thanks [@intech](https://github.com/intech)! - **BREAKING**: Serializer interceptor is now disabled by default in `createDefaultInterceptors()`.

  Previously enabled automatically (opt-out via `serializer: false`), now requires explicit opt-in via `serializer: true` or `serializer: { ... }`.

  **Migration**: Add `serializer: true` to `createDefaultInterceptors()` if JSON serialization is needed:

  ```typescript
  // Before (serializer was auto-enabled)
  createDefaultInterceptors();

  // After — if you need JSON serialization
  createDefaultInterceptors({ serializer: true });
  ```

  Thanks to @jusandi for identifying the issue with implicit JSON serialization causing problems in streaming between microservices.

### Patch Changes

- [#70](https://github.com/Connectum-Framework/connectum/pull/70) [`752f6f5`](https://github.com/Connectum-Framework/connectum/commit/752f6f565d5a555d340df68283e0de96ffb1adda) Thanks [@intech](https://github.com/intech)! - Comprehensive test coverage improvements across 10 packages (+225 tests).

  **New test files:**

  - `core/envSchema.test.ts` — env config validation (50 tests)
  - `core/server-lifecycle.test.ts` — server integration with eventBus, protocols, shutdown (24 tests)
  - `auth/errors.test.ts` — AuthzDeniedError (14 tests)
  - `auth/authz-utils.test.ts` — satisfiesRequirements() (12 tests)
  - `cli/proto-sync.test.ts` — CLI unit tests (33 tests, was 4 integration-only)
  - `events/topic.test.ts` — resolveTopicName() (3 tests)
  - `healthcheck/healthcheck-grpc.test.ts` — gRPC Health Check + HTTP E2E (11 tests)

  **Extended existing tests:**

  - `core` — Server state transitions, ShutdownManager deps/cycles, graceful shutdown edge cases (+17)
  - `healthcheck` — gRPC handlers, manager merge, HTTP handler scenarios (+17)
  - `reflection` — circular deps, empty registry, multiple services (+6)
  - `interceptors` — error handler, timeout, retry, bulkhead, fallback, defaults (+20)
  - `events-nats/kafka/amqp` — adapter utility functions (+15)

- Updated dependencies [[`752f6f5`](https://github.com/Connectum-Framework/connectum/commit/752f6f565d5a555d340df68283e0de96ffb1adda)]:
  - @connectum/core@1.0.0-rc.8

## 1.0.0-rc.7

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.7

## 1.0.0-rc.6

### Patch Changes

- Updated dependencies [[`25992b4`](https://github.com/Connectum-Framework/connectum/commit/25992b4d8beaf6921b9497536cc758b5144d1a7c)]:
  - @connectum/core@1.0.0-rc.6

## 1.0.0-rc.5

### Patch Changes

- Updated dependencies [[`e3459f8`](https://github.com/Connectum-Framework/connectum/commit/e3459f8d1ed9324a84387c6d298d810803975f95)]:
  - @connectum/core@1.0.0-rc.5

## 1.0.0-rc.4

### Minor Changes

- [#24](https://github.com/Connectum-Framework/connectum/pull/24) [`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667) Thanks [@intech](https://github.com/intech)! - Migrate to compile-before-publish with tsup (ADR-001 revision).

  All packages now publish compiled .js + .d.ts + source maps instead of raw .ts source.
  Consumer Node.js requirement lowered from >=25.2.0 to >=18.0.0.

  REMOVED: `@connectum/core/register` — no longer needed, packages ship compiled JS.

### Patch Changes

- [#24](https://github.com/Connectum-Framework/connectum/pull/24) [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177) Thanks [@intech](https://github.com/intech)! - Security improvements and review fixes.

  **core:**

  - Add `SanitizableError` base class for safe error messages in responses
  - Input validation improvements (code validation, spread pattern)

  **auth:**

  - Header value length limits (256 chars for subject/name/type)
  - Claims JSON size limit in header propagation

  **interceptors:**

  - Error handler respects `SanitizableError` for safe client-facing messages

- Updated dependencies [[`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177)]:
  - @connectum/core@1.0.0-rc.4

## 1.0.0-rc.3

## 1.0.0-rc.2

## 1.0.0-beta.2

### Patch Changes

- Code review: critical fixes, ServerImpl decomposition, HealthcheckManager factory, unit tests

  **core:**

  - Fix Promise.race error swallowing in graceful shutdown
  - Fix error listener leak on synchronous throw in listen()
  - Add concurrent stop() guard
  - Decompose ServerImpl → TransportManager, buildRoutes, gracefulShutdown
  - TLS path validation, emit error instead of process.exit(1)

  **healthcheck:**

  - Add createHealthcheckManager() factory pattern
  - Fix broad catch → AbortError-only in watch stream
  - httpPath → httpPaths: string[] (multiple HTTP paths)
  - Re-initialization merge strategy in HealthcheckManager

  **interceptors:**

  - Add errorHandler unit tests
  - Fix console.time → performance.now() + custom logger
  - Copy request headers in fallback response
  - Improve bulkhead error message
  - Consistent await in serializer
  - Fix double type cast in errorHandler

## 0.2.0-beta.1

### Minor Changes

- feat: `createMethodFilterInterceptor` (ADR-014) — per-service/per-method routing

### Patch Changes

- refactor!: production-ready default chain with resilience patterns (`errorHandler` -> `timeout` -> `bulkhead` -> `circuitBreaker` -> `retry` -> `fallback` -> `validation` -> `serializer`)
- refactor: retry switched to cockatiel (exponential backoff)
- refactor: remove domain-specific interceptors (`redact`, `addToken`, `validation` -> `@connectrpc/validate`)
- refactor: remove 30 biome-ignore directives, replace `any` with explicit types
- chore: clean up package dependencies

## 0.2.0-alpha.2

Initial alpha release.
