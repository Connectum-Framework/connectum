# @connectum/testing

## 1.4.0

### Patch Changes

- Updated dependencies [[`fa0d9cb`](https://github.com/Connectum-Framework/connectum/commit/fa0d9cb60d506ed3ea04e97cd90093bb8aa87d7a), [`3dd6f2f`](https://github.com/Connectum-Framework/connectum/commit/3dd6f2f078582f0735b0f3655146a05c01417e5f)]:
  - @connectum/core@1.4.0
  - @connectum/test-fixtures@1.4.0

## 1.3.0

### Minor Changes

- [#480](https://github.com/Connectum-Framework/connectum/pull/480) [`69f5fda`](https://github.com/Connectum-Framework/connectum/commit/69f5fdac2cbce8927079c6494de5eac04db5e3c4) Thanks [@intech](https://github.com/intech)! - docs: leaving a `for await` loop over a streaming response with `break` now ends the call, on `server.localClient()` and over HTTP alike.
  
  With `@connectrpc/connect` 2.3.0 and later the response iterator of a server-streaming or bidirectional call has `return()` and `throw()`. A `break` (or a thrown error in the loop body) calls `return()`, which aborts the call's signal: the handler's `ctx.signal` aborts and its `finally` runs without any further abort by the caller and without `server.stop()`. Client-side interceptors see their response stream end without an error, since the caller chose to stop; only the handler sees the call as cancelled. Before, a `break` left the handler parked at its last `yield` until the call was ended some other way.
  
  `createLocalTransport()`, `Server.localClient()` and the cancellation notes in their documentation now describe this. Handlers that relied on a stream surviving the caller leaving the loop must keep the caller reading, or move the work out of the stream handler. `ctx.stream()` consumers get the same behaviour for the target call. No Connectum code path changed: the behaviour comes from the Connect client, so it applies on both transports by construction.
  
  The peer ranges of `@connectrpc/connect` and `@connectrpc/connect-node` in `@connectum/core` and `@connectum/testing` are raised from `^2.2.0` to `^2.3.0`, which `createServer()` enforces at start-up. Two further 2.3.0 behaviours are visible: a client-side response wrapper parked at `yield` is resumed when the call is aborted, and on a kept-alive HTTP/1 connection a call rejected by `requestGate` has up to 256 KiB of its unread body discarded by the transport (the handler still never parses it).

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

- [#281](https://github.com/Connectum-Framework/connectum/pull/281) [`0162e26`](https://github.com/Connectum-Framework/connectum/commit/0162e268a58f0262910bd000e8ff4ff2dc4d34c6) Thanks [@intech](https://github.com/intech)! - feat(core): server-level `requestGate` and `readMaxBytes` in `createServer()`
  
  - **`requestGate`** is Connect's gate, set as a server-wide default. It receives the call's `HandlerContext` after the headers arrive and before any request message is received, decompressed or parsed. Throw a `ConnectError` to reject the call without reading the body.
  - **`readMaxBytes`** is a server-wide per-message read limit. A larger message ends with `ResourceExhausted` before the handler runs.
  - **Both are opt-in and unset by default.** Servers that do not set them behave exactly as before.
  - **Identical on both transports.** Both options apply the same way over HTTP and in-process: `server.localClient()`, `createLocalTransport()`, and `ctx.call` / `ctx.stream` to a local service.
    - There is no in-process exemption. An internal `ctx.call` carries only the headers you forward with `propagateHeaders` or `outgoingInterceptors`.
  - **Service values override.** A service's own `requestGate` or `readMaxBytes` in `ServiceOptions` replaces the server default for that service. They are not composed, and the server value is not a ceiling.
  - **Gate errors bypass `errorHandler`.** A gate runs before the server interceptors. A thrown `ConnectError` reaches the client as thrown, so give it a client-safe message. Anything else is replaced by Connect with `internal error` (`Code.Internal`); its text never reaches the client.
  - **Invalid values fail fast.** `createServer()` throws a `RangeError` naming the option when `readMaxBytes` is not an integer from 1 to 4294967295 (`0`, negatives, fractions, `NaN`, `Infinity`), and a `TypeError` for a non-number `readMaxBytes` or a non-function `requestGate`. Left to Connect, `NaN` would silently disable the limit.
  - **No server-side telemetry for rejections.** A rejected call produces no server span, metric or log entry. Wrap the gate yourself to audit rejections.
  - **What the gate covers.** Every RPC on the router is gated, including gRPC Health and Reflection. HTTP endpoints served by protocol HTTP handlers, such as `/healthz`, are not.
  - **Cancellation is cooperative.** `context.signal` aborts on the call's deadline, on client cancellation, and when `server.stop()` begins, on both transports.
  - **Security fix.** HTTP requests now have a forged `connectum-internal-transport` header deleted before Connect builds the request. Previously it was removed only by an interceptor, which runs after a gate. Any gate, server-level or per-service, could therefore observe a forged in-process marker.
  - **`@connectum/testing`:**
    - `transportParityTest()` accepts `requestGate` and `readMaxBytes` and applies them to both servers.
    - `defaultCompare` treats one documented difference as equal: a `readMaxBytes` diagnostic text that includes the observed size on one transport and omits it on the other, for the same configured limit.

- [#397](https://github.com/Connectum-Framework/connectum/pull/397) [`7d52603`](https://github.com/Connectum-Framework/connectum/commit/7d526034596de36a5ae510143df07ffa74fea187) Thanks [@intech](https://github.com/intech)! - fix: the descriptor mocks of `@connectum/test-fixtures` (re-exported by `@connectum/testing`) now follow the rules of protobuf-es, so a test that passes against a mock no longer fails against a compiled descriptor for avoidable reasons.
  
  - `createMockDescMessage` lists its fields and oneof groups in `members` (standalone fields in declaration order, then oneof groups), and its fields report implicit presence and no declared default. `create(mock)` therefore zero-initialises the declared fields and sets each oneof group to `{ case: undefined }`.
  - The name of a mock field (`fields[].name`, and the first parameter of `createMockDescField`) is the proto name: `localName` and `jsonName` are derived from it (`user_id` gives `userId`), and a `localName` that collides with `constructor`, `toString`, `toJSON` or `valueOf` gets a `$` suffix. CamelCase names are unchanged.
  - Automatic field numbers continue from the highest number used so far (`max + 1`). An explicit number that repeats another field's number makes the factory throw an `Error`, as `protoc` rejects such a message.
  - `createMockDescMethod` and `createFakeMethod` escape reserved RPC names in `localName` (`ToString` gives `toString$`).
  - `createMockNextSlow` returns a copy of the configured `message` on every call, like `createMockNext`.
  - `createMockRequest` keeps the placeholder origin `http://localhost`; its documentation now says that a real in-process request carries `https://in-memory/…` and that `url` should be passed explicitly when the code under test depends on the origin.
  
  Limits that stay: a mock oneof group has no fields (`fields: []`) and the declared fields are not attached to it, and a custom `json_name` option cannot be expressed.
  
  **BREAKING** for tests that use these mocks (shipped as minor on purpose: the `@connectum/*` packages are one fixed version group, so a major here would release every package as 2.0.0):
  
  - `create(mock)` returns the zeroed fields instead of only `{ $typeName }`; an assertion such as `deepStrictEqual(create(mock), { $typeName: "..." })` must list the zero values.
  - A snake_case field name now yields a camelCase `localName` (`user_id` -> `userId`); read it, and the key in `desc.field`, by the camelCase name.
  - Declaring the same field number twice throws; automatic numbers after an explicit number change (`[{ name: "a", fieldNumber: 5 }, { name: "b" }]` numbers `b` as 6, not 2).
  - A reserved RPC name is looked up as `toString$`, not `toString`.
  - `createMockNextSlow` responses are shallow copies: a test that mutated a returned `message` and expected the configured object, or the next response, to change no longer sees that; change the configured object (or pass a new `message`) instead.
  
  **Migration.** Replace strict comparisons with `{ $typeName }` by the full zeroed shape, or compare the fields you set. Rename snake_case lookups to camelCase. Give every field a distinct number, or drop the explicit numbers. Pass an explicit `url` to `createMockRequest` when the origin matters.

- [#407](https://github.com/Connectum-Framework/connectum/pull/407) [`7d9e22f`](https://github.com/Connectum-Framework/connectum/commit/7d9e22fd682bf144214baa3fe0e0adf2560599be) Thanks [@intech](https://github.com/intech)! - fix: the descriptor mocks of `@connectum/test-fixtures` (re-exported by `@connectum/testing`) match a compiled descriptor in three more places, so `toBinary`, `isFieldSet`, `equals` and `clone` of `@bufbuild/protobuf` accept a mock message instead of throwing `TypeError`.
  
  - `createMockDescMessage` links each field it builds to the message through `parent`, as a compiled descriptor does. The message itself keeps `parent` `undefined`. A field made by `createMockDescField` alone and a method made by `createMockDescMethod` keep `parent` `undefined`; use `createFakeMethod(service, name)` for a method attached to a service.
  - A field created with `isSensitive: true` carries a real `google.protobuf.FieldOptions` message with `debugRedact: true` in `proto.options`, not the plain object `{ debug_redact: true }`.
  - The `file` of a mock message reports `edition` `Edition.EDITION_PROTO3` and a `proto` of `{ syntax: "proto3", edition: Edition.EDITION_UNKNOWN }`, as a compiled proto3 file does.
  - `useSensitiveRedaction` of `createMockDescMethod` is marked `@deprecated` and keeps its behaviour: `MethodOptions` has no such property, so the marker is fixture-only and nothing in Connectum reads it.
  
  **BREAKING** for tests that use these mocks (shipped as minor on purpose: the `@connectum/*` packages are one fixed version group, so a major here would release every package as 2.0.0):
  
  - `JSON.stringify` of a mock message that has fields throws `TypeError` (the `parent` link is circular), as it does for a compiled descriptor.
  - Code that read `field.proto.options.debug_redact` must read `debugRedact`.
  - `file.proto.edition` is the number `Edition.EDITION_UNKNOWN` (0) and `file.proto.syntax` is `"proto3"`; it was the string `"EDITION_PROTO3"`. `file.edition` is now `Edition.EDITION_PROTO3` (999).
  
  **Migration.** Serialise `typeName` and the field names instead of the descriptor object. Read `proto.options.debugRedact` of a sensitive field. Read the edition from `file.edition`.

- [#663](https://github.com/Connectum-Framework/connectum/pull/663) [`6975bc1`](https://github.com/Connectum-Framework/connectum/commit/6975bc10f561c73c6de4666f5af6d85c634c2a95) Thanks [@intech](https://github.com/intech)! - feat: `transportParityTest` takes an opt-in `telemetry: { shutdownProvider }` option, and `withTelemetry({ shutdownProvider }, body)` does the same around any test body. Both reset the `@connectum/otel` provider, register fresh span and metric collectors as the OpenTelemetry providers, and unregister them afterwards, also when the scenario throws. Before, a parity test that only registered its collector saw spans in the first test of a process and none in later ones, because `@connectum/otel` keeps the tracer of the first registered provider; two empty results then compared as equal and the test passed. Without the option the driver behaves as before. `shutdownProvider` is passed in, so `@connectum/testing` still does not depend on `@connectum/otel`.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - fix: `InMemoryMetricCollector.flush()` returns only what was recorded since the previous `flush()` (or since the collector was created or `reset()`), not the data of all earlier flushes plus the new data. A counter incremented between two flushes used to show up as one entry per flush under the same name, so `find(m => m.name === "hits")` returned the stale first entry; it now sees the current value, and a flush with nothing recorded in between returns `[]`. `flush()` after `dispose()` now throws `InMemoryMetricCollector: flush() called after dispose()` instead of returning the old entries, and `dispose()` can be called more than once. Code that read earlier exports from a later `flush()` must keep the earlier results itself.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - feat: `createMockContext` takes `method` and `signal`. `method: "pkg.v1.Service/Method"` (the key format of `ctx.call`) chooses the method the handler under test sees as `ctx.service`, `ctx.method` and `ctx.url`; before, the context always described the first method of the first service of the catalog, so a handler of the second service read another service's method. An unknown service or method, or a malformed value, throws a `TypeError` that names `options.method`. `signal` is the inbound request's abort signal: `ctx.signal` aborts when it does and the abort cascades into the outgoing calls of the handler. Without the new options nothing changes: the context still describes the first method of the first service, which is correct only for a catalog of a single method.

- [`227853a`](https://github.com/Connectum-Framework/connectum/commit/227853a27854766f417913efbd33072bfcc4ae47) Thanks [@intech](https://github.com/intech)! - feat: `transportParityTest` (`@connectum/testing/parity`) accepts `catalog` and `remoteResolver`, which both servers of a run receive as `createServer({ catalog, remoteResolver })` would. A scenario can now compare handlers that call other services with `ctx.call` and `ctx.stream` over HTTP/2 and over the in-process transport, on the `serviceCatalog` that `protoc-gen-connectum-catalog` generates. Tests that do not pass the options build the same servers as before.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - fix: `createTestServer()` and `withTestServer()` listen on `127.0.0.1` by default instead of all interfaces (`0.0.0.0`), and `CreateTestServerOptions` gets a `host` option. The test server has no authentication and its client runs in the same process, so it was reachable from the network for the duration of a test run for no reason. `baseUrl` is unchanged for the default (`http://localhost:<port>`); with `host` it points at the address that was bound (`0.0.0.0` and `::` are reached as `localhost`). **Behaviour change:** a test that reaches the test server from another container or host has to ask for it with `host: "0.0.0.0"`. A `host` that is not a non-empty string throws a `TypeError` naming the option. The `LISTEN` environment variable no longer moves the test server, because the helper always passes a host. An IPv6 literal other than `::` (such as `::1`) is not usable on Node.js, see the JSDoc of `host`.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - feat: `CreateTestServerOptions` gets `shutdown: { timeout }`, the longest wait in milliseconds that `close()` gives to calls still in flight. A unary handler that does not observe `ctx.signal` kept `close()` waiting for the server's default of 30 s (logging `Shutdown timeout (30000ms) exceeded`), and the helper had no way to shorten it; a test with such a handler can now set a short timeout, and the unfinished call fails on the client when it expires. Without the option nothing changes. The value is validated by `createServer()` (an integer from 0); any other key of `shutdown` throws a `TypeError` naming it, because only `timeout` is offered.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - fix: `CreateTestServerOptions` is typed with the element types of `createServer()`: `services` is `readonly ServiceDefinition[]`, `interceptors` is `readonly Interceptor[]` and `protocols` is `readonly ProtocolRegistration[]`, where they were all `unknown[]`. A string, a number or `null` among the services (or a value of another type among the interceptors and protocols) is now a compile error, and in untyped code `createTestServer()` and `withTestServer()` reject it before anything starts with a `TypeError` that names the option and the index of the element, for example `createTestServer: services[0] must be a service definition returned by defineService() or defineLazyService(), got the string "not-a-service".`; before, a bad service failed from the middle of `createServer()` (`definition.register is not a function`), and a bad interceptor was accepted and a server started anyway. Code that passed `unknown[]` typed lists has to type them; valid values behave as before. See the migration notes for `@connectum/testing`.

### Patch Changes

- [#669](https://github.com/Connectum-Framework/connectum/pull/669) [`7d127f2`](https://github.com/Connectum-Framework/connectum/commit/7d127f2bed57204300e9680e76b7bd98fcaa3703) Thanks [@intech](https://github.com/intech)! - feat(core): `createServer()` writes one warning through the server logger when `readMaxBytes` is not set. Without it incoming messages are limited only by the transport's cap of 4294967295 bytes (about 4 GiB), and an authentication interceptor runs after the message has been received, so one oversized request can exhaust memory. The default is unchanged. Set `readMaxBytes` to the largest message your services accept to remove the warning (any valid value counts, including 4294967295), or pass a `logger` that drops it. The test servers of `@connectum/testing` (`createTestServer`, `createMockContext` and the parity harness) run with the same transport cap set explicitly, so they do not print the warning.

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

- [#309](https://github.com/Connectum-Framework/connectum/pull/309) [`5f61717`](https://github.com/Connectum-Framework/connectum/commit/5f617172b1074544282eaf9ed9b1287bc8928b20) Thanks [@intech](https://github.com/intech)! - fix: cancelling a streaming call now finishes the handler's output stream on every transport and runtime
  
  - A streaming handler parked at `yield` only unwinds when something pulls its generator again. Over `server.localClient()` / `createLocalTransport()` nothing pulls once the client stops reading, so the handler kept an aborted `ctx.signal` but never reached its `finally`: cursors, subscriptions and handles opened before the `yield` leaked. Over HTTP/2 the server pumps the generator into the socket, but whether a cancelled call is noticed there depends on the runtime: on Node 26.10.0 and under Bun the handler stayed parked as well. Both paths now finish the handler's output iterator when the call's signal aborts (client `AbortSignal`, deadline, `server.stop()`); an abort that arrives while the handler is inside an `await` finishes it right after that step, never concurrently.
  - Leaving a `for await` loop with `break` is still not a cancellation on either transport: the handler keeps running until the call is aborted or the server stops.
  - `@connectum/testing`: two parity scenarios (abort, and break followed by abort) compare what the handler observes on both transports, not only what the client sees.

- [#651](https://github.com/Connectum-Framework/connectum/pull/651) [`70b91ca`](https://github.com/Connectum-Framework/connectum/commit/70b91caeffef5753cef81dccd1bfe2fdd7b50a93) Thanks [@intech](https://github.com/intech)! - fix: every package manifest now carries `homepage` (the package page on https://connectum.dev), `bugs.url` (the repository issue tracker) and one `repository` form (`git+https://github.com/Connectum-Framework/connectum.git` plus the package `directory`). Before, none of the 15 packages declared `homepage` or `bugs`, so the npm package page had no documentation or issue links and `npm docs` / `npm bugs` had nothing to open; the four events adapters also wrote `repository.url` without the `git+` prefix. The release gate now fails if any installed package differs from this form.

- [#645](https://github.com/Connectum-Framework/connectum/pull/645) [`f6ff561`](https://github.com/Connectum-Framework/connectum/commit/f6ff561fef0212455bb0a604d4ef3167a1a56dc2) Thanks [@intech](https://github.com/intech)! - fix: `@opentelemetry/api` is declared as `>=1.9.0 <1.10.0` instead of `^1.9.0`. Every OpenTelemetry SDK 2.x package these packages depend on declares the peer range `<1.10.0`, so an install without a lockfile (the one an application has) resolved the api package to 1.10.0 and reported an unmet peer; the repository's own lockfile pinned 1.9.1 and hid it. The api package stays on 1.9.x until the SDK packages accept 1.10.

- [#310](https://github.com/Connectum-Framework/connectum/pull/310) [`fd8f5ea`](https://github.com/Connectum-Framework/connectum/commit/fd8f5eaa2f5bce151f49953e91b9b8a1b14d03d0) Thanks [@intech](https://github.com/intech)! - `@connectum/otel`: the OTLP/HTTP exporters no longer fail when no collector endpoint is configured.
  
  With `OTEL_TRACES_EXPORTER=otlp/http` (or the metrics/logs equivalents) and no `OTEL_EXPORTER_OTLP_ENDPOINT`, creating the provider used to throw `Could not parse user-provided export URL: 'undefined/v1/traces'`. The exporter now falls back to its default, `http://localhost:4318/v1/<signal>`; an empty `OTEL_EXPORTER_OTLP_ENDPOINT` counts as not set. A malformed endpoint still fails at construction.
  
  The documented OpenTelemetry environment contract is now honoured:
  
  - `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER` and `OTEL_LOGS_EXPORTER` accept the standard value `otlp`. The transport follows `OTEL_EXPORTER_OTLP_<SIGNAL>_PROTOCOL`, then `OTEL_EXPORTER_OTLP_PROTOCOL` (`grpc`, `http/protobuf`, `http/json`). `http/protobuf`, which is also the default when neither is set, sends protobuf-encoded OTLP/HTTP (`Content-Type: application/x-protobuf`) as the OpenTelemetry specification defines; `http/json` sends JSON. `otlp/http` (JSON, unchanged), the new `otlp/http-protobuf` and `otlp/grpc` are explicit and ignore the protocol variables. The package gains the three `@opentelemetry/exporter-*-otlp-proto` dependencies.
  - `OTEL_EXPORTER_OTLP_<TRACES|METRICS|LOGS>_ENDPOINT` is used as given and now takes precedence over `OTEL_EXPORTER_OTLP_ENDPOINT` for OTLP/HTTP exporters; previously the base endpoint silently won when both were set.
  
  `ExporterType` gains `OTLP_HTTP_PROTOBUF` (`"otlp/http-protobuf"`), so `settings` overrides can select the binary encoding too.
  
  `@connectum/testing`: `InMemoryMetricCollector` names its aggregation temporality (`AggregationTemporality.DELTA`) instead of the bare `0`, and the comment that called it CUMULATIVE is corrected. Behaviour is unchanged.

- [#278](https://github.com/Connectum-Framework/connectum/pull/278) [`f4dc088`](https://github.com/Connectum-Framework/connectum/commit/f4dc0888255c9c9cf1c2e9bba2b18a7341bcf95d) Thanks [@intech](https://github.com/intech)! - feat(otel): export the `OtelProvider` type returned by `getProvider()`
  
  - `@connectum/otel`: `getProvider()` returned a type the package did not
    export, so callers could not name it to store or pass the provider on. It is
    now exported (from the root entry and from `@connectum/otel/provider`) as an
    interface — `tracer`, `meter`, `logger` and `shutdown()` — with no public
    constructor: the package still keeps exactly one provider per process.
    `provider.shutdown()` does not reset that instance; `shutdownProvider()` does.
  - `@connectum/testing`: the `InMemorySpanCollector` docs named a
    `registerGlobal` method that does not exist. They now describe the real way to
    make the collector global: `trace.setGlobalTracerProvider(collector.provider)`,
    then `trace.disable()` before `dispose()`.
  - `@connectum/healthcheck`: the `ServingStatus` docs list the enum values of the
    gRPC Health Checking Protocol it re-exports.

- [#325](https://github.com/Connectum-Framework/connectum/pull/325) [`3591014`](https://github.com/Connectum-Framework/connectum/commit/35910149aa614a388cfadbb11968b3deb57aad13) Thanks [@intech](https://github.com/intech)! - docs: the package READMEs are short entry points (install, a runnable start, constraints, links) and the long reference tables now live on the documentation site and in the API reference. The facts that exist only in a README stay there: the cancellation migration notes of `@connectum/interceptors`, the request initializer migration of `@connectum/protoc-gen-catalog`, the dependency injection and testing section of `@connectum/events`, the verified RabbitMQ and Kafka broker lines and the integration-suite instructions of the AMQP and Kafka adapters. Examples in the READMEs of eight packages and the Quickstart are executed against the packed packages by `pnpm docs:check`. JSDoc of a few exports was corrected to match the code; no runtime behavior changes.

- [#277](https://github.com/Connectum-Framework/connectum/pull/277) [`90a5a5f`](https://github.com/Connectum-Framework/connectum/commit/90a5a5fcddb895b8ca2b5a922ea5ca54bdad6ba5) Thanks [@intech](https://github.com/intech)! - Require `@bufbuild/protobuf`, `@bufbuild/protoc-gen-es` and `@bufbuild/protoplugin` `^2.16.0` and `@connectrpc/connect` / `@connectrpc/connect-node` `^2.2.0`. Generate your code with `protoc-gen-es` 2.16 and keep one `@bufbuild/protobuf` version in your project. When an application pins an older `@bufbuild/protobuf` than the one Connectum resolves, two copies get installed, and message and service types generated against one copy no longer match the other.

- [#292](https://github.com/Connectum-Framework/connectum/pull/292) [`b555978`](https://github.com/Connectum-Framework/connectum/commit/b5559789145656d823b9277f0406e51a14c6251a) Thanks [@intech](https://github.com/intech)! - Each package now evaluates its modules once, whichever subpath you import.
  
  These packages were built with one bundle per subpath, and every bundle carried its own copy of the modules it used. In `@connectum/otel` that meant one provider singleton per subpath: `getProvider()` from `@connectum/otel` and from `@connectum/otel/provider` returned different providers, and the second one's global registration failed with `Attempted duplicate registration of API: trace`, so a tracer or meter taken through a subpath belonged to a provider OpenTelemetry was not using. Likewise `ServerState` from `@connectum/core` and `@connectum/core/types` were two objects, and collectors created by `@connectum/testing/parity` were not `instanceof` the classes exported by `@connectum/testing`.
  
  The builds now share modules between subpaths, so every subpath hands out the same provider, classes and functions. The `exports` maps are unchanged; `dist` gains shared chunk files.

- [#650](https://github.com/Connectum-Framework/connectum/pull/650) [`fea6bbb`](https://github.com/Connectum-Framework/connectum/commit/fea6bbbba5d66bfc12d7a4df31d14c1f925e6eab) Thanks [@intech](https://github.com/intech)! - feat: `createMockDescField` and `createMockDescMessage` throw a `TypeError` naming the field, the value and the valid names when a field `type` is not a protobuf scalar type name (`"strng"`, `"message"`, `"enum"`, `"toString"`); before, such a field was silently built as `string`. `type` is typed as the new `MockScalarType` union (the fifteen scalar names, also re-exported by `@connectum/testing`), so a `string` variable needs a narrowing or a cast. An omitted `type` is still a `string` field.

- [#417](https://github.com/Connectum-Framework/connectum/pull/417) [`93b125f`](https://github.com/Connectum-Framework/connectum/commit/93b125fe672a49219ce20491fdfde41cf09f4f32) Thanks [@intech](https://github.com/intech)! - fix: `assertConnectError`, re-exported from `@connectum/test-fixtures`, gives the same verdict when the same `RegExp` object with the `g` or `y` flag is passed more than once (the second assertion against a matching message used to fail).

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - docs: the JSDoc of `InMemorySpanCollector`, `InMemoryMetricCollector` and `transportParityTest` now says what a scenario needs to collect the telemetry of `@connectum/otel` interceptors. Run with `OTEL_TRACES_EXPORTER=none` and `OTEL_METRICS_EXPORTER=none` (with the default exporters `@connectum/otel` records into providers of its own), and call `shutdownProvider()` at the start of every scenario (`@connectum/otel` keeps the tracer of the first registered provider, so later scenarios record nothing). Without them both legs record nothing and the comparison of two empty results passes. A parity test in `@connectum/otel` runs three scenarios in a row on this recipe and pins that each records its own spans and metrics.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - fix: an exception thrown by a `mockService` implementation that is not a `ConnectError` (a `TypeError` from a typo in the mock, a rejected promise, a thrown string) no longer reaches the caller of `ctx.call` / `ctx.stream` / the mock transport as the anonymous `[internal] internal error` with no `cause`. It now arrives as a `ConnectError` with code `Internal`, the exception's own message and the exception itself as `cause`; this holds for unary, client-streaming, server-streaming and bidirectional mocks, and a failure in the middle of a stream is reported after the items that were already delivered. A `ConnectError` thrown by the mock still answers unchanged.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - fix: `defaultCompare` of `transportParityTest` no longer fails on the call-duration histograms (`rpc.server.call.duration`, `rpc.client.call.duration`) that a scenario reports as `metrics: await ctx.metrics.flush()`. The recorded time differs between the HTTP/2 and the in-process leg for identical behaviour, so a histogram measured in a unit of time is now compared by its observation count and attributes instead of its sum, minimum, maximum and buckets. Name, description, unit, type and attributes, and the values of every other metric (request and response sizes, counters, gauges), are still compared literally.

- [#648](https://github.com/Connectum-Framework/connectum/pull/648) [`7d8b600`](https://github.com/Connectum-Framework/connectum/commit/7d8b6007ba542dc02a0b8d4821d24d179e4ae6ca) Thanks [@intech](https://github.com/intech)! - fix: `defaultCompare` of `transportParityTest` no longer fails a scenario that reports response headers, trailers or `ConnectError.metadata` exactly as the client sees them. The HTTP/2 and in-process legs carry different protocol headers for identical behaviour (`content-type`, `content-length`, `date`, `grpc-encoding`, `grpc-status`, `grpc-message`); `content-type`, `content-length`, `content-encoding`, `accept-encoding`, `date`, `te` and the `grpc-*` and `connect-*` name families are now left out on both sides before comparing, and every other entry is still compared literally. A scenario that must compare a protocol header passes its own `compare`.
- Updated dependencies [[`f9f5b94`](https://github.com/Connectum-Framework/connectum/commit/f9f5b94d5a75b334ae71d7ab48d05801c2040afb), [`69f5fda`](https://github.com/Connectum-Framework/connectum/commit/69f5fdac2cbce8927079c6494de5eac04db5e3c4), [`3b8d3e0`](https://github.com/Connectum-Framework/connectum/commit/3b8d3e06ebd729ec53e5bcad396743be73d7ef0a), [`1a3b49b`](https://github.com/Connectum-Framework/connectum/commit/1a3b49b51cd99deba325db946e2b241d51cf9c1d), [`e279cbd`](https://github.com/Connectum-Framework/connectum/commit/e279cbd09fe4a064a00370f62f6b78c2d947182d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`4b2672c`](https://github.com/Connectum-Framework/connectum/commit/4b2672cbee5d98d4624fb04344b795c44e50824c), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`6fbc917`](https://github.com/Connectum-Framework/connectum/commit/6fbc9178534aa82cd39b9a3594b5db2e1ede09c2), [`e30e2d2`](https://github.com/Connectum-Framework/connectum/commit/e30e2d2959879da7b2c6e8244eca27ae8408869d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`0013708`](https://github.com/Connectum-Framework/connectum/commit/0013708d2b9b6872f08d9bb6acdfb4abf71bd8bb), [`0013708`](https://github.com/Connectum-Framework/connectum/commit/0013708d2b9b6872f08d9bb6acdfb4abf71bd8bb), [`0305b23`](https://github.com/Connectum-Framework/connectum/commit/0305b237899dd1b2e12adbb5adaee88835e65e9b), [`6fbc917`](https://github.com/Connectum-Framework/connectum/commit/6fbc9178534aa82cd39b9a3594b5db2e1ede09c2), [`7d9e22f`](https://github.com/Connectum-Framework/connectum/commit/7d9e22fd682bf144214baa3fe0e0adf2560599be), [`e30e2d2`](https://github.com/Connectum-Framework/connectum/commit/e30e2d2959879da7b2c6e8244eca27ae8408869d), [`43394b3`](https://github.com/Connectum-Framework/connectum/commit/43394b382f3d8837b9921b74fad904b618119453), [`e30e2d2`](https://github.com/Connectum-Framework/connectum/commit/e30e2d2959879da7b2c6e8244eca27ae8408869d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`2e4eecb`](https://github.com/Connectum-Framework/connectum/commit/2e4eecbc830d13319f1a266710c78ce3fdba499d), [`ef74e53`](https://github.com/Connectum-Framework/connectum/commit/ef74e53284f183fe95492d23877a3f7adc27514d), [`0678eb9`](https://github.com/Connectum-Framework/connectum/commit/0678eb9a395794b7ab3c405562f902c0cff2c03a), [`f15f8f4`](https://github.com/Connectum-Framework/connectum/commit/f15f8f4131349a6134d36272fd4ea346f147bb9b), [`2e4eecb`](https://github.com/Connectum-Framework/connectum/commit/2e4eecbc830d13319f1a266710c78ce3fdba499d), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`6fbc917`](https://github.com/Connectum-Framework/connectum/commit/6fbc9178534aa82cd39b9a3594b5db2e1ede09c2), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`94cc0cc`](https://github.com/Connectum-Framework/connectum/commit/94cc0ccceb1b3c8690f79414e130a361a7bc47ea), [`7d127f2`](https://github.com/Connectum-Framework/connectum/commit/7d127f2bed57204300e9680e76b7bd98fcaa3703), [`6fbc917`](https://github.com/Connectum-Framework/connectum/commit/6fbc9178534aa82cd39b9a3594b5db2e1ede09c2), [`7d127f2`](https://github.com/Connectum-Framework/connectum/commit/7d127f2bed57204300e9680e76b7bd98fcaa3703), [`fa01ffe`](https://github.com/Connectum-Framework/connectum/commit/fa01ffe714dc2c30128529d9d31cf9c0d52c2996), [`10a3e58`](https://github.com/Connectum-Framework/connectum/commit/10a3e584a1f8c6c80d96c533d88dc02300805289), [`93b125f`](https://github.com/Connectum-Framework/connectum/commit/93b125fe672a49219ce20491fdfde41cf09f4f32), [`01b222c`](https://github.com/Connectum-Framework/connectum/commit/01b222cb8997807e2d5d5dd6676225050427a62f), [`0162e26`](https://github.com/Connectum-Framework/connectum/commit/0162e268a58f0262910bd000e8ff4ff2dc4d34c6), [`5f61717`](https://github.com/Connectum-Framework/connectum/commit/5f617172b1074544282eaf9ed9b1287bc8928b20), [`70b91ca`](https://github.com/Connectum-Framework/connectum/commit/70b91caeffef5753cef81dccd1bfe2fdd7b50a93), [`3591014`](https://github.com/Connectum-Framework/connectum/commit/35910149aa614a388cfadbb11968b3deb57aad13), [`36ce828`](https://github.com/Connectum-Framework/connectum/commit/36ce828cd36d84285e657b843b65ddbf28111107), [`90a5a5f`](https://github.com/Connectum-Framework/connectum/commit/90a5a5fcddb895b8ca2b5a922ea5ca54bdad6ba5), [`0cc15bb`](https://github.com/Connectum-Framework/connectum/commit/0cc15bb38fe23d8e9ac1a4b669b97c0b496d5e76), [`bc770be`](https://github.com/Connectum-Framework/connectum/commit/bc770bee1669e91804f6115b5dfe2e254f129760), [`695bce3`](https://github.com/Connectum-Framework/connectum/commit/695bce32a7d0e06a8ec9d2eafb904ce891d3d955), [`5f0038d`](https://github.com/Connectum-Framework/connectum/commit/5f0038d267cf6b1b6d058e9b7cc8dd275a18080e), [`7f5317a`](https://github.com/Connectum-Framework/connectum/commit/7f5317a80c262048acefbb3eb3562704b4c95d3d), [`0162e26`](https://github.com/Connectum-Framework/connectum/commit/0162e268a58f0262910bd000e8ff4ff2dc4d34c6), [`f1a67a6`](https://github.com/Connectum-Framework/connectum/commit/f1a67a6b6babed644e671a24b20cc04bc5ee810f), [`8ae4fca`](https://github.com/Connectum-Framework/connectum/commit/8ae4fca7c095b8fca74c41c4cb9e93f7695c893e), [`8f82559`](https://github.com/Connectum-Framework/connectum/commit/8f825599513ecff3c34d51965c46aab597e7be38), [`b555978`](https://github.com/Connectum-Framework/connectum/commit/b5559789145656d823b9277f0406e51a14c6251a), [`6f342ac`](https://github.com/Connectum-Framework/connectum/commit/6f342acfb59c296020435b779d7c8f7bd79acee6), [`93b125f`](https://github.com/Connectum-Framework/connectum/commit/93b125fe672a49219ce20491fdfde41cf09f4f32), [`fea6bbb`](https://github.com/Connectum-Framework/connectum/commit/fea6bbbba5d66bfc12d7a4df31d14c1f925e6eab), [`7d52603`](https://github.com/Connectum-Framework/connectum/commit/7d526034596de36a5ae510143df07ffa74fea187), [`7d9e22f`](https://github.com/Connectum-Framework/connectum/commit/7d9e22fd682bf144214baa3fe0e0adf2560599be), [`fea6bbb`](https://github.com/Connectum-Framework/connectum/commit/fea6bbbba5d66bfc12d7a4df31d14c1f925e6eab), [`fea6bbb`](https://github.com/Connectum-Framework/connectum/commit/fea6bbbba5d66bfc12d7a4df31d14c1f925e6eab), [`fea6bbb`](https://github.com/Connectum-Framework/connectum/commit/fea6bbbba5d66bfc12d7a4df31d14c1f925e6eab), [`93b125f`](https://github.com/Connectum-Framework/connectum/commit/93b125fe672a49219ce20491fdfde41cf09f4f32)]:
  - @connectum/core@1.3.0
  - @connectum/test-fixtures@1.3.0

## 1.2.0

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.2.0
  - @connectum/test-fixtures@1.2.0

## 1.1.0

### Patch Changes

- [#184](https://github.com/Connectum-Framework/connectum/pull/184) [`2e22eca`](https://github.com/Connectum-Framework/connectum/commit/2e22eca2425050a2eff4c9b741e3f7d3bbe176ae) Thanks [@intech](https://github.com/intech)! - Bump protobuf-es (`@bufbuild/protobuf`, `@bufbuild/protoc-gen-es`, `@bufbuild/protoplugin`) to 2.12.1. A workspace `overrides` entry pins `@bufbuild/protobuf` to a single version so transitive consumers (`@lambdalisue/connectrpc-grpcreflect`, `@bufbuild/protovalidate`) don't split `@connectrpc/connect`'s protobuf peer into two incompatible instances. Generated code is unchanged; published packages now declare `@bufbuild/protobuf` `^2.12.1`.

- Updated dependencies [[`4b0dccc`](https://github.com/Connectum-Framework/connectum/commit/4b0dccc5463220b1ee0ddf7983fb7a64108ebd39), [`2e22eca`](https://github.com/Connectum-Framework/connectum/commit/2e22eca2425050a2eff4c9b741e3f7d3bbe176ae)]:
  - @connectum/core@1.1.0
  - @connectum/test-fixtures@1.1.0

## 1.0.0

### Major Changes

- [#129](https://github.com/Connectum-Framework/connectum/pull/129) [`4cef99b`](https://github.com/Connectum-Framework/connectum/commit/4cef99b469f7399993319a436fa11fd4747ffd2f) Thanks [@intech](https://github.com/intech)! - chore: raise minimum supported Node.js to 22.13.0

  The `engines.node` requirement for all packages is raised from `>=20.0.0` to
  `>=22.13.0`. Node.js 20 reached end-of-life on 2026-04-30 and no longer receives
  security updates.

  Node.js 22 is the current LTS line. Consumers on Node.js 20 or earlier must
  upgrade to Node.js 22.13.0 or later. Packages continue to ship compiled
  JavaScript, so no build-step changes are required on the consumer side.

  Marked as a major change because raising the runtime floor is breaking for
  consumers on Node.js 20; it lands in the upcoming 1.0.0 baseline.

### Minor Changes

- [#24](https://github.com/Connectum-Framework/connectum/pull/24) [`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667) Thanks [@intech](https://github.com/intech)! - Migrate to compile-before-publish with tsup (ADR-001 revision).

  All packages now publish compiled .js + .d.ts + source maps instead of raw .ts source.
  Consumer Node.js requirement lowered from >=25.2.0 to >=18.0.0.

  REMOVED: `@connectum/core/register` — no longer needed, packages ship compiled JS.

- [#117](https://github.com/Connectum-Framework/connectum/pull/117) [`0f98dfa`](https://github.com/Connectum-Framework/connectum/commit/0f98dfa5f77c37fa995c4b63b7bd5c3f613f2d3e) Thanks [@intech](https://github.com/intech)! - Add in-process transport with automatic local/remote routing via service registry.

  **`@connectum/core`** — new public API for in-process service invocation:

  - `createLocalTransport(server, options?)` — ConnectRPC `Transport` bound to the server's router; supports client-side interceptors.
  - `server.client(service, options?)` — auto-routing client factory: in-process if `service` is registered on this server, else `options.fallback`, else fail-fast `ConnectError(unimplemented)`.
  - `server.localClient(service)` — low-level helper that always returns an in-process client.
  - `server.hasService(desc)` — synchronous service registry lookup by `desc.typeName`.

  The in-process transport runs the full server-side interceptor chain (validation, authorization, OpenTelemetry), supports unary and all streaming RPCs, propagates `Headers` and `AbortSignal`, and preserves 1-to-1 behavioural parity with the HTTP/gRPC transport. Strictly additive — no breaking changes.

  **`@connectum/testing`** — helpers for cross-transport testing:

  - `createLocalClient(server, service)` — concise client for unit and integration tests without binding ports.
  - `transportParityTest(name, scenario)` — driver that runs one declarative scenario against both `createGrpcTransport` and `createLocalTransport`, structurally diffs the observable outcome (response, headers, `ConnectError`, OTEL spans, metrics), and fails on any divergence.
  - In-memory OTEL `SpanExporter` and `MetricReader` collectors used by the parity driver.

  **`@connectum/otel`** — observability parity for the in-process path:

  - `connectum.transport` span attribute (`in-process` | `http`) on both CLIENT and SERVER spans.
  - `transport` metric label on `rpc.client.call.duration`, `rpc.server.call.duration` and the request and response size histograms (an earlier version of this entry named instruments `rpc.client.duration` and `rpc.server.duration` and an error counter; none of them was ever emitted).
  - W3C Trace Context (`traceparent` / `tracestate`) propagation through in-memory `Headers` so server spans are children of client spans on both transports.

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

- [#152](https://github.com/Connectum-Framework/connectum/pull/152) [`21deccd`](https://github.com/Connectum-Framework/connectum/commit/21deccda4e401b044c5886cd22fdc65a4aad6837) Thanks [@intech](https://github.com/intech)! - feat(testing): mock resolver + mock handler context for the service catalog

  - **`mockResolver(mocks)` / `mockService(service, impl)`** — a `RemoteResolver`
    that serves canned implementations in-process; every response is tagged with
    `x-connectum-mock: true` (`MOCK_RESPONSE_HEADER`) so tests can prove a call was
    mock-served. Returns `null` for unmocked services, so it composes with real
    resolvers.
  - **`createMockContext({ catalog, mocks, ... })`** — build a Connectum `Context`
    for unit-testing a handler's `ctx.call` / `ctx.stream` in isolation. It drives
    the SAME catalog dispatch path as a live request (resolver lookup, cascade,
    interceptors, error semantics), so there is no parallel mock path to drift
    from.

- [#41](https://github.com/Connectum-Framework/connectum/pull/41) [`fccee26`](https://github.com/Connectum-Framework/connectum/commit/fccee264ec7ed685348a7590057ec8316f21ef1a) Thanks [@intech](https://github.com/intech)! - Implement @connectum/testing utilities package with 13 factory functions for ConnectRPC testing.

  **Phase 1 (P0)**: `createMockRequest`, `createMockNext`, `createMockNextError`, `createMockNextSlow`, `assertConnectError`
  **Phase 2 (P1)**: `createMockDescMessage`, `createMockDescField`, `createMockDescMethod`, `createMockStream`, `createFakeService`, `createFakeMethod`
  **Phase 3 (P2)**: `createTestServer`, `withTestServer`

  Eliminates 135+ test boilerplate duplicates across interceptors, auth, otel, and core packages. All migrated packages now use shared testing utilities instead of inline mock objects.

### Patch Changes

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

- [#156](https://github.com/Connectum-Framework/connectum/pull/156) [`ce69056`](https://github.com/Connectum-Framework/connectum/commit/ce6905671cf15b14f65e57f3f533e13249967cc4) Thanks [@intech](https://github.com/intech)! - fix: make `@connectum/testing/parity` importable by preserving the `node:` protocol prefix

  tsup strips the `node:` prefix from builtin imports by default (`removeNodeProtocol: true`). For `node:test` that is fatal — the unprefixed `test` has no bare builtin equivalent, so the published `dist/parity.js` shipped `import { test } from "test"` and threw `Cannot find package 'test'` in every consumer of the `./parity` subpath. Setting `removeNodeProtocol: false` keeps `node:test` (and other builtins) intact; the consumer floor is Node >=22.13 where the prefix is required for `node:test` and supported for every builtin.

- [#93](https://github.com/Connectum-Framework/connectum/pull/93) [`5671e77`](https://github.com/Connectum-Framework/connectum/commit/5671e775a0bb86fc7e1ed2400304653553bf5b34) Thanks [@intech](https://github.com/intech)! - fix(testing): replace node:test mock with portable implementation

  Replaced `mock.fn()` from `node:test` with a portable `createMockFn()`
  implementation that works across Node.js, Bun, and bundler environments.
  The public API surface (`.mock.calls`, `.mock.callCount()`) is preserved.

  This unblocks Bun users from using `@connectum/testing` utilities.

- Updated dependencies [[`9313d14`](https://github.com/Connectum-Framework/connectum/commit/9313d1445aa22135ba04c0c1dd089f9123e1ab06), [`3cb0fcd`](https://github.com/Connectum-Framework/connectum/commit/3cb0fcd5139dd645856902b15b955b99caa59df2), [`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667), [`752f6f5`](https://github.com/Connectum-Framework/connectum/commit/752f6f565d5a555d340df68283e0de96ffb1adda), [`917dca7`](https://github.com/Connectum-Framework/connectum/commit/917dca78e2554299026efe6c66c487e2b97ed302), [`2ea8170`](https://github.com/Connectum-Framework/connectum/commit/2ea8170443a942a7c897e707595786c25c262180), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177), [`76eb476`](https://github.com/Connectum-Framework/connectum/commit/76eb476298b2bcbbf5cfbd8de682f9dfec9a248e), [`a839d37`](https://github.com/Connectum-Framework/connectum/commit/a839d3700e76a83e243f5a7154991c72add266b4), [`25992b4`](https://github.com/Connectum-Framework/connectum/commit/25992b4d8beaf6921b9497536cc758b5144d1a7c), [`ce69056`](https://github.com/Connectum-Framework/connectum/commit/ce6905671cf15b14f65e57f3f533e13249967cc4), [`66164ac`](https://github.com/Connectum-Framework/connectum/commit/66164acd3709fd1e1ec61ab12142b46e5dedb9bb), [`6201cf2`](https://github.com/Connectum-Framework/connectum/commit/6201cf2ea269e247d2a4366dff6387deec73e3d8), [`0f98dfa`](https://github.com/Connectum-Framework/connectum/commit/0f98dfa5f77c37fa995c4b63b7bd5c3f613f2d3e), [`4cef99b`](https://github.com/Connectum-Framework/connectum/commit/4cef99b469f7399993319a436fa11fd4747ffd2f), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177), [`21deccd`](https://github.com/Connectum-Framework/connectum/commit/21deccda4e401b044c5886cd22fdc65a4aad6837), [`0f98dfa`](https://github.com/Connectum-Framework/connectum/commit/0f98dfa5f77c37fa995c4b63b7bd5c3f613f2d3e), [`e3459f8`](https://github.com/Connectum-Framework/connectum/commit/e3459f8d1ed9324a84387c6d298d810803975f95)]:
  - @connectum/core@1.0.0
  - @connectum/test-fixtures@1.0.0

## 1.0.0-rc.11

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.11

## 1.0.0-rc.10

### Patch Changes

- [#93](https://github.com/Connectum-Framework/connectum/pull/93) [`5671e77`](https://github.com/Connectum-Framework/connectum/commit/5671e775a0bb86fc7e1ed2400304653553bf5b34) Thanks [@intech](https://github.com/intech)! - fix(testing): replace node:test mock with portable implementation

  Replaced `mock.fn()` from `node:test` with a portable `createMockFn()`
  implementation that works across Node.js, Bun, and bundler environments.
  The public API surface (`.mock.calls`, `.mock.callCount()`) is preserved.

  This unblocks Bun users from using `@connectum/testing` utilities.

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.10

## 1.0.0-rc.9

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.9

## 1.0.0-rc.8

### Patch Changes

- Updated dependencies [[`752f6f5`](https://github.com/Connectum-Framework/connectum/commit/752f6f565d5a555d340df68283e0de96ffb1adda)]:
  - @connectum/core@1.0.0-rc.8

## 1.0.0-rc.7

### Patch Changes

- Updated dependencies []:
  - @connectum/core@1.0.0-rc.7

## 1.0.0-rc.6

### Minor Changes

- [#41](https://github.com/Connectum-Framework/connectum/pull/41) [`fccee26`](https://github.com/Connectum-Framework/connectum/commit/fccee264ec7ed685348a7590057ec8316f21ef1a) Thanks [@intech](https://github.com/intech)! - Implement @connectum/testing utilities package with 13 factory functions for ConnectRPC testing.

  **Phase 1 (P0)**: `createMockRequest`, `createMockNext`, `createMockNextError`, `createMockNextSlow`, `assertConnectError`
  **Phase 2 (P1)**: `createMockDescMessage`, `createMockDescField`, `createMockDescMethod`, `createMockStream`, `createFakeService`, `createFakeMethod`
  **Phase 3 (P2)**: `createTestServer`, `withTestServer`

  Eliminates 135+ test boilerplate duplicates across interceptors, auth, otel, and core packages. All migrated packages now use shared testing utilities instead of inline mock objects.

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

- Updated dependencies [[`bb40d53`](https://github.com/Connectum-Framework/connectum/commit/bb40d5340dcc2a208eb69a34eb5e22f38068a667), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177), [`ac6f515`](https://github.com/Connectum-Framework/connectum/commit/ac6f515271bb25f7dfb18ac5de59dade5cebe177)]:
  - @connectum/core@1.0.0-rc.4

## 1.0.0-rc.3

### Patch Changes

- Updated dependencies [[`9313d14`](https://github.com/Connectum-Framework/connectum/commit/9313d1445aa22135ba04c0c1dd089f9123e1ab06)]:
  - @connectum/core@1.0.0-rc.3

## 1.0.0-rc.2

### Patch Changes

- Updated dependencies [[`76eb476`](https://github.com/Connectum-Framework/connectum/commit/76eb476298b2bcbbf5cfbd8de682f9dfec9a248e)]:
  - @connectum/core@1.0.0-rc.2

## 1.0.0-beta.2

### Patch Changes

- Updated dependencies
- Updated dependencies [4e784c1]
  - @connectum/core@1.0.0-beta.2

## 0.2.0-beta.1

### Patch Changes

- chore: clean up package dependencies
- chore: update dependencies

## 0.2.0-alpha.2

Initial alpha release.
