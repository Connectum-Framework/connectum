/**
 * @connectum/cli
 *
 * CLI tools for Connectum framework.
 *
 * Commands:
 * - connectum init                 -- Scaffold a new Connectum project
 * - connectum contract describe    -- Inspect RPC options and their origins
 * - connectum contract check-deployment -- Compare a selected service with a running instance
 * - connectum proto sync           -- Sync proto types from a running server via reflection
 * - connectum generate service     -- Scaffold a service with empty handlers
 *
 * @module @connectum/cli
 * @mergeModuleWith <project>
 */

import { readFileSync } from "node:fs";
import { defineCommand, runMain } from "citty";
import { contractCommand } from "./commands/contract.ts";
import { generateServiceCommand } from "./commands/generate-service.ts";
import { initCommand } from "./commands/init.ts";
import { protoSyncCommand } from "./commands/proto-sync.ts";

// Read the version from package.json so `connectum --version` always reports the
// real published release instead of a hand-maintained (and drift-prone) string.
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const main = defineCommand({
    meta: {
        name: "connectum",
        version,
        description: "CLI tools for Connectum gRPC/ConnectRPC framework",
    },
    subCommands: {
        contract: contractCommand,
        init: initCommand,
        proto: defineCommand({
            meta: {
                name: "proto",
                description: "Proto management commands",
            },
            subCommands: {
                sync: protoSyncCommand,
            },
        }),
        generate: defineCommand({
            meta: {
                name: "generate",
                description: "Code generation / scaffolding commands",
            },
            subCommands: {
                service: generateServiceCommand,
            },
        }),
    },
});

runMain(main);
