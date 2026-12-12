/**
 * Pins the output of the CLI reflection client.
 *
 * `connectum proto sync` turns these results into generated code, so the
 * service list, the order of the files (every file after its imports) and the
 * exact FileDescriptorSet bytes are part of its observable behavior. The file
 * order and the descriptor-set hash were recorded from the previous client
 * (`@lambdalisue/connectrpc-grpcreflect`) against this same fixture, so a
 * rewrite of the client cannot silently reorder or drop files. The service
 * list is the server's: it no longer includes `fixture.v1.UnmountedService`,
 * which is declared in an imported file but never mounted.
 *
 * The fixture service imports local files, well-known types and a
 * `google.protobuf.MethodOptions` extension, so the import walk is exercised
 * beyond a single self-contained file.
 */

import assert from "node:assert";
import { createHash } from "node:crypto";
import type { Http2Server } from "node:http2";
import { after, before, describe, it } from "node:test";
import { clone, create, createFileRegistry, type DescFile, setExtension } from "@bufbuild/protobuf";
import { FileDescriptorSetSchema, MethodOptionsSchema } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, type ConnectRouter } from "@connectrpc/connect";
import type { ProtocolRegistration, Server } from "@connectum/core";
import { createServer, defineService } from "@connectum/core";
import { Healthcheck } from "@connectum/healthcheck";
import { Reflection } from "@connectum/reflection";
import { MethodAuthSchema, method_auth } from "../../../auth/src/proto/index.ts";
import { MetaSchema } from "../../../reflection/tests/fixtures/fixture/v1/common_pb.ts";
import { FixtureService } from "../../../reflection/tests/fixtures/fixture/v1/service_pb.ts";
import { compareDeployment } from "../../src/contract/deployment.ts";
import { fetchFileDescriptorSetBinary, fetchReflectionData } from "../../src/utils/reflection.ts";
import { close, listen, neverEndingStreamServer, twoResponsesServer } from "../helpers/reflectionServers.ts";

const EXPECTED_SERVICES = ["fixture.v1.FixtureService", "grpc.health.v1.Health"];

// File names as protobuf-es reports them (no ".proto" suffix). Depth-first,
// imports before the importing file, starting from each listed
// service's file in listing order.
const EXPECTED_FILES = [
    "google/protobuf/empty",
    "google/protobuf/timestamp",
    "fixture/v1/common",
    "fixture/v1/legacy",
    "google/protobuf/descriptor",
    "fixture/v1/options",
    "fixture/v1/service",
    "grpc/health/v1/health",
];

const EXPECTED_SET_SHA256 = "f599ee06370a85fcb79361e63c2d352e6899dc53fa4c5b4ef699b5b2aec440a4";

const fixtureService = defineService(FixtureService, {
    get: () => create(MetaSchema, {}),
    ping: () => ({}),
});

/**
 * Wraps `Reflection()` so that only the v1alpha service reaches the router,
 * which is what a server that predates the v1 protocol looks like to a client.
 */
function reflectionV1alphaOnly(): ProtocolRegistration {
    const inner = Reflection();
    return {
        name: "reflection-v1alpha-only",
        setup(context) {
            inner.setup?.(context);
        },
        ready(context) {
            inner.ready?.(context);
        },
        register(router: ConnectRouter) {
            const onlyV1alpha = new Proxy(router, {
                get(target, property, receiver) {
                    if (property === "service") {
                        return (...args: Parameters<ConnectRouter["service"]>) => {
                            const [service] = args;
                            return service.typeName === "grpc.reflection.v1alpha.ServerReflection" ? target.service(...args) : target;
                        };
                    }
                    return Reflect.get(target, property, receiver);
                },
            });
            inner.register(onlyV1alpha);
        },
    };
}

interface FileAnswer {
    messageResponse: { case: "fileDescriptorResponse"; value: { fileDescriptorProto: Uint8Array[] } } | { case: string | undefined };
}
type ReflectionImpl = { serverReflectionInfo(requests: AsyncIterable<unknown>, context: unknown): AsyncIterable<FileAnswer> };

/**
 * Wraps `Reflection()` so that every file answer carries only the requested
 * file, without its imports — what servers built on
 * `@lambdalisue/connectrpc-grpcreflect` (Connectum 1.2 and earlier) send. The
 * client must then fetch each import by name, a path a closure-sending server
 * never exercises.
 */
function reflectionWithoutImports(stats: { trimmed: number }): ProtocolRegistration {
    const inner = Reflection();
    return {
        name: "reflection-without-imports",
        setup(context) {
            inner.setup?.(context);
        },
        ready(context) {
            inner.ready?.(context);
        },
        register(router: ConnectRouter) {
            const trimming = new Proxy(router, {
                get(target, property, receiver) {
                    if (property !== "service") {
                        return Reflect.get(target, property, receiver);
                    }
                    return (...args: Parameters<ConnectRouter["service"]>) => {
                        const [service, implementation, options] = args;
                        const original = implementation as unknown as ReflectionImpl;
                        const trimmed: ReflectionImpl = {
                            async *serverReflectionInfo(requests, context) {
                                for await (const response of original.serverReflectionInfo(requests, context)) {
                                    if (response.messageResponse.case === "fileDescriptorResponse" && "value" in response.messageResponse) {
                                        const files = response.messageResponse.value.fileDescriptorProto;
                                        stats.trimmed += files.length - 1;
                                        response.messageResponse.value.fileDescriptorProto = files.slice(0, 1);
                                    }
                                    yield response;
                                }
                            },
                        };
                        return target.service(service, trimmed as unknown as typeof implementation, options);
                    };
                },
            });
            inner.register(trimming);
        },
    };
}

async function startServer(protocols: ProtocolRegistration[]): Promise<{ server: Server; url: string }> {
    const server = createServer({ services: [fixtureService], port: 0, protocols, interceptors: [], allowHTTP1: false });
    await server.start();
    const port = server.address?.port;
    assert.ok(port, "server should have an assigned port");
    return { server, url: `http://localhost:${port}` };
}

function releaseFixture() {
    const files = new Set<DescFile>();
    function collect(file: DescFile) {
        if (files.has(file)) return;
        for (const dependency of file.dependencies) collect(dependency);
        files.add(file);
    }
    collect(FixtureService.file);
    const set = clone(FileDescriptorSetSchema, create(FileDescriptorSetSchema, { file: [...files].map((file) => file.proto) }));
    const service = set.file.find((file) => file.name === "fixture/v1/service.proto")?.service[0];
    assert.ok(service);
    return { service, registry: () => createFileRegistry(set) };
}

describe("CLI reflection client output", () => {
    let v1: { server: Server; url: string };
    let v1alphaOnly: { server: Server; url: string };
    let withoutImports: { server: Server; url: string };
    const withoutImportsStats = { trimmed: 0 };

    before(async () => {
        v1 = await startServer([Healthcheck(), Reflection()]);
        v1alphaOnly = await startServer([Healthcheck(), reflectionV1alphaOnly()]);
        withoutImports = await startServer([Healthcheck(), reflectionWithoutImports(withoutImportsStats)]);
    });

    after(async () => {
        await v1?.server.stop();
        await v1alphaOnly?.server.stop();
        await withoutImports?.server.stop();
    });

    it("compares the release independently of RPC order, protocol version and unrelated services", async () => {
        const release = releaseFixture();
        release.service.method.reverse();
        for (const instance of [v1, v1alphaOnly]) {
            const target = await fetchReflectionData(instance.url);
            assert.deepStrictEqual(compareDeployment(release.registry(), target, FixtureService.typeName), []);
            assert.deepStrictEqual(compareDeployment(release.registry(), target, "fixture.v1.UnmountedService"), ["fixture.v1.UnmountedService: not advertised"]);
        }
    });

    it("reports access and streaming changes by RPC and refuses contradictory options", async () => {
        const release = releaseFixture();
        const [get, ping] = release.service.method;
        assert.ok(get && ping);
        get.options = create(MethodOptionsSchema);
        setExtension(get.options, method_auth, create(MethodAuthSchema, { public: true }));
        ping.serverStreaming = true;
        const target = await fetchReflectionData(v1.url);
        const diff = compareDeployment(release.registry(), target, FixtureService.typeName);
        assert.strictEqual(diff.length, 2);
        assert.match(diff[0] ?? "", /FixtureService\/Get: expected .*"public":true.*observed .*"public":false/);
        assert.match(diff[1] ?? "", /FixtureService\/Ping: expected .*server_streaming.*observed .*unary/);
        setExtension(get.options, method_auth, create(MethodAuthSchema, { public: true, internal: true }));
        assert.throws(() => compareDeployment(release.registry(), target, FixtureService.typeName), /both public and internal/);
        assert.throws(() => compareDeployment(createFileRegistry(create(FileDescriptorSetSchema)), target, FixtureService.typeName), /Missing descriptor/);
    });

    it("distinguishes renamed methods and changed message types from missing evidence", async () => {
        const release = releaseFixture();
        const [get, ping] = release.service.method;
        assert.ok(get && ping);
        get.inputType = ".google.protobuf.Empty";
        get.outputType = ".google.protobuf.Empty";
        ping.name = "Echo";
        const target = await fetchReflectionData(v1.url);
        const diff = compareDeployment(release.registry(), target, FixtureService.typeName);
        assert.strictEqual(diff.length, 3);
        assert.match(diff[0] ?? "", /\/Echo: expected .*observed absent$/);
        assert.match(diff[1] ?? "", /\/Get: expected .*google.protobuf.Empty.*observed .*fixture.v1.GetRequest.*fixture.v1.Meta/);
        assert.match(diff[2] ?? "", /\/Ping: expected absent, observed .*unary/);
        assert.throws(() => compareDeployment(release.registry(), { ...target, services: ["missing.Service"] }, "missing.Service"), /Missing descriptor/);
    });

    it("fetchReflectionData returns the pinned services and file order", async () => {
        const result = await fetchReflectionData(v1.url);
        assert.deepStrictEqual(result.fileNames, EXPECTED_FILES);
        assert.deepStrictEqual(
            [...result.registry.files].map((f) => f.name),
            EXPECTED_FILES,
        );
        assert.deepStrictEqual(result.services, EXPECTED_SERVICES);
    });

    it("fetchFileDescriptorSetBinary returns the pinned bytes", async () => {
        const binpb = await fetchFileDescriptorSetBinary(v1.url);
        assert.strictEqual(createHash("sha256").update(binpb).digest("hex"), EXPECTED_SET_SHA256);
    });

    it("falls back to v1alpha when the server does not serve v1", async () => {
        const result = await fetchReflectionData(v1alphaOnly.url);
        assert.deepStrictEqual(result.fileNames, EXPECTED_FILES);
        const binpb = await fetchFileDescriptorSetBinary(v1alphaOnly.url);
        assert.strictEqual(createHash("sha256").update(binpb).digest("hex"), EXPECTED_SET_SHA256);
        assert.deepStrictEqual(result.services, EXPECTED_SERVICES);
    });

    it("fetches imports by name from a server that answers with single files", async () => {
        const result = await fetchReflectionData(withoutImports.url);
        assert.deepStrictEqual(result.fileNames, EXPECTED_FILES);
        const binpb = await fetchFileDescriptorSetBinary(withoutImports.url);
        assert.strictEqual(createHash("sha256").update(binpb).digest("hex"), EXPECTED_SET_SHA256);
        assert.ok(withoutImportsStats.trimmed > 0, "the server must have dropped imports from its answers");
    });
});

describe("CLI reflection client against servers that break the one-answer rule", () => {
    let twice: Http2Server;
    let twiceUrl: string;
    let endless: Http2Server;
    let endlessUrl: string;

    before(async () => {
        twice = twoResponsesServer();
        twiceUrl = await listen(twice);
        endless = neverEndingStreamServer();
        endlessUrl = await listen(endless);
    });

    after(async () => {
        await close(twice);
        await close(endless);
    });

    it("rejects with an Internal error when a request gets two responses, returning no registry", async () => {
        let registry: unknown;
        await assert.rejects(
            async () => {
                registry = await fetchReflectionData(twiceUrl);
            },
            (err: unknown) => err instanceof ConnectError && err.code === Code.Internal && /more than one response/.test(err.rawMessage),
        );
        assert.equal(registry, undefined, "nothing may be returned when the protocol was broken");
    });

    it("fails the binary descriptor-set fetch the same way", async () => {
        await assert.rejects(
            () => fetchFileDescriptorSetBinary(twiceUrl),
            (err: unknown) => err instanceof ConnectError && err.code === Code.Internal && /more than one response/.test(err.rawMessage),
        );
    });

    it("reports the time limit, naming the address and the limit, when the server answers but never ends the stream", async () => {
        const started = Date.now();
        await assert.rejects(
            () => fetchReflectionData(endlessUrl, { timeoutMs: 500 }),
            (err: Error) => err.message.includes(endlessUrl) && err.message.includes("500 ms") && /timed out/.test(err.message),
        );
        assert.ok(Date.now() - started < 5000, "the 500 ms limit must end the call within seconds");
    });
});
