import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http2";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { create, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema, FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { connectNodeAdapter } from "@connectrpc/connect-node";
import { ServerReflection } from "#gen/grpc/reflection/v1/reflection_pb.js";
import { MountedService, UnmountedPeerService } from "../../../reflection/tests/fixtures/fixture/v1/multi_pb.ts";
import { loadContract } from "../../src/contract/source.ts";
import { CliError } from "../../src/utils/cliError.ts";
import { close, listen, silentServer } from "../helpers/reflectionServers.ts";

const file = MountedService.file;
const files = [...file.dependencies.map((dep) => dep.proto), file.proto];

describe("contract sources", () => {
    let project: string;
    beforeEach(async () => {
        project = await mkdtemp(join(tmpdir(), "contract project-"));
    });
    afterEach(async () => {
        await rm(project, { recursive: true, force: true });
    });

    it("builds the selected Buf project and defaults to the current directory without writing artifacts", async () => {
        const cwd = process.cwd();
        const path = process.env.PATH;
        const bin = resolve(import.meta.dirname, "../../node_modules/.bin");
        await writeFile(join(project, "buf.yaml"), "version: v2\n");
        await writeFile(join(project, "example.proto"), 'syntax = "proto3"; package demo.v1; service Trips { rpc Start(Input) returns (Input); } message Input {}');
        try {
            process.env.PATH = [bin, path].join(delimiter);
            assert.deepEqual((await loadContract({ project })).services, ["demo.v1.Trips"]);
            process.chdir(project);
            const { registry, services } = await loadContract({});
            assert.deepEqual(services, ["demo.v1.Trips"]);
            assert.equal(registry.getService("demo.v1.Trips")?.methods[0]?.input.typeName, "demo.v1.Input");
            assert.deepEqual((await readdir(project)).sort(), ["buf.yaml", "example.proto"]);
            await writeFile(join(project, "example.proto"), "private-build-input");
            await assert.rejects(loadContract({ project }), (error) => error instanceof CliError && /Cannot build/.test(error.message) && !error.message.includes("private-build-input"));
            process.env.PATH = project;
            await assert.rejects(loadContract({ project }), /Install the Buf CLI/);
        } finally {
            process.chdir(cwd);
            if (path === undefined) delete process.env.PATH;
            else process.env.PATH = path;
        }
    });

    it("rejects ambiguous, blank and unconfigured sources before invoking a tool", async () => {
        await assert.rejects(loadContract({ project, descriptor: "missing" }), /only one/);
        await assert.rejects(loadContract({ descriptor: "missing", from: "localhost:1" }), /only one/);
        await assert.rejects(loadContract({ project: " " }), /must not be empty/);
        await assert.rejects(loadContract({ project }), /buf.yaml.*--project.*--descriptor/);
    });

    it("includes every declared service in a binary descriptor set", async () => {
        const descriptor = join(project, "sample.binpb");
        await writeFile(descriptor, toBinary(FileDescriptorSetSchema, create(FileDescriptorSetSchema, { file: files })));
        const { registry, services } = await loadContract({ descriptor });
        assert.deepEqual(services, [MountedService.typeName, UnmountedPeerService.typeName]);
        assert.equal(registry.getService(UnmountedPeerService.typeName)?.methods[1]?.methodKind, "bidi_streaming");
    });

    it("identifies missing, malformed, empty and incomplete files", async () => {
        const descriptor = join(project, "sample.binpb");
        await assert.rejects(loadContract({ descriptor }), /Cannot read.*sample.binpb/);
        const incomplete = toBinary(FileDescriptorSetSchema, create(FileDescriptorSetSchema, { file: [file.proto] }));
        for (const bytes of [new Uint8Array(), new Uint8Array([255]), incomplete]) {
            await writeFile(descriptor, bytes);
            await assert.rejects(loadContract({ descriptor }), /(?=.*sample.binpb)(?=.*FileDescriptorSet)/);
        }
    });
});

it("keeps the reflection listing separate from unmounted peers in the same file", async () => {
    const server = createServer(connectNodeAdapter({
        routes(router) {
            router.service(ServerReflection, {
                async *serverReflectionInfo(requests) {
                    for await (const request of requests) {
                        if (request.messageRequest.case === "listServices") {
                            yield { messageResponse: { case: "listServicesResponse", value: { service: [{ name: MountedService.typeName }] } } };
                        } else {
                            const fileDescriptorProto = files.toReversed().map((proto) => toBinary(FileDescriptorProtoSchema, proto));
                            yield { messageResponse: { case: "fileDescriptorResponse", value: { fileDescriptorProto } } };
                        }
                    }
                },
            });
        },
    }));
    try {
        const from = new URL(await listen(server)).host;
        const { registry, services } = await loadContract({ from });
        assert.deepEqual(services, [MountedService.typeName]);
        assert.ok(registry.getService(UnmountedPeerService.typeName));
    } finally {
        await close(server);
    }
});

it("reports the endpoint origin and the exact reflection deadline", async () => {
    const server = silentServer();
    try {
        const from = await listen(server);
        await assert.rejects(loadContract({ from, timeoutMs: 500 }), {
            name: "CliError",
            message: `Reflection request to ${from} timed out after 500 ms. Check the endpoint or raise --timeout.`,
        });
    } finally {
        await close(server);
    }
});

it("keeps credentials out of reflection diagnostics", async () => {
    await assert.rejects(loadContract({ from: "localhost:1", timeoutMs: 0 }), /--timeout/);
    for (const from of ["ftp://private-token@localhost", "http://private-token@127.0.0.1:1/?key=private-token"]) {
        await assert.rejects(loadContract({ from }), (error) => error instanceof CliError && !error.message.includes("private-token") && error.cause === undefined);
    }
});
