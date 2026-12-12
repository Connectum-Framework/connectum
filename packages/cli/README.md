# @connectum/cli

This README documents `@connectum/cli` 1.3 and later.

Command-line tools for scaffolding Connectum services, adding services, and
synchronizing protobuf types from a server with reflection enabled.

## Install

```bash
pnpm add -D @connectum/cli
```

The CLI requires Node.js `>=22.13.0`. It uses `@bufbuild/protobuf` and
ConnectRPC as regular dependencies, not peer dependencies. The generated
project's runtime depends on the selected execution mode: `raw` requires
Node.js `>=25.2.0`; `tsx` supports Node.js `>=22.13.0`. See
[runtime compatibility](https://connectum.dev/en/guide/runtime-compatibility).

## Inspect a contract

Requires `@connectum/cli` 1.4.0. In a directory with `buf.yaml`, run
`pnpm exec connectum contract describe`. The CLI uses `buf build` on PATH
and reads its output in memory. Install the project's dependencies first.
Use one source at a time.

```bash
pnpm exec connectum contract describe --project . --service trips.v1.TripService
pnpm exec connectum contract describe --from http://localhost:5000
buf build --as-file-descriptor-set -o release.binpb
pnpm exec connectum contract describe --descriptor release.binpb
```

The first example assumes a project declaring `trips.v1.TripService`.
Reflection lists services the server advertises. Set `--timeout` in milliseconds
per reflection request (default 10000). A descriptor file includes imports
and works without Buf. The output explains method kinds, idempotency, access
requirements and what topic each RPC would use as an event handler.
The application decides which handlers actually run. Output is intended for
people and its text format may change.

## Check a deployment

Use the checkout you intend to deploy. The server must support gRPC reflection.
Use a direct instance address when checking a rollout across replicas.

```bash
pnpm exec connectum contract check-deployment --service trips.v1.TripService --from http://localhost:5000
```

By default the reference comes from the current Buf project. Use
`--project DIR` to select another directory or `--descriptor release.binpb`
to check an independent CI artifact created with the command above.
Both `--from` and `--service` are required. The optional `--timeout`
applies to each reflection request.

| Exit | Meaning |
| --- | --- |
| 0 | All selected RPC signatures and resolved access rules match. |
| 1 | The service is absent, an RPC was added or removed, or a checked property changed. |
| 2 | The comparison could not run, for example because the service name is unknown in the reference, a descriptor is unreadable or reflection timed out. |

The check compares method names, streaming kinds, input and output type
names and resolved authorization including resource rules. It ignores
unrelated services and RPC declaration order. It cannot verify field-level
compatibility, runtime enforcement or the rest of the fleet. Keep running
`buf breaking` and application tests separately.

## Start here

From a project where `@connectum/cli` is installed, create and start a service:

```bash
pnpm exec connectum init payments
cd payments
pnpm install
pnpm start
```

The generated project does not include the CLI dependency. To add a service,
install `@connectum/cli` in that project and then run:

```bash
pnpm exec connectum generate service billing
```

The command writes a proto file and service skeleton, then prints the import
and `services` array entry to add to `src/server.ts`; it does not register the
service automatically. Run `pnpm start` after that edit to regenerate protobuf
types and start the project.

## Constraints

- The CLI downloads its starter project on first use, so project creation
  requires network access.
- `connectum proto sync` requires a reachable server with reflection enabled,
  the `buf` CLI, and a `buf.gen.yaml` template. Each reflection request has a
  time limit of 10000 ms; raise it with `--timeout <ms>` (an integer from 1 to
  99999999) for a slow server.
- `connectum init` fetches a base project pinned to a tag of the examples
  repository, so one CLI version always scaffolds the same base; `--ref <ref>`
  fetches another ref for one run.
- The CLI's `FileRegistry` belongs to the CLI's protobuf dependency copy; do not
  assume it is the same object as an application registry.

## Learn and reference

- [Package overview](https://connectum.dev/en/packages/cli)
- [Scaffolding guide](https://connectum.dev/en/guide/scaffolding)
- [Reflection guide](https://connectum.dev/en/guide/protocols/reflection)
- [API reference](https://connectum.dev/en/api/@connectum/cli/)

## License

Apache-2.0
