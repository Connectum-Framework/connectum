import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { createServer, defineService } from "@connectum/core";
import { Reflection } from "@connectum/reflection";
import { MetaSchema } from "../../../reflection/tests/fixtures/fixture/v1/common_pb.ts";
import { FixtureService } from "../../../reflection/tests/fixtures/fixture/v1/service_pb.ts";
import { close, listen, silentServer } from "../helpers/reflectionServers.ts";

const cli = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
const bin = fileURLToPath(new URL("../../node_modules/.bin", import.meta.url));
const project = fileURLToPath(new URL("../../../reflection/tests/fixtures/", import.meta.url));

async function check(cwd: string, args: string[], expectedCode: number): Promise<string> {
    const result = await new Promise<{ code: number | string | undefined; output: string }>((resolve) => {
        execFile(
            process.execPath,
            [cli, "contract", "check-deployment", ...args],
            { cwd, env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) }, timeout: 30_000, killSignal: "SIGKILL" },
            (error, stdout, stderr) => resolve({ code: error === null ? 0 : error.code, output: stdout + stderr }),
        );
    });
    assert.equal(result.code, expectedCode, `check-deployment ${args.join(" ")} exited with ${result.code}\n${result.output}`);
    return result.output;
}

function fixture(reflect: boolean) {
    const service = defineService(FixtureService, { get: () => create(MetaSchema), ping: () => ({}) });
    return createServer({ services: [service], protocols: reflect ? [Reflection()] : [], port: 0, allowHTTP1: false, interceptors: [], readMaxBytes: 1024 * 1024 });
}

describe("contract check-deployment process", () => {
    const target = fixture(true);
    const withoutReflection = fixture(false);
    const silent = silentServer();
    let silentUrl: string;
    let url: string;
    let cwd: string;
    let release: string;
    let selected: string[];

    before(async () => {
        cwd = mkdtempSync(join(tmpdir(), "connectum-check-deployment-"));
        release = join(cwd, "release.binpb");
        // Build the reference independently of the descriptors returned by reflection.
        execFileSync(join(bin, "buf"), ["build", "--as-file-descriptor-set", "-o", release], { cwd: project });
        await target.start();
        await withoutReflection.start();
        silentUrl = await listen(silent);
        assert.ok(target.address?.port);
        url = `http://localhost:${target.address.port}`;
        selected = ["--from", url, "--service", "fixture.v1.FixtureService"];
    });

    after(async () => {
        await Promise.all([target.stop(), withoutReflection.stop(), close(silent)]);
        if (cwd) rmSync(cwd, { recursive: true, force: true });
    });

    it("matches the current Buf project, an explicit project and its release descriptor", async () => {
        await check(project, selected, 0);
        await check(cwd, [...selected, "--project", project], 0);
        await check(cwd, [...selected, "--descriptor", release], 0);
    });

    it("reports an unregistered service even when an imported file declares it", async () => {
        const output = await check(cwd, ["--from", url, "--service", "fixture.v1.UnmountedService", "--descriptor", release], 1);
        assert.match(output, /fixture\.v1\.UnmountedService: not advertised/);
    });

    it("treats a new RPC on the deployed service as a difference", async () => {
        const set = fromBinary(FileDescriptorSetSchema, readFileSync(release));
        const service = set.file.find((file) => file.name === "fixture/v1/service.proto")?.service.find((item) => item.name === "FixtureService");
        assert.ok(service);
        service.method = service.method.filter((method) => method.name !== "Ping");
        const previous = join(cwd, "previous.binpb");
        writeFileSync(previous, toBinary(FileDescriptorSetSchema, set));
        const output = await check(cwd, [...selected, "--descriptor", previous], 1);
        assert.match(output, /fixture\.v1\.FixtureService\/Ping: expected absent, observed .*unary/);
    });

    it("cannot compare a server that does not expose reflection", async () => {
        assert.ok(withoutReflection.address?.port);
        const output = await check(cwd, ["--from", `http://localhost:${withoutReflection.address.port}`, "--service", FixtureService.typeName, "--descriptor", release], 2);
        assert.match(output, /reflection|unimplemented/i);
        assert.doesNotMatch(output, /not advertised/);
    });

    it("reports a reflection deadline without waiting for the harness to kill the process", async () => {
        const output = await check(cwd, ["--from", silentUrl, "--service", FixtureService.typeName, "--descriptor", release, "--timeout", "500"], 2);
        assert.match(output, /timed out after 500 ms/);
        assert.ok(output.includes(silentUrl), output);
    });

    it("rejects invalid arguments and an unreadable release with the source error exit code", async () => {
        assert.match(await check(cwd, ["--service", FixtureService.typeName, "--descriptor", release], 2), /--from/);
        assert.match(await check(cwd, ["--from", url, "--descriptor", release], 2), /--service/);
        assert.match(await check(cwd, [...selected, "--timeout", "0", "--descriptor", release], 2), /--timeout/);
        const conflict = await check(cwd, [...selected, "--descriptor", release, "--project", project], 2);
        assert.match(conflict, /--descriptor/);
        assert.match(conflict, /--project/);
        assert.doesNotMatch(conflict, /--from/);
        assert.match(await check(cwd, [...selected, "--descriptor", "missing.binpb"], 2), /missing\.binpb/);
    });
});
