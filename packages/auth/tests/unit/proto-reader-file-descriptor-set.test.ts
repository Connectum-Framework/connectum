/**
 * The authorization readers on a contract loaded from a FileDescriptorSet.
 *
 * A contract reaches a tool as a FileDescriptorSet (a file, or bytes from gRPC reflection),
 * and its descriptors then come from a registry built by `createFileRegistry`, not from
 * generated code. The options in such a set are unknown fields of `MethodOptions` /
 * `ServiceOptions`, and the option messages are built from the descriptor the reader passes
 * in, so the two ways of loading the same contract could in principle disagree. These tests
 * hold one contract, loaded both ways, against the readers: the same authorization, the same
 * origins and the same public and internal method lists.
 *
 * The expected values are read from the fixture at
 * `tests/fixtures/contract/proto/contract/v1/contract.proto`, not from what the reader returns.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import type { DescMethod, DescService } from "@bufbuild/protobuf";
import { createFileRegistry, type FileRegistry, fromBinary, getOption, isFieldSet } from "@bufbuild/protobuf";
import { FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { MethodAuthSchema, method_auth } from "#gen/connectum/auth/v1/options_pb.js";
import { type ExplainedMethodAuth, explainMethodAuth, getInternalMethods, getPublicMethods, type ResolvedMethodAuth, resolveMethodAuth } from "../../src/proto/reader.ts";
import { DefaultsService, OpenService, PlainService } from "../fixtures/contract/pb/contract/v1/contract_pb.ts";
import { buildContractFileDescriptorSet } from "../helpers/file-descriptor-set.ts";

/** The contract from generated code. */
const generatedServices = [DefaultsService, OpenService, PlainService];

let cachedRegistry: FileRegistry | undefined;

/** The same contract from a registry built out of its FileDescriptorSet. */
function loadedServices(): DescService[] {
    const registry = (cachedRegistry ??= createFileRegistry(fromBinary(FileDescriptorSetSchema, buildContractFileDescriptorSet())));
    return generatedServices.map((service) => {
        const loaded = registry.getService(service.typeName);
        assert.ok(loaded !== undefined, `${service.typeName} is missing from the descriptor set`);
        return loaded;
    });
}

/** Every method of the fixture, as "Service/Method", on the generated and on the loaded side. */
function methodPairs(): Array<{ key: string; generated: DescMethod; loaded: DescMethod }> {
    const loaded = loadedServices();
    const pairs: Array<{ key: string; generated: DescMethod; loaded: DescMethod }> = [];

    for (const service of generatedServices) {
        const loadedService = loaded.find((candidate) => candidate.typeName === service.typeName);
        assert.ok(loadedService !== undefined, `${service.typeName} is missing from the descriptor set`);

        for (const method of service.methods) {
            const loadedMethod: DescMethod | undefined = loadedService.method[method.localName];
            assert.ok(loadedMethod !== undefined, `${service.typeName}/${method.name} is missing from the descriptor set`);
            pairs.push({ key: `${service.typeName}/${method.name}`, generated: method, loaded: loadedMethod });
        }
    }

    return pairs;
}

/** The method of a pair whose key ends with `name`. */
function pairFor(name: string): { key: string; generated: DescMethod; loaded: DescMethod } {
    const pair = methodPairs().find((candidate) => candidate.key.endsWith(`/${name}`));
    assert.ok(pair !== undefined, `the fixture has no method named ${name}`);
    return pair;
}

/**
 * Where each field of every method comes from, read from the fixture:
 * `DefaultsService` declares `default_policy` and `default_requires`, `OpenService` declares
 * `public`, and `PlainService` declares nothing at the service level.
 */
const expectedOrigins: Record<string, ExplainedMethodAuth["origin"]> = {
    "contract.v1.DefaultsService/Inherited": { public: "none", internal: "none", requires: "service", policy: "service" },
    "contract.v1.DefaultsService/Overridden": { public: "none", internal: "none", requires: "method", policy: "method" },
    "contract.v1.DefaultsService/Mixed": { public: "none", internal: "none", requires: "method", policy: "service" },
    "contract.v1.DefaultsService/Internal": { public: "none", internal: "method", requires: "service", policy: "service" },
    "contract.v1.DefaultsService/EmptyRequires": { public: "none", internal: "none", requires: "method", policy: "service" },
    "contract.v1.DefaultsService/EmptyPolicy": { public: "none", internal: "none", requires: "service", policy: "service" },
    "contract.v1.OpenService/Inherited": { public: "service", internal: "none", requires: "none", policy: "none" },
    "contract.v1.OpenService/Closed": { public: "method", internal: "none", requires: "none", policy: "none" },
    "contract.v1.PlainService/Public": { public: "method", internal: "none", requires: "none", policy: "none" },
    "contract.v1.PlainService/Internal": { public: "none", internal: "method", requires: "none", policy: "none" },
    "contract.v1.PlainService/Roles": { public: "none", internal: "none", requires: "method", policy: "none" },
    "contract.v1.PlainService/Scopes": { public: "none", internal: "none", requires: "method", policy: "none" },
    "contract.v1.PlainService/Denied": { public: "none", internal: "none", requires: "none", policy: "method" },
    "contract.v1.PlainService/Nothing": { public: "none", internal: "none", requires: "none", policy: "none" },
};

describe("readers on a contract loaded from a FileDescriptorSet", () => {
    it("should resolve the same authorization for every method as the generated descriptors", () => {
        for (const { key, generated, loaded } of methodPairs()) {
            assert.strictEqual(loaded.name, generated.name);
            assert.deepStrictEqual(resolveMethodAuth(loaded), resolveMethodAuth(generated), `${key} resolves differently when loaded from a FileDescriptorSet`);
        }
    });

    it("should explain the same authorization and the same origins for every method", () => {
        for (const { key, generated, loaded } of methodPairs()) {
            assert.deepStrictEqual(explainMethodAuth(loaded), explainMethodAuth(generated), `${key} is explained differently when loaded from a FileDescriptorSet`);
        }
    });

    it("should list the same public methods", () => {
        const generated = getPublicMethods(generatedServices);
        const loaded = getPublicMethods(loadedServices());

        assert.ok(generated.length > 0, "the fixture declares no public method");
        assert.deepStrictEqual(loaded, generated);
    });

    it("should list the same internal methods", () => {
        const generated = getInternalMethods(generatedServices);
        const loaded = getInternalMethods(loadedServices());

        assert.ok(generated.length > 0, "the fixture declares no internal method");
        assert.deepStrictEqual(loaded, generated);
    });

    // The comparison can only show that the two ways agree. This holds the fixture to
    // what it is for: a field declared on the method only, on the service only, on both
    // with different values and on neither, for every field of the options.
    it("should have a case for every place the reader looks for a value", () => {
        const pairs = methodPairs();
        const expected: Record<string, ResolvedMethodAuth> = {
            "contract.v1.DefaultsService/Inherited": {
                public: false,
                internal: false,
                policy: "deny",
                policyInherited: true,
                requires: { roles: ["service-role"], scopes: ["service:read"] },
            },
            "contract.v1.DefaultsService/Overridden": {
                public: false,
                internal: false,
                policy: "allow",
                requires: { roles: ["method-role"], scopes: ["method:write"] },
            },
            "contract.v1.DefaultsService/Mixed": {
                public: false,
                internal: false,
                policy: "deny",
                policyInherited: true,
                resources: [{ action: "read", type: "document", idField: "id", typeField: undefined, types: [] }],
                requires: { roles: [], scopes: ["mixed:read"] },
            },
            "contract.v1.DefaultsService/Internal": {
                public: false,
                internal: true,
                policy: "deny",
                policyInherited: true,
                requires: { roles: ["service-role"], scopes: ["service:read"] },
            },
            "contract.v1.DefaultsService/EmptyRequires": {
                public: false,
                internal: false,
                policy: "deny",
                policyInherited: true,
                requires: { roles: [], scopes: [] },
            },
            "contract.v1.DefaultsService/EmptyPolicy": {
                public: false,
                internal: false,
                policy: "deny",
                policyInherited: true,
                requires: { roles: ["service-role"], scopes: ["service:read"] },
            },
            "contract.v1.OpenService/Inherited": { public: true, internal: false, policy: undefined, requires: undefined },
            "contract.v1.OpenService/Closed": { public: false, internal: false, policy: undefined, requires: undefined },
            "contract.v1.PlainService/Public": { public: true, internal: false, policy: undefined, requires: undefined },
            "contract.v1.PlainService/Internal": { public: false, internal: true, policy: undefined, requires: undefined },
            "contract.v1.PlainService/Roles": { public: false, internal: false, policy: undefined, requires: { roles: ["admin", "ops"], scopes: [] } },
            "contract.v1.PlainService/Scopes": { public: false, internal: false, policy: undefined, requires: { roles: [], scopes: ["read", "write"] } },
            "contract.v1.PlainService/Denied": { public: false, internal: false, policy: "deny", requires: undefined },
            "contract.v1.PlainService/Nothing": { public: false, internal: false, policy: undefined, requires: undefined },
        };

        for (const [key, resolved] of Object.entries(expected)) {
            const pair = pairs.find((candidate) => candidate.key === key);
            assert.ok(pair !== undefined, `${key} is missing from the fixture`);
            assert.deepStrictEqual(resolveMethodAuth(pair.generated), resolved, `${key} (generated)`);
            assert.deepStrictEqual(resolveMethodAuth(pair.loaded), resolved, `${key} (loaded)`);
        }

        for (const pair of pairs) {
            assert.ok(pair.key in expected, `${pair.key} has no expected authorization; extend the fixture table`);
        }
    });

    it("should report the origin of every method from the fixture on both sides", () => {
        for (const { key, generated, loaded } of methodPairs()) {
            assert.ok(key in expectedOrigins, `${key} has no expected origin; extend the fixture table`);
            assert.deepStrictEqual(explainMethodAuth(generated).origin, expectedOrigins[key], `${key} (generated)`);
            assert.deepStrictEqual(explainMethodAuth(loaded).origin, expectedOrigins[key], `${key} (loaded)`);
        }
    });

    // `requires {}` is present, so it replaces the service default as a whole: the method
    // admits any authenticated caller instead of requiring the service roles.
    it("should read an empty requires as a method-level requirement on both sides", () => {
        const { key, generated, loaded } = pairFor("EmptyRequires");

        for (const [side, method] of [
            ["generated", generated],
            ["loaded", loaded],
        ] as const) {
            // The fixture really declares the empty message; without that presence the
            // method would simply inherit the service default.
            assert.strictEqual(isFieldSet(getOption(method, method_auth), MethodAuthSchema.field.requires), true, `${key} (${side}): requires is not present`);

            const explained = explainMethodAuth(method);
            assert.strictEqual(explained.origin.requires, "method", `${key} (${side})`);
            assert.deepStrictEqual(explained.resolved.requires, { roles: [], scopes: [] }, `${key} (${side})`);
            assert.strictEqual(explained.resolved.policy, "deny", `${key} (${side}): the policy still comes from the service`);
        }
    });

    // An empty policy is present but names no policy, so the value and the origin come from
    // the service. Proto2 keeps the field's presence, which the first assertion shows.
    it("should keep the service policy when the method declares an empty one on both sides", () => {
        const { key, generated, loaded } = pairFor("EmptyPolicy");

        for (const [side, method] of [
            ["generated", generated],
            ["loaded", loaded],
        ] as const) {
            assert.strictEqual(isFieldSet(getOption(method, method_auth), MethodAuthSchema.field.policy), true, `${key} (${side}): policy is not present`);

            const explained = explainMethodAuth(method);
            assert.strictEqual(explained.origin.policy, "service", `${key} (${side})`);
            assert.strictEqual(explained.resolved.policy, "deny", `${key} (${side})`);
        }
    });
});
