# Local RPC multiplexing experiment

This private workspace tests a single TCP entry point on IPv4 loopback. It uses
the local build of Connectum for Echo and `capnp-es@0.0.17` for the
[official Calculator sample](https://github.com/capnproto/capnproto/tree/v1.1.0/c%2B%2B/samples).
The protocol list belongs to `startLab` only. The public `createServer` API
and its Healthcheck and Reflection registrations stay unchanged.

## Run on Linux

Use Node.js 26, pnpm, bash, curl, sha256sum, g++ with C++17 support, the
Cap’n Proto compiler and matching static C++ development libraries (tested with
1.1.0). Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
cd tests/protocols
pnpm install --frozen-lockfile
pnpm generate
pnpm typecheck
pnpm test
PORT=5000 PROTOCOLS=connect,grpc,grpc-web,capnp pnpm start
```

To run the same tests and server on Bun after the build and generation steps,
use the following commands in `tests/protocols` (tested with Bun 1.4.5).

```sh
bun test --timeout 12000 lab.test.ts
PORT=5000 PROTOCOLS=connect,grpc,grpc-web,capnp bun main.ts
```

Generation downloads the schema and the unmodified C++ client, checks both
SHA-256 hashes, generates JavaScript and declarations, and builds the client.
The separate lockfile keeps the experiment out of the release workspace.
Run these commands from another terminal in `tests/protocols`.

```sh
./gen/client 127.0.0.1:5000
curl -i http://127.0.0.1:5000/echo.v1.EchoService/Echo \
  -H 'Content-Type: application/json' -d '{"message":"hello"}'
```

Omit `PROTOCOLS` to enable all four protocols. Omit `PORT` to use an
ephemeral port. Use the address printed by `Listening on`. To isolate
services, run each command in its own terminal.

```sh
PORT=5001 PROTOCOLS=grpc pnpm start
PORT=5002 PROTOCOLS=capnp pnpm start
```

## Boundaries

- The first four bytes select an unpacked Cap’n Proto stream, HTTP/1.1
  (GET or POST), or prior-knowledge HTTP/2. Unrecognized or unavailable
  routes close the socket. HTTP traffic goes to separate ephemeral
  Connectum loopback listeners in the same process. Each HTTP request
  passes through a listener wrapper that rejects disabled RPC protocols
  with HTTP 415, including on an existing HTTP/2 session.
- The C++ client checks literal evaluation, arithmetic, pipelining, function
  definitions and a callback into the client. The adapter writes an explicit
  bootstrap capability pointer and retains parameter capabilities until
  disconnect so deferred evaluation can call the client. Long-lived sessions
  can accumulate references. There is no complete release accounting.
- Use trusted local clients only. The classifier allows 2 seconds for the
  prefix and sockets have a 30-second idle timeout. The native adapter limits
  frames to 64 segments and 1 MiB including the header, with a 1 MiB output
  queue limit. Shutdown destroys active sockets. TLS, packed streams, browser
  CORS, graceful draining and production resource isolation are outside this
  experiment. The HTTP listener wrapper depends on the current core internals.
