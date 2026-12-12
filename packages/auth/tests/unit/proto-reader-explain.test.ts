/**
 * Unit tests for explainMethodAuth().
 *
 * The resolved authorization of a method and, for each field, where it comes from:
 * the method's own option, the service default, or neither. Built with the same fake
 * descriptors as the reader tests, so the cases read the same way.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import type { ExplainedMethodAuth } from "../../src/proto/reader.ts";
import { explainMethodAuth, resolveMethodAuth } from "../../src/proto/reader.ts";
import { createFakeMethod, createFakeService, createMethodOptions, createServiceOptions } from "../helpers/proto-test-helpers.ts";

/** Origins of a method that inherits every field. */
const fromService: ExplainedMethodAuth["origin"] = { public: "service", internal: "service", requires: "service", policy: "service" };

/** Origins of a method whose option declares every field. */
const fromMethod: ExplainedMethodAuth["origin"] = { public: "method", internal: "method", requires: "method", policy: "method" };

/** Origins of a method that declares nothing at either level. */
const fromNeither: ExplainedMethodAuth["origin"] = { public: "none", internal: "none", requires: "none", policy: "none" };

describe("explainMethodAuth()", () => {
    it("should report every field as declared on the method when only the method declares", () => {
        const method = createFakeMethod(
            createFakeService(),
            "OwnRules",
            createMethodOptions({ public: true, policy: "allow", requires: { roles: ["admin"] } }),
            { register: true },
        );

        const explained = explainMethodAuth(method);

        assert.deepStrictEqual(explained.origin, { ...fromMethod, internal: "none" });
        assert.deepStrictEqual(explained.resolved, resolveMethodAuth(method));
    });

    it("should report every field as inherited when only the service declares", () => {
        const service = createFakeService({
            serviceOptions: createServiceOptions({ public: true, defaultPolicy: "deny", defaultRequires: { roles: ["user"] } }),
        });
        const method = createFakeMethod(service, "Inherits", undefined, { register: true });

        const explained = explainMethodAuth(method);

        assert.deepStrictEqual(explained.origin, { ...fromService, internal: "none" });
        assert.strictEqual(explained.resolved.public, true);
        assert.strictEqual(explained.resolved.policy, "deny");
        assert.deepStrictEqual([...(explained.resolved.requires?.roles ?? [])], ["user"]);
    });

    it("should report every field as coming from neither level when nothing declares it", () => {
        const method = createFakeMethod(createFakeService(), "Plain", undefined, { register: true });

        const explained = explainMethodAuth(method);

        assert.deepStrictEqual(explained.origin, fromNeither);
        assert.deepStrictEqual(explained.resolved, resolveMethodAuth(method));
        assert.strictEqual(explained.resolved.public, false);
        assert.strictEqual(explained.resolved.internal, false);
        assert.strictEqual(explained.resolved.policy, undefined);
        assert.strictEqual(explained.resolved.requires, undefined);
    });

    it("should take the field from the method when both levels declare it with different values", () => {
        const service = createFakeService({
            serviceOptions: createServiceOptions({ defaultPolicy: "deny", defaultRequires: { roles: ["service-role"] } }),
        });
        const method = createFakeMethod(service, "Overrides", createMethodOptions({ policy: "allow", requires: { roles: ["method-role"] } }), { register: true });

        const explained = explainMethodAuth(method);

        assert.strictEqual(explained.origin.policy, "method");
        assert.strictEqual(explained.resolved.policy, "allow");
        assert.strictEqual(explained.origin.requires, "method");
        assert.deepStrictEqual([...(explained.resolved.requires?.roles ?? [])], ["method-role"]);
    });

    // The merge is per field, so one method can take one field from itself and another
    // from the service; the origin of each has to be reported on its own.
    it("should report mixed origins when the method declares requires and the service the policy", () => {
        const service = createFakeService({ serviceOptions: createServiceOptions({ defaultPolicy: "deny" }) });
        const method = createFakeMethod(service, "Mixed", createMethodOptions({ requires: { scopes: ["read"] } }), { register: true });

        const explained = explainMethodAuth(method);

        assert.deepStrictEqual(explained.origin, { public: "none", internal: "none", requires: "method", policy: "service" });
        assert.strictEqual(explained.resolved.policy, "deny");
        assert.deepStrictEqual([...(explained.resolved.requires?.scopes ?? [])], ["read"]);
    });

    // A field set to false is still set: the method's own `public: false` closes a service
    // that is open as a whole, and the origin says so instead of naming the service.
    it("should report public: false on the method as coming from the method", () => {
        const service = createFakeService({ serviceOptions: createServiceOptions({ public: true }) });
        const method = createFakeMethod(service, "Closed", createMethodOptions({ public: false }), { register: true });

        const explained = explainMethodAuth(method);

        assert.strictEqual(explained.origin.public, "method");
        assert.strictEqual(explained.resolved.public, false);
    });

    it("should report internal from the method and the remaining fields from the service", () => {
        const service = createFakeService({ serviceOptions: createServiceOptions({ defaultPolicy: "deny" }) });
        const method = createFakeMethod(service, "Trusted", createMethodOptions({ internal: true }), { register: true });

        const explained = explainMethodAuth(method);

        assert.deepStrictEqual(explained.origin, { public: "none", internal: "method", requires: "none", policy: "service" });
        assert.strictEqual(explained.resolved.internal, true);
    });

    it("should return the same resolved object as resolveMethodAuth", () => {
        const method = createFakeMethod(createFakeService(), "Shared", createMethodOptions({ public: true }), { register: true });

        assert.strictEqual(explainMethodAuth(method).resolved, resolveMethodAuth(method));
        assert.strictEqual(explainMethodAuth(method), explainMethodAuth(method));
    });

    it("should reject an invalid policy with the same error as resolveMethodAuth and not cache it", () => {
        const method = createFakeMethod(createFakeService(), "Typo", createMethodOptions({ policy: "alow" }), { register: true });

        const fromResolve = captureError(() => resolveMethodAuth(method));
        const fromExplain = captureError(() => explainMethodAuth(method));

        assert.ok(fromResolve instanceof Error, "resolveMethodAuth did not throw");
        assert.strictEqual(fromExplain.message, fromResolve.message);
        assert.ok(fromExplain.message.includes('"alow"'), fromExplain.message);
        // A failed resolution is not cached: the next call has to fail again.
        assert.throws(() => explainMethodAuth(method), /"alow"/);
    });

    it("should reject a method that is both public and internal with the same error as resolveMethodAuth and not cache it", () => {
        const method = createFakeMethod(createFakeService(), "Both", createMethodOptions({ public: true, internal: true }), { register: true });

        const fromResolve = captureError(() => resolveMethodAuth(method));
        const fromExplain = captureError(() => explainMethodAuth(method));

        assert.ok(fromResolve instanceof Error, "resolveMethodAuth did not throw");
        assert.strictEqual(fromExplain.message, fromResolve.message);
        assert.ok(fromExplain.message.includes("public: true, internal: false"), fromExplain.message);
        assert.throws(() => explainMethodAuth(method), /public: true, internal: false/);
    });
});

/** Run `fn` and return the error it threw, failing the test if it threw nothing. */
function captureError(fn: () => unknown): Error {
    try {
        fn();
    } catch (error) {
        assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`);
        return error;
    }
    assert.fail("expected the call to throw");
}
