---
"@connectum/cli": patch
"@connectum/interceptors": patch
"@connectum/protoc-gen-catalog": patch
---

chore(deps): raise the ranges of the connect-es and protobuf-es libraries these packages depend on. Only the `dependencies` ranges change; the `peerDependencies` floors of every package stay as they are.

- `@connectum/cli`: `@bufbuild/protobuf` `^2.16.0` -> `^2.17.0`, `@connectrpc/connect` and `@connectrpc/connect-node` `^2.3.0` -> `^2.3.2`.
- `@connectum/interceptors`: `@bufbuild/protovalidate` `^1.2.0` -> `^1.3.0`. `@connectrpc/validate` stays at `^0.2.0`. protovalidate 1.3.0 adds native rule evaluation and installs two more packages, `@bufbuild/cel` 0.6.1 and `@bufbuild/re2` 0.6.1 (pure JavaScript, no install scripts).
- `@connectum/protoc-gen-catalog`: `@bufbuild/protobuf` and `@bufbuild/protoplugin` `^2.16.0` -> `^2.17.0`.
