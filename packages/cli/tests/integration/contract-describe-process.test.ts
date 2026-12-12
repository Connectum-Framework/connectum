import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
const bin = fileURLToPath(new URL("../../node_modules/.bin", import.meta.url));
const project = mkdtempSync(join(tmpdir(), "buf-project-"));
after(() => rmSync(project, { force: true, recursive: true }));
writeFileSync(join(project, "buf.yaml"), "version: v2\n");
cpSync(new URL("../../../auth/tests/fixtures/contract/proto/", import.meta.url), project, { recursive: true });
cpSync(new URL("../../../auth/proto/", import.meta.url), project, { recursive: true });

async function describe(cwd: string, args: string[], path = bin) {
    const env = { ...process.env, PATH: path ? [path, process.env.PATH].join(delimiter) : "" };
    const result = await run(process.execPath, [cli, "contract", "describe", ...args], { cwd, env });
    return result.stdout;
}

it("loads the authorization reader only for contract inspection", async () => {
    const env = { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) };
    const preload = new URL("../helpers/traceImports.mjs", import.meta.url);
    const trace = async (...args: string[]) => {
        const { stderr } = await run(process.execPath, ["--import", preload.href, cli, ...args], { cwd: project, env });
        assert.match(stderr, /node_modules\/citty\//);
        return stderr.includes("node_modules/jose/");
    };
    for (const command of [["init"], ["generate", "service"], ["proto", "sync"]]) {
        assert.equal(await trace(...command, "--help"), false);
    }
    assert.equal(await trace("contract", "describe"), true);
});

it("reads the current project, another directory and a pinned descriptor without Buf", async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "describe-contract-"));
    t.after(() => rmSync(cwd, { force: true, recursive: true }));
    const files = readdirSync(project);
    const current = await describe(project, []);
    assert.match(current, /service contract\.v1\.DefaultsService/);
    assert.match(current, /Inherited .*roles=\["service-role"\].*\(service\)/);
    assert.match(current, /Mixed .*resource action=/);
    assert.equal(await describe(cwd, ["--project", project]), current);
    assert.deepEqual(readdirSync(project), files);
    assert.deepEqual(readdirSync(cwd), []);
    const file = join(cwd, "release.binpb");
    await run(join(bin, "buf"), ["build", "--as-file-descriptor-set", "-o", file], { cwd: project });
    assert.equal(await describe(cwd, ["--descriptor", file], ""), current);
    const filtered = await describe(cwd, ["--descriptor", file, "--service", "contract.v1.DefaultsService"]);
    assert.deepEqual(filtered.match(/^service .+$/gm), ["service contract.v1.DefaultsService"]);
});

it("rejects ambiguous inputs and invalid selections before printing any description", async () => {
    for (const [args, pattern] of [
        [["--descriptor", "a", "--project", "."], /--project.*--descriptor/],
        [["--from", "localhost:1", "--project", "."], /--project.*--from/],
        [["--project", ".", "--project", "."], /--project/],
        [["--project"], /--project/],
        [["--service", "missing.Service"], /Unknown service "missing.Service". Available services: contract.v1.DefaultsService/],
        [["--timeout", "500"], /--timeout requires --from/],
    ] as const) {
        await assert.rejects(describe(project, [...args]), (error: Error & { code: number; stdout: string; stderr: string }) => {
            assert.equal(error.code, 1);
            assert.equal(error.stdout, "");
            assert.match(error.stderr, pattern);
            return true;
        });
    }
});
