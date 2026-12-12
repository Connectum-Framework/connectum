import { defineCommand } from "citty";
import { loadContract } from "../contract/source.ts";
import { CliError } from "../utils/cliError.ts";
import { assertKnownFlags } from "../utils/flags.ts";
import { DEFAULT_REFLECTION_TIMEOUT_MS } from "../utils/reflection.ts";
import { normalizeServerUrl, parseTimeoutOption } from "./proto-sync.ts";

const flags = {
    project: { type: "string", description: "Buf project directory (default: current directory)" },
    descriptor: { type: "string", description: "Binary FileDescriptorSet with imports instead of a Buf project" },
    from: { type: "string", description: "Read a running server through gRPC reflection" },
    service: { type: "string", description: "Fully qualified service name" },
    timeout: { type: "string", description: `Milliseconds per reflection request (default: ${DEFAULT_REFLECTION_TIMEOUT_MS})` },
} as const;

function checkArguments(name: string, args: Record<string, unknown>, rawArgs: string[]) {
    assertKnownFlags(`connectum contract ${name}`, args, rawArgs, flags);
    if (Array.isArray(args._) && args._.length) throw new CliError("Unexpected positional arguments.");
    for (const key of Object.keys(flags)) {
        const value = args[key];
        if (value !== undefined && (typeof value !== "string" || !value.trim() || value.startsWith("--"))) {
            throw new CliError(`--${key} requires a value.`);
        }
        if (rawArgs.filter((arg) => arg.split("=")[0] === `--${key}`).length > 1) throw new CliError(`Provide --${key} only once.`);
    }
    if (args.timeout !== undefined && args.from === undefined) throw new CliError("--timeout requires --from.");
}

async function reportFailure(error: unknown, code: number): Promise<never> {
    const message = error instanceof Error ? error.message : "Cannot read contract.";
    await new Promise<void>((resolve) => process.stderr.write(`Error: ${message}\n`, () => resolve()));
    process.exit(code);
}

const describe = defineCommand({
    meta: { name: "describe", description: "Show RPCs and the origins of resolved contract options" },
    args: flags,
    async run({ args, rawArgs }) {
        try {
            checkArguments("describe", args, rawArgs);
            const source = await loadContract({ project: args.project, descriptor: args.descriptor, from: args.from, timeoutMs: parseTimeoutOption(args.timeout) });
            const { describeContract } = await import("../contract/describe.ts");
            console.log(describeContract(source, args.service));
        } catch (error) {
            await reportFailure(error, 1);
        }
    },
});

const checkDeployment = defineCommand({
    meta: { name: "check-deployment", description: "Compare a service with its deployed contract (requires --from and --service)" },
    args: flags,
    async run({ args, rawArgs }) {
        try {
            checkArguments("check-deployment", args, rawArgs);
            if (!args.from) throw new CliError("--from is required for check-deployment.");
            if (!args.service) throw new CliError("--service is required for check-deployment.");
            if (args.project && args.descriptor) throw new CliError("Choose only one reference: --project or --descriptor.");
            const timeoutMs = parseTimeoutOption(args.timeout);
            const reference = await loadContract({ project: args.project, descriptor: args.descriptor });
            if (!reference.services.includes(args.service)) throw new CliError(`Unknown reference service ${JSON.stringify(args.service)}.`);
            const target = await loadContract({ from: args.from, timeoutMs });
            const { compareDeployment } = await import("../contract/deployment.ts");
            const differences = compareDeployment(reference.registry, target, args.service);
            const scope = `${args.service} at ${new URL(normalizeServerUrl(args.from)).origin}`;
            if (differences.length > 0) {
                console.error(`Contract differs for ${scope}\n${differences.join("\n")}`);
                process.exitCode = 1;
            } else {
                console.log(`RPC signatures and declared access match for ${scope}`);
            }
        } catch (error) {
            await reportFailure(error, 2);
        }
    },
});

export const contractCommand = defineCommand({
    meta: { name: "contract", description: "Inspect protobuf service contracts" },
    subCommands: { describe, "check-deployment": checkDeployment },
});
