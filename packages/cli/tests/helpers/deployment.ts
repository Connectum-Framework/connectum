import { createFileRegistry, type DescMethod, type FileRegistry, fromBinary } from "@bufbuild/protobuf";
import { FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { resolveMethodAuth } from "../../../auth/src/proto/reader.ts";
import type { ReflectionResult } from "../../src/utils/reflection.ts";

function sorted(values: readonly string[]) {
    return [...new Set(values)].sort();
}

function signature(method: DescMethod) {
    const auth = resolveMethodAuth(method);
    return JSON.stringify({
        kind: method.methodKind,
        input: method.input.typeName,
        output: method.output.typeName,
        public: auth.public,
        internal: auth.internal,
        policy: auth.policy,
        policyInherited: auth.policyInherited === true,
        requires: auth.requires && { roles: sorted(auth.requires.roles), scopes: sorted(auth.requires.scopes) },
        resources: (auth.resources ?? []).map((rule) => ({ ...rule, types: sorted(rule.types) })),
    });
}

function surface(registry: FileRegistry, name: string) {
    const service = registry.getService(name);
    if (!service) throw new Error(`Missing descriptor for ${name}`);
    return new Map(service.methods.map((method) => [method.name, signature(method)]));
}

/** Unreadable descriptors and options must fail the check before reporting any differences. */
export function compareDeployment(release: Uint8Array, target: ReflectionResult, name: string): string[] {
    const expected = surface(createFileRegistry(fromBinary(FileDescriptorSetSchema, release)), name);
    // Imported files can declare services that the instance never mounted.
    if (!target.services.includes(name)) return [`${name}: not advertised`];
    const observed = surface(target.registry, name);
    const differences: string[] = [];
    for (const rpc of sorted([...expected.keys(), ...observed.keys()])) {
        const before = expected.get(rpc);
        const after = observed.get(rpc);
        if (before !== after) differences.push(`${name}/${rpc}: expected ${before ?? "absent"}, observed ${after ?? "absent"}`);
    }
    return differences;
}
