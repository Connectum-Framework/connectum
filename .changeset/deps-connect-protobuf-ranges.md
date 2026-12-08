---
"@connectum/cli": patch
"@connectum/interceptors": patch
"@connectum/protoc-gen-catalog": patch
---

chore(deps): raise the ranges of the connect-es and protobuf-es libraries these packages depend on, and keep `@connectum/interceptors` off `@bufbuild/protovalidate` 1.3.0. Only `dependencies` ranges change; the `peerDependencies` floors of every package stay as they are.

- `@connectum/cli`: `@bufbuild/protobuf` `^2.16.0` -> `^2.17.0`, `@connectrpc/connect` and `@connectrpc/connect-node` `^2.3.0` -> `^2.3.2`.
- `@connectum/protoc-gen-catalog`: `@bufbuild/protobuf` and `@bufbuild/protoplugin` `^2.16.0` -> `^2.17.0`.
- `@connectum/interceptors`: `@bufbuild/protovalidate` `^1.2.0` -> `~1.2.0`. With `^1.2.0` a fresh install resolves 1.3.0. In 1.3.0, validation of mutually recursive messages stops at the outer level, so a request whose nested message breaks a rule reached the handler instead of failing with `InvalidArgument`. A regression test pins the expected rejection. Before -> now: a fresh install of `@connectum/interceptors` 1.3.0 could resolve protovalidate 1.3.0. Now it resolves 1.2.x. If your lockfile already has protovalidate 1.3.0, add an override to 1.2.0 until a fixed release is out.
