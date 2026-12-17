# @connectum/interceptors

This README documents `@connectum/interceptors` 1.3 and later.

ConnectRPC interceptors for error normalization, validation, request limits,
resilience, logging, and protobuf JSON serialization.

## Install

```bash
pnpm add @connectum/interceptors
```

The package requires Node.js `>=22.13.0`. Peer dependencies are
`@connectum/core`, `@bufbuild/protobuf` `^2.16.0`, and
`@connectrpc/connect` `^2.2.0`. The validation engine is a regular
dependency. See [peer dependency guidance](https://connectum.dev/en/migration/peer-dependencies).

## Start here

Prerequisite: use the public
[`examples/getting-started`](https://github.com/Connectum-Framework/examples/tree/main/getting-started)
project. Its `src/services/greeterService.ts` implements a real service and
`src/index.ts` starts the `buildServer` exported by `src/server.ts`. Replace
that server file with this version after installing the package,
then run `pnpm start`; it runs `buf generate` before starting the app. The
example requires Node.js `>=25.2.0` by default.

```typescript
import { createServer } from '@connectum/core';
import type { Server } from '@connectum/core';
import { Healthcheck } from '@connectum/healthcheck';
import { createDefaultInterceptors } from '@connectum/interceptors';
import { Reflection } from '@connectum/reflection';
import { greeterService } from '#services/greeterService.ts';

export function buildServer(port = 5000, autoShutdown = false): Server {
  return createServer({
    services: [greeterService],
    port,
    allowHTTP1: false,
    protocols: [Healthcheck({ httpEnabled: true }), Reflection()],
    interceptors: createDefaultInterceptors(),
    shutdown: { autoShutdown, timeout: 10_000 },
  });
}
```

## Constraints

- The default chain enables only error handling and validation.
  Timeout, bulkhead, circuit breaker, and retry behavior are opt-in.
- The circuit breaker is intended for outbound calls to an upstream service.
- Numeric options are checked when the factory is called: `timeout.duration` 1 to 2147483647 ms,
  `bulkhead.capacity` >= 1, `bulkhead.queueSize` >= 0, `circuitBreaker.threshold` >= 1,
  `circuitBreaker.halfOpenAfter`, `retry.initialDelay` and `retry.maxDelay` 0 to 2147483647 ms, all integers
  (`retry.maxRetries` is a finite number >= 0). A non-number throws `TypeError`, any other violation
  `RangeError`. `createDefaultInterceptors` accepts `true`, `false` or an options object per key (`fallback`:
  `false` or an options object with a handler; `validation`: a boolean) and throws `TypeError` otherwise;
  a key it does not know (`timout`, `logger`) is refused with a `TypeError` that lists the known keys.
- The other options are checked the same way: every factory refuses an options argument that is not an object
  (`TypeError` naming the factory); `skipStreaming`, `skipHealthCheck`, `includeTransport`, `includeBodies`,
  `skipGrpcServices`, `alwaysEmitImplicit` and `ignoreUnknownFields` must be booleans; `logger` and
  `failurePredicate` must be functions; `level` must be `debug`, `info`, `warn` or `error`; `retryableCodes`
  must be an array of Connect codes.
- `createMethodFilterInterceptor` accepts only the keys `*`, `Service/*` and `Service/Method` (names non-empty,
  without `*`, `/` or whitespace) and arrays of functions as values, and throws at creation otherwise. Names
  are compared exactly, case included.
- A bulkhead call that waits in the queue leaves it when its request signal aborts and never reaches the handler.
  A circuit breaker in the half-open state lets one probe through and rejects every other call at once.
- The logger's `skipHealthCheck` skips the `grpc.health` package (`grpc.health.v1.Health`), not every service
  whose name contains that text.
- Since 1.3, request and response bodies are omitted from
  logger output by default. See the [logger migration note](https://connectum.dev/en/migration/logger-bodies).

## Migrating retries to 1.4.0

The server can commit a write before the connection drops. Connect-ES 2.4
can report the lost response to the client as `Unavailable`, a retryable code.
If you already enable retries, review **every retry layer** before upgrading.
Use one layer where possible. Retrying on both sides can multiply attempts.

**Breaking change.** In 1.3, a retryable error could trigger another attempt
on any unary method. In 1.4, `createRetryInterceptor()`, `retry: true` and
`retry: { maxRetries: 2 }` all require a safe method declaration by default.
Unmarked methods run once and return the original error. The default stack
still leaves retry off.

For each service:

1. Find client and server retry policies, including generated configurations
   using `--resilience retry`. Check gateways and background jobs separately.
2. Leave unsafe writes unmarked. Mark a method `IDEMPOTENT` only if repeating
   it has the same effect as one call. Use `NO_SIDE_EFFECTS` for pure reads
   only. A Connect client configured for HTTP GET can use GET for those reads.
3. Regenerate protobuf descriptors and deploy them on the side that retries.
   An older descriptor without the declaration suppresses retries.
4. Simulate a lost reply. Verify the number of handler calls and the resulting
   state. An annotation does not implement deduplication.

```proto
rpc SetGreeting(HelloRequest) returns (HelloReply) {
  option idempotency_level = IDEMPOTENT;
}
```

For a chain where **every** method is independently safe to repeat,
`createRetryInterceptor({ idempotentOnly: false })` or
`retry: { idempotentOnly: false }` restores code-based retries. This bypass
also covers future methods on the chain and can duplicate writes.

## Error text stays on the server

Since 1.3, `errorHandler` (the first interceptor of the default chain) does not
send the text of a failure that is not a `ConnectError` or a `SanitizableError`
to the client. Such text often carries a connection string, a query or a value
from the request.

| Thrown by the handler | Client receives |
|---|---|
| `ConnectError` | Unchanged: code, text, details, metadata |
| `SanitizableError` | Its `clientMessage` and code (`Internal` when the code is not an integer from 1 to 16); `serverDetails` stay on the server |
| An `Error` named `AbortError` or `TimeoutError` (a `DOMException` from an aborted `fetch` or `AbortSignal.timeout()` too), whatever its `code` | `Canceled` with an empty text |
| Any other value with an integer `code` from 1 to 16 | That code; the text is empty, except for `Internal` (13), which carries `internal error` |
| Anything else: an `Error` without a `code`, a thrown string, a `code` that is not an integer from 1 to 16 (`0`, `17`, `1.5`, `NaN`, an HTTP status, an errno, `"ECONNRESET"`) | `Internal` with the text `internal error` |

The rows are checked in this order, and the first match decides. A `SanitizableError` is
recognised before the name check, so one that happens to be named `AbortError` still sends
its `clientMessage` and code. With `exposeErrorMessages: true` the rows from the third on
keep their codes and carry the original text instead; the first two rows do not change.

The original failure stays on the server: as `cause` of the thrown `ConnectError`
(no transport serializes `cause`), as `info.error` of `onError` with its original
text, and in the console log. The behavior is the same over gRPC, Connect and
`server.localClient()`.

`onError` is a reporting hook and cannot change the outcome of a call. If it throws, or
an `async` one rejects, the client still receives the error from the table above and the
process sees no unhandled rejection. The first failure of the callback is written once to
`console.error`; later ones are dropped.

To send the original text (for a thrown value that is not an `Error`, its string form), set
`exposeErrorMessages: true`: only for trusted
internal callers or while debugging. It is a server-side option, independent of
`NODE_ENV`:

```typescript
createDefaultInterceptors({ errorHandler: { exposeErrorMessages: true } });
```

Clients that parsed these texts must read the code, or a `ConnectError` with
details, instead.

## Fallback response

`createFallbackInterceptor` (enabled in `createDefaultInterceptors` by passing
`fallback: { handler }`) answers a failed unary call with the message the `handler`
returns. The response it synthesises carries only the protocol headers it needs,
on a server chain and on a client transport alike:

| Part | Content |
|---|---|
| Header | One field, `content-type`, equal to the request `content-type`. For a Connect GET request, which sends none, it comes from the `encoding` query parameter (`json` gives `application/json`, `proto` gives `application/proto`). |
| Trailer | `grpc-status: 0` when the request `content-type` starts with `application/grpc` (gRPC and gRPC-web); empty otherwise. |

In `createDefaultInterceptors` the fallback stands outside `circuitBreaker` and `retry`
(validation stands right outside the fallback, so a rejected request is never answered by
the fallback value). The `handler` is asked after the retries are exhausted, or when the open
breaker has refused the call, and receives that final error; a call that succeeds on a retry is
served as it is. If you build the chain by hand, list the fallback before the circuit
breaker and retry interceptors.

The `handler` returns the response message of the method: a message made with
`create(OutputSchema, { ... })`, or a plain object with that message's fields, which the
interceptor turns into one (a field of a oneof is set as `pick: { case: "a", value }`, under
the name of the oneof). A plain object is checked field by field before the message is built,
and the first problem fails the call with a `TypeError` that names `createFallbackInterceptor`,
the expected type and the path of the problem. Refused are: `undefined`, `null`, a string or an
array instead of the object; a key that is not a field (nested objects included); a value
of another kind than the field takes (a number in a string field, a non-boolean in a bool field,
a string in an int32 field, a non-array in a repeated field, an enum name instead of its
number, a bare oneof member name); and a number the encoder cannot write (a fraction or a value
beyond the range in an int32, `NaN`). Keys of a map are held to the form the encoder writes back unchanged:
an integer key must be the canonical decimal form (no `01`, `+1`, `" 1"`, `1e3`, `0x10`, `""`, `-0`) inside the
range of the key type, a bool key is `"true"` or `"false"`. A 64-bit integer value is a bigint or a safe
integer inside its range, or a canonical decimal string. Bytes are a `Uint8Array` or an array of integers 0 to
255 without holes (an `ArrayBuffer` or a `DataView` is refused). A string must be well formed (no lone surrogate), wherever it stands: field values, map keys and values, the keys and strings inside a `Struct`, `Value` and `ListValue`, an `Any` type URL, a `FieldMask` path. A `Struct` also refuses `NaN` and `Infinity`, which JSON cannot carry.
The object of a oneof holds only `case` and `value`. An enum number that the enum does not name is accepted.
The forms are those of protobuf-es: a wrapper (`StringValue`, `Int64Value`, ...) in a singular
field outside a oneof is its bare value (`name: "cached"`, not `{ value: "cached" }`), and a
`Struct` is a plain JSON object (a ready message is refused in both places; a plain object that only carries another `$typeName` is just a JSON object in a `Struct` field); `Timestamp`,
`Duration`, `Value`, `ListValue`, `Any`, `FieldMask` and `Empty` are objects with their own
fields (`{ seconds: 1n }`), and a wrapper in a list or a oneof is an object with `value`.
Behind the error handler the client sees `Internal: internal error` and the server side sees the
full text.

No header of the request is copied into the response, whichever interceptor added
it. Connect, gRPC and gRPC-web clients accept the response over HTTP/2 and
HTTP/1.1. Metadata the caller needs belongs in the message the `handler` returns,
not in response headers.

In `createDefaultInterceptors` validation stands outside the fallback. With a fallback the order is
`errorHandler, timeout, bulkhead, validation, fallback, circuitBreaker, retry, serializer`;
without one it is `errorHandler, timeout, bulkhead, circuitBreaker, retry, validation, serializer`.
A request that breaks a validation rule is rejected with `INVALID_ARGUMENT` before it
reaches the handler, and the fallback value does not stand in for that rejection: the
fallback is for failed dependencies, timeouts and bugs. It never replaces `Unauthenticated`
or `PermissionDenied` either.

## Cancellation behavior in 1.3

Timeout now forwards its own deadline and caller cancellation to downstream
work. Retry interrupts backoff, avoids future attempts after cancellation and
rejects a late success from cancelled work. Callers that previously observed a
late successful response or an extra retry must now handle cancellation errors.
Observe `req.signal` in custom interceptors and `ctx.signal` in RPC handlers,
and pass it to cancellable I/O. Unaware work can still finish and commit side
effects, so cancellation is not a rollback.

Timeout's own deadline returns `DeadlineExceeded`. Caller cancellation preserves
an existing caller `ConnectError`, including its code and metadata/details; other
caller reasons become `Canceled`. The first cancellation cause wins. With
`skipStreaming: false` the timeout and retry cover opening the streaming
response; caller cancellation still reaches an opened stream until the reader
is done with it (read to the end, failed, or closed early). After that the
interceptor keeps nothing on the caller's signal, so one signal shared by every
call of the application does not collect a listener per stream.

**Timeout and circuit breaker.** In the default order the timeout is outside the
circuit breaker, which wraps retry. An expired timeout aborts the inner chain
with a `DeadlineExceeded` error, so the breaker now records it as a failure:
`DeadlineExceeded` is one of the codes counted by the default failure predicate.
Repeated timeouts of a cooperative handler open the circuit. Before, the breaker
never saw the timeout itself, only whatever the abandoned handler eventually
returned. For a handler that ignores the signal the failure is recorded when that
handler settles, not when the caller gets its deadline error, and only because
retry converts the late result into the cancellation error. Caller cancellation
with the default `Canceled` code is not counted; a caller `ConnectError` reason
with an infrastructure code such as `Unavailable` is counted under its own code.
To keep timeouts from tripping the breaker, exclude `DeadlineExceeded` in
`failurePredicate`; see the
[circuit breaker guide](https://connectum.dev/en/guide/interceptors/built-in#circuit-breaker-placement-and-error-classification).

Options and defaults are unchanged. The chain order is unchanged when no fallback is
enabled; with a fallback, the fallback and validation stand outside the circuit breaker
and retry, as described above.

## Learn and reference

- [Package overview](https://connectum.dev/en/packages/interceptors)
- [Built-in interceptors](https://connectum.dev/en/guide/interceptors/built-in)
- [Creating custom interceptors](https://connectum.dev/en/guide/interceptors/custom)
- [API reference](https://connectum.dev/en/api/@connectum/interceptors/)

## License

Apache-2.0
