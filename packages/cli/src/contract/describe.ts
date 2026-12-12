import type { DescMethod, FileRegistry } from "@bufbuild/protobuf";
import { isFieldSet } from "@bufbuild/protobuf";
import { MethodOptions_IdempotencyLevel, MethodOptionsSchema } from "@bufbuild/protobuf/wkt";
import { explainMethodAuth } from "@connectum/auth/proto";
import { explainTopicName } from "@connectum/events";
import { CliError } from "../utils/cliError.ts";

function describeMethod(method: DescMethod): string {
    const { resolved, origin } = explainMethodAuth(method);
    const { topic, origin: topicOrigin } = explainTopicName(method);
    const { options } = method.proto;
    const idempotency = options && isFieldSet(options, MethodOptionsSchema.field.idempotencyLevel) ? MethodOptions_IdempotencyLevel[method.idempotency] : "none";
    const requirements = resolved.requires === undefined ? "none" : `roles=${JSON.stringify(resolved.requires.roles)} scopes=${JSON.stringify(resolved.requires.scopes)}`;
    const facts = [
        `${method.name} (${method.methodKind})`,
        `idempotency=${idempotency}`,
        `public=${resolved.public} (${origin.public})`,
        `internal=${resolved.internal} (${origin.internal})`,
        `requires=${requirements} (${origin.requires})`,
        `policy=${resolved.policy ?? "default"} (${origin.policy})`,
    ];
    for (const rule of resolved.resources ?? []) {
        const type = rule.type === undefined ? `type_field=${rule.typeField} types=${JSON.stringify(rule.types)}` : `type=${JSON.stringify(rule.type)}`;
        facts.push(`resource action=${JSON.stringify(rule.action)} id_field=${rule.idField} ${type} (method)`);
    }
    // A descriptor cannot say whether the application registered the method with an event router.
    facts.push(`topic if handled as event=${JSON.stringify(topic)} (${topicOrigin})`);
    return facts.join(" | ");
}

/** Describe only the services exposed by the source, preserving their order and the order of methods. */
export function describeContract(source: { registry: FileRegistry; services: string[] }, service?: string): string {
    const { registry, services } = source;
    if (service !== undefined && !services.includes(service)) {
        throw new CliError(`Unknown service ${JSON.stringify(service)}. Available services: ${services.join(", ") || "(none)"}.`);
    }
    const lines: string[] = [];
    for (const name of service === undefined ? services : [service]) {
        const descriptor = registry.getService(name);
        if (!descriptor) {
            throw new CliError(`Missing descriptor for service ${JSON.stringify(name)}.`);
        }
        lines.push(`service ${descriptor.typeName}`);
        for (const method of descriptor.methods) {
            try {
                lines.push(`  ${describeMethod(method)}`);
            } catch (cause) {
                throw new CliError(`Cannot resolve contract options for ${name}/${method.name}. Check the method and service options.`, { cause });
            }
        }
    }
    return lines.join("\n");
}
