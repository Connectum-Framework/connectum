# @connectum/reflection

This README documents `@connectum/reflection` 1.3 and later.

gRPC Server Reflection v1 and v1alpha protocol plugin for Connectum. Reflection
lets compatible clients discover mounted services and their protobuf schemas.

## Install

```bash
pnpm add @connectum/reflection
```

The package requires Node.js `>=22.13.0`. Peer dependencies are
`@connectum/core`, `@bufbuild/protobuf` `^2.16.0`, and
`@connectrpc/connect` `^2.2.0`. See
[peer dependency guidance](https://connectum.dev/en/migration/peer-dependencies).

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

With a compatible client and a reachable plaintext HTTP/2 server, inspect its
services with:

```bash
grpcurl -plaintext localhost:5000 list
buf curl --protocol grpc --http2-prior-knowledge http://localhost:5000 --list-methods
```

## Publish extra schemas and comments

Requires `@connectum/reflection` 1.4.0. Build a descriptor set from the same
sources you used for code generation, including imports and source information.

```bash
buf build --as-file-descriptor-set -o descriptors.binpb
```

```typescript
import { readFileSync } from 'node:fs';
import { Reflection } from '@connectum/reflection';

const reflection = Reflection({
  fileDescriptorSet: readFileSync('descriptors.binpb'),
});
```

Use `reflection` in the server's `protocols` array. You can also supply
`files`, a list of Protobuf-ES file descriptors, on its own or alongside the
binary set. All supplied schemas, imports and comments are visible to reflection
clients. Only mounted services appear in the listing. `connectum proto sync`
follows their imports, so unrelated files remain available by direct query only.
An invalid set fails at construction. A conflict with an application schema
prevents server startup. Rebuild the set after changing a schema.

## Constraints

- The listing holds every mounted service, wherever `Reflection()` stands in
  `protocols`: `[Reflection(), Healthcheck()]` and `[Healthcheck(), Reflection()]`
  answer the same. Reflection's own two services are left out of the listing but
  can still be described. A protocol that wraps `Reflection()` has to forward
  `ready` as well as `setup` and `register`; a wrapper that forwards only those two
  gets the services registered before the wrapper.
- Enabling reflection exposes mounted service names and schemas to clients that
  can reach the server. Restrict network access where that information must
  remain private.
- A `ServerReflectionInfo` stream that a client keeps open ends when the server
  stops (`server.stop()`), like the other in-flight calls; a stream that is
  waiting for the client's next request ends without an error.
- An `error_response` repeats at most the first 128 characters of the requested
  name, with `…` after a cut name. `original_request` always carries the whole
  request. Reflection has no request size limit of its own: a request is read up
  to the server-wide `readMaxBytes` (set it on `createServer()` to bound it).
- `grpcurl` and `buf` are external tools; they are not installed by this package.

## Learn and reference

- [Package overview](https://connectum.dev/en/packages/reflection)
- [Server Reflection guide](https://connectum.dev/en/guide/protocols/reflection)
- [API reference](https://connectum.dev/en/api/@connectum/reflection/)

## License

Apache-2.0
