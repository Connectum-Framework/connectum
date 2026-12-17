import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const buf = join(root, "node_modules/.bin/buf");
let cached: Uint8Array | undefined;

/** Build the same local options and contract as fixtures:generate, once per test process. */
export function buildContractFileDescriptorSet(): Uint8Array {
    if (cached !== undefined) {
        return cached;
    }

    const run = spawnSync(buf, ["build", ".", "--config", "tests/fixtures/contract/buf.yaml", "--as-file-descriptor-set", "-o", "-"], { cwd: root, timeout: 60_000 });
    if (run.error !== undefined) {
        throw new Error(`buf could not run (${buf}): ${run.error.message}`);
    }
    if (run.status !== 0) {
        throw new Error(`buf build failed (status ${run.status ?? run.signal}): ${run.stderr.toString()}`);
    }

    cached = run.stdout;
    return cached;
}
