// Release publish-boundary gate — orchestrator.
//
// Validates the framework AS A THIRD-PARTY CONSUMER experiences it, against the
// PACKED artifacts (never src/ or in-workspace dist/). Sets up a throwaway
// consumer from ./fixture, installs every published @connectum/* package from
// either a pkg-pr-new preview (pinned to a commit SHA) or local pnpm-packed
// tarballs, generates the service catalog, then runs the publish-boundary
// checks, the behavioral smoke and the single-copy check for protobuf / Connect.
//
// Usage:
//   node scripts/release-gate/run.mjs --mode preview --ref <sha>   # pkg-pr-new
//   node scripts/release-gate/run.mjs --mode pack                  # local tarballs
//
// Exit code is non-zero if any check fails.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPackedManifest } from "../lib/pack-workspace.mjs";
import { candidateProblems, collectParticipants, singleCopyProblems } from "../lib/runtime-participants.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const FIXTURE = join(HERE, "fixture");
const WORK = join(REPO, ".gate-work");

// Published packages (order irrelevant). Keep in sync with packages/*.
const PKGS = [
    "core",
    "auth",
    "interceptors",
    "healthcheck",
    "protoc-gen-catalog",
    "reflection",
    "cli",
    "otel",
    "testing",
    "test-fixtures",
    "events",
    "events-nats",
    "events-kafka",
    "events-redis",
    "events-amqp",
];

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}
const mode = arg("mode") ?? "preview";
const ref = arg("ref");

function sh(cmd, args, opts = {}) {
    const r = spawnSync(cmd, args, { stdio: "inherit", cwd: WORK, ...opts });
    return r.status ?? 1;
}
function die(msg) {
    console.error(`release-gate: ${msg}`);
    process.exit(1);
}

// --- 1. fresh workdir from the fixture ---
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
cpSync(FIXTURE, WORK, { recursive: true });
if (process.argv.includes("--workspace-connect")) {
    const manifest = join(WORK, "package.json");
    const consumer = JSON.parse(readFileSync(manifest, "utf8"));
    for (const name of ["@connectrpc/connect", "@connectrpc/connect-node"]) {
        const installed = join(REPO, "packages/core/node_modules", name, "package.json");
        consumer.dependencies[name] = JSON.parse(readFileSync(installed, "utf8")).version;
        console.log(`Testing ${name}@${consumer.dependencies[name]}`);
    }
    writeFileSync(manifest, JSON.stringify(consumer, null, 2));
}

// --- 2. overrides: every @connectum/* → packed artifact ---
let target;
let overrideLines;
/** Pack mode only: the manifest inside each tarball, which the installed copy must equal. */
const packedManifests = new Map();
if (mode === "preview") {
    if (!ref) die("--mode preview requires --ref <commit-sha> (pkg-pr-new is pinned to a SHA, never a moving tag)");
    target = `pkg-pr-new @${ref}`;
    overrideLines = PKGS.map((p) => `  '@connectum/${p}': 'https://pkg.pr.new/Connectum-Framework/connectum/@connectum/${p}@${ref}'`);
} else if (mode === "pack") {
    target = "local pnpm pack";
    const tarDir = join(WORK, "tarballs");
    mkdirSync(tarDir, { recursive: true });
    if (sh("pnpm", ["-w", "build"], { cwd: REPO })) die("workspace build failed");
    for (const p of PKGS) {
        if (sh("pnpm", ["pack", "--pack-destination", tarDir], { cwd: join(REPO, "packages", p) })) die(`pnpm pack failed for ${p}`);
    }
    const tarballs = readdirSync(tarDir);
    const find = (p) => {
        // `connectum-${p}-` is a PREFIX of sibling names (connectum-events- is a
        // prefix of connectum-events-kafka-), so anchor on the version digit that
        // follows the package name: `connectum-events-1...` vs `connectum-events-kafka-1...`.
        const re = new RegExp(`^connectum-${p}-\\d`);
        const hit = tarballs.find((f) => re.test(f));
        if (!hit) die(`no tarball produced for @connectum/${p}`);
        return join(tarDir, hit);
    };
    overrideLines = PKGS.map((p) => `  '@connectum/${p}': 'file:${find(p)}'`);
    for (const p of PKGS) packedManifests.set(`@connectum/${p}`, readPackedManifest(find(p)));
} else {
    die(`unknown --mode '${mode}' (expected preview|pack)`);
}

// pkg-pr-new tarballs cross-reference each other via pkg.pr.new URLs (exotic
// subdeps), which pnpm 11 blocks by default; buf downloads its binary in a
// build script. Allow both for this isolated consumer.
const ws = [
    "packages:",
    "  - '.'",
    "blockExoticSubdeps: false",
    "allowBuilds:",
    "  '@bufbuild/buf': true",
    "  esbuild: true",
    "  protobufjs: true",
    "overrides:",
    ...overrideLines,
    "",
].join("\n");
writeFileSync(join(WORK, "pnpm-workspace.yaml"), ws);
console.log(`release-gate: target = ${target}`);

// --- 3. install + generate the catalog (codegen check) ---
if (sh("pnpm", ["install", "--no-frozen-lockfile"])) die("consumer install failed");
if (sh("pnpm", ["exec", "buf", "generate"])) die("catalog codegen (buf generate) failed");

// --- 4. run the checks (cwd = workdir, so imports resolve from the packed install) ---
const env = { ...process.env, GATE_TARGET: target };
const checks = [
    ["export-map + .d.ts graph (oracle)", ["node", "checks/oracle.mjs"]],
    ["value-export completeness", ["node", "checks/completeness.mjs"]],
    ["runtime importability", ["node", "checks/runtime-import.mjs"]],
    ["one module instance per package", ["node", "checks/module-identity.mjs"]],
    ["exported error class names", ["node", "checks/class-names.mjs"]],
    ["node: builtin prefixes", ["node", "checks/builtins.mjs"]],
    ["manifest metadata", ["node", "checks/manifest-metadata.mjs"]],
    ["consumer usage type-check", ["node", "checks/usage-typecheck.mjs"]],
    ["packed resilience cancellation", ["node", "--test", "checks/resilience-cancellation.mjs"]],
    ["generated EventBus type-check", ["node", "checks/generated-eventbus.mjs"]],
    // Node 22.13 supports native type stripping behind an explicit flag. Keep
    // the consumer-floor cell on the exact documented version instead of
    // relying on the later Node 22 release that enabled it by default.
    ["behavioral smoke", ["node", "--experimental-strip-types", "src/smoke.ts"]],
];
const failed = [];
for (const [label, [cmd, ...args]] of checks) {
    console.log(`\n=== ${label} ===`);
    if (sh(cmd, args, { env })) failed.push(label);
}

// The fixture pins @bufbuild/protobuf, @connectrpc/connect and @connectrpc/connect-node
// inside the framework's peer ranges, and this consumer has no workspace override for
// them, so the published peers must leave exactly one copy of each among the runtime
// participants. In pack mode the installed @connectum/* copies must also be the tarballs
// just packed — an override that silently fell back to the registry would otherwise pass.
{
    const label = "single copy of protobuf / Connect";
    console.log(`\n=== ${label} ===`);
    const participants = collectParticipants(WORK);
    const problems = [...singleCopyProblems(participants), ...(mode === "pack" ? candidateProblems(participants, packedManifests) : [])];
    for (const p of problems) console.error(`  ${p}`);
    if (problems.length > 0) failed.push(label);
    else if (mode === "pack") console.log("  one copy of each; every @connectum/* participant is the build under test");
    // Preview tarballs are fetched by URL override, so provenance is not compared here.
    else console.log("  one copy of each");
}

// --- 5. verdict ---
console.log(`\n=== release-gate verdict (${target}) ===`);
if (failed.length === 0) {
    console.log("PASS — publish boundary + behavioral smoke green");
    process.exit(0);
}
console.log(`FAIL — ${failed.length} check(s) failed: ${failed.join(", ")}`);
process.exit(1);
