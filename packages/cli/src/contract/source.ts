import { constants } from "node:buffer";
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { createFileRegistry, type FileRegistry, fromBinary } from "@bufbuild/protobuf";
import { FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { normalizeServerUrl } from "../commands/proto-sync.ts";
import { CliError } from "../utils/cliError.ts";
import { DEFAULT_REFLECTION_TIMEOUT_MS, fetchReflectionData, isValidReflectionTimeout, MAX_REFLECTION_TIMEOUT_MS } from "../utils/reflection.ts";

type SourceOptions = {
    project?: string | undefined;
    descriptor?: string | undefined;
    from?: string | undefined;
    timeoutMs?: number | undefined;
};

const run = promisify(execFile);

async function buildProject(cwd: string): Promise<Uint8Array> {
    const config = await stat(join(cwd, "buf.yaml")).catch(() => undefined);
    if (!config?.isFile()) {
        throw new CliError("No readable buf.yaml in the project directory. Run from a Buf project or supply --project or --descriptor.");
    }
    try {
        // A descriptor set includes imports and can exceed execFile's default output limit.
        const { stdout } = await run("buf", ["build", "--as-file-descriptor-set", "-o", "-"], { cwd, encoding: "buffer", maxBuffer: constants.MAX_LENGTH });
        return stdout;
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            throw new CliError("Cannot run buf. Install the Buf CLI and make it available on PATH.");
        }
        throw new CliError("Cannot build the Buf project. Run buf build in the project directory for diagnostics.");
    }
}

async function reflect(from: string, timeoutMs = DEFAULT_REFLECTION_TIMEOUT_MS) {
    if (!isValidReflectionTimeout(timeoutMs)) {
        throw new CliError(`--timeout must be an integer from 1 to ${MAX_REFLECTION_TIMEOUT_MS} ms.`);
    }
    let url: URL;
    try {
        url = new URL(normalizeServerUrl(from));
    } catch {
        throw new CliError("Invalid --from address. Use host:port, http://... or https://...");
    }
    try {
        // A reflected file can declare services that the server does not mount.
        const { registry, services } = await fetchReflectionData(url.href, { timeoutMs });
        return { registry, services };
    } catch (error) {
        // Remote error text and the full URL can both contain credentials.
        if (error instanceof CliError && error.cause instanceof ConnectError && error.cause.code === Code.DeadlineExceeded) {
            throw new CliError(`Reflection request to ${url.origin} timed out after ${timeoutMs} ms. Check the endpoint or raise --timeout.`);
        }
        throw new CliError(`Cannot read the contract through reflection at ${url.origin}. Check the gRPC endpoint and reflection support.`);
    }
}

/** Load the services declared by a descriptor set or advertised by a running server. */
export async function loadContract(options: SourceOptions): Promise<{ registry: FileRegistry; services: string[] }> {
    const { project, descriptor, from, timeoutMs } = options;
    const sources = [project, descriptor, from].filter((value) => value !== undefined);
    if (sources.length > 1) throw new CliError("Choose only one contract source: --project, --descriptor or --from.");
    if (sources.some((value) => !value.trim())) throw new CliError("The value of --project, --descriptor or --from must not be empty.");
    if (from !== undefined) return reflect(from, timeoutMs);

    const source = descriptor === undefined ? "the Buf project" : `descriptor ${JSON.stringify(basename(descriptor))}`;
    const bytes =
        descriptor === undefined
            ? await buildProject(project ?? process.cwd())
            : await readFile(descriptor).catch(() => {
                  throw new CliError(`Cannot read ${source}. Check the file path and permissions.`);
              });
    try {
        const set = fromBinary(FileDescriptorSetSchema, bytes);
        if (!set.file.length) throw new CliError(`No files in the FileDescriptorSet from ${source}.`);
        const registry = createFileRegistry(set);
        const services = [...registry.files].flatMap((file) => file.services.map((service) => service.typeName));
        return { registry, services };
    } catch (error) {
        if (error instanceof CliError) throw error;
        throw new CliError(`Cannot load ${source}. Expected a binary FileDescriptorSet with all imports.`);
    }
}
