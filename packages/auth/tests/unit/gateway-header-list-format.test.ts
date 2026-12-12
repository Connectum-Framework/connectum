/**
 * How the gateway interceptor reads a roles or scopes header in the format the deployment declared.
 *
 * Gateways forward a list claim in different shapes: Envoy `claim_to_headers` sends an array as
 * base64 of its JSON, Oathkeeper templates produce `[a b]`, a hand-written gateway sends a comma
 * list. Each format is checked with a value that fits it and one that does not; a value that does
 * not fit must end the call with `Unauthenticated` naming the header and not echoing the value.
 * Nothing here is a function mapping: a header mapping is a name, or a name with a format.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { Code } from "@connectrpc/connect";
import { assertConnectError, createMockRequest } from "@connectum/testing";
import { getAuthContext } from "../../src/context.ts";
import { createGatewayAuthInterceptor } from "../../src/gateway-auth-interceptor.ts";
import type { AuthContext, GatewayHeaderFormat, GatewayListHeader } from "../../src/types.ts";

const SECRET = "gateway-secret";

interface Sent {
    readonly roles?: string;
    readonly scopes?: string;
}

interface Declared {
    readonly roles?: GatewayListHeader;
    readonly scopes?: GatewayListHeader;
}

/** Run a trusted request that carries `sent` and report the identity the handler saw, or the failure. */
async function call(declared: Declared, sent: Sent, options: { propagateHeaders?: boolean } = {}): Promise<{ identity?: AuthContext | undefined; failure?: unknown; headers: Headers; reached: boolean }> {
    const interceptor = createGatewayAuthInterceptor({
        headerMapping: { subject: "x-user-id", ...declared },
        trustSource: { header: "x-gateway-secret", expectedValues: [SECRET] },
        propagateHeaders: options.propagateHeaders ?? false,
    });
    const req = createMockRequest({ service: "t.v1.S", method: "M" });
    req.header.set("x-gateway-secret", SECRET);
    req.header.set("x-user-id", "u1");
    const rolesHeader = typeof declared.roles === "string" ? declared.roles : declared.roles?.header;
    const scopesHeader = typeof declared.scopes === "string" ? declared.scopes : declared.scopes?.header;
    if (sent.roles !== undefined && rolesHeader) req.header.set(rolesHeader, sent.roles);
    if (sent.scopes !== undefined && scopesHeader) req.header.set(scopesHeader, sent.scopes);
    let identity: AuthContext | undefined;
    let reached = false;
    try {
        await interceptor((async () => {
            reached = true;
            identity = getAuthContext();
            return { message: {} };
        }) as never)(req);
    } catch (failure) {
        return { failure, headers: req.header, reached };
    }
    return { identity, headers: req.header, reached };
}

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const b64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

function assertRefusedNaming(outcome: { failure?: unknown; reached: boolean }, header: string, secret?: string): void {
    assert.strictEqual(outcome.reached, false, "the handler must not run");
    assertConnectError(outcome.failure, Code.Unauthenticated);
    const message = (outcome.failure as Error).message;
    assert.ok(message.includes(header), `the message must name the header: ${message}`);
    if (secret) assert.ok(!message.includes(secret), `the message must not echo the value: ${message}`);
}

describe("auto format (a bare header name)", () => {
    it("reads a JSON array of roles", async () => {
        const { identity } = await call({ roles: "x-roles" }, { roles: '["admin","editor"]' });
        assert.deepStrictEqual(identity?.roles, ["admin", "editor"]);
    });

    it("reads a comma-separated list of roles, trimming the items", async () => {
        const { identity } = await call({ roles: "x-roles" }, { roles: "admin, editor ,, viewer" });
        assert.deepStrictEqual(identity?.roles, ["admin", "editor", "viewer"]);
    });

    it("drops non-string entries of a JSON array, as it always did", async () => {
        const { identity } = await call({ roles: "x-roles" }, { roles: '["admin",7,null]' });
        assert.deepStrictEqual(identity?.roles, ["admin"]);
    });

    for (const scalar of ["123", "true", "null", '"admin"']) {
        it(`a JSON scalar (${scalar}) stays a single role, so a role named like a literal is not lost`, async () => {
            const { identity } = await call({ roles: "x-roles" }, { roles: scalar });
            assert.deepStrictEqual(identity?.roles, [scalar]);
        });
    }

    it("refuses a JSON object in the roles header, naming the header and not echoing it", async () => {
        const outcome = await call({ roles: "x-roles" }, { roles: '{"admin":"super-secret"}' });
        assertRefusedNaming(outcome, "x-roles", "super-secret");
    });

    it("refuses a JSON object in the scopes header", async () => {
        const outcome = await call({ scopes: "x-scopes" }, { scopes: '{"read":true}' });
        assertRefusedNaming(outcome, "x-scopes");
    });

    it("reads scopes as a space-separated list", async () => {
        const { identity } = await call({ scopes: "x-scopes" }, { scopes: "read  write" });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("splits scopes on any whitespace, tabs included, as a JWT scope claim is split", async () => {
        const { identity } = await call({ scopes: "x-scopes" }, { scopes: "read\twrite  admin" });
        assert.deepStrictEqual(identity?.scopes, ["read", "write", "admin"]);
    });

    it("reads scopes sent as a JSON array", async () => {
        const { identity } = await call({ scopes: "x-scopes" }, { scopes: '["read","write"]' });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("a bare name and { header } with no format behave the same", async () => {
        const bare = await call({ roles: "x-roles" }, { roles: "a, b" });
        const object = await call({ roles: { header: "x-roles" } }, { roles: "a, b" });
        assert.deepStrictEqual(bare.identity?.roles, object.identity?.roles);
        assert.deepStrictEqual(object.identity?.roles, ["a", "b"]);
    });
});

describe("list format", () => {
    it("reads roles as a comma list and does not look at JSON", async () => {
        const { identity } = await call({ roles: { header: "x-roles", format: "list" } }, { roles: '["admin","editor"]' });
        assert.deepStrictEqual(identity?.roles, ['["admin"', '"editor"]']);
    });

    it("reads a JSON object as the text it is, not as a refusal", async () => {
        const { identity } = await call({ roles: { header: "x-roles", format: "list" } }, { roles: "{admin}" });
        assert.deepStrictEqual(identity?.roles, ["{admin}"]);
    });

    it("reads scopes as a space list", async () => {
        const { identity } = await call({ scopes: { header: "x-scopes", format: "list" } }, { scopes: "read write" });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("splits scopes on any whitespace, tabs included", async () => {
        const { identity } = await call({ scopes: { header: "x-scopes", format: "list" } }, { scopes: "read\twrite" });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("splits scopes on any whitespace under a standard name that is not the scopes header", async () => {
        const { identity } = await call({ roles: "x-roles", scopes: { header: "x-auth-roles", format: "list" } }, { scopes: "read\twrite" });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("keeps a tab inside a scope under the standard x-auth-scopes name, splitting on one space", async () => {
        const { identity } = await call({ scopes: { header: "x-auth-scopes", format: "list" } }, { scopes: "a\tb c" });
        assert.deepStrictEqual(identity?.scopes, ["a\tb", "c"]);
    });
});

describe("json format", () => {
    it("reads a JSON array of strings", async () => {
        const { identity } = await call({ roles: { header: "x-roles", format: "json" } }, { roles: '["admin","editor"]' });
        assert.deepStrictEqual(identity?.roles, ["admin", "editor"]);
    });

    it("reads scopes from a JSON array", async () => {
        const { identity } = await call({ scopes: { header: "x-scopes", format: "json" } }, { scopes: '["read","write"]' });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    for (const [label, value] of [
        ["a comma list", "admin,viewer"],
        ["the Oathkeeper template output", "[admin viewer]"],
        ["a JSON object", '{"admin":true}'],
        ["a JSON scalar", "123"],
        ["a JSON array holding a number", '["admin",7]'],
        ["a JSON array holding null", '["admin",null]'],
        ["an empty-ish garbage value", "}{"],
    ] as const) {
        it(`refuses ${label}, naming the header`, async () => {
            assertRefusedNaming(await call({ roles: { header: "x-roles", format: "json" } }, { roles: value }), "x-roles");
        });
    }

    it("JSON null is an empty list in the strict formats, as an absent header would be", async () => {
        const json = await call({ roles: { header: "x-roles", format: "json" } }, { roles: "null" });
        assert.deepStrictEqual(json.identity?.roles, []);
        const base64 = await call({ roles: { header: "x-roles", format: "base64-json" } }, { roles: b64("null") });
        assert.deepStrictEqual(base64.identity?.roles, []);
    });
});

for (const format of ["json", "base64-json"] as const) {
    for (const field of ["roles", "scopes"] as const) {
        it(`distinguishes an empty ${format} ${field} header from an absent one`, async () => {
            const header = `x-${field}`;
            const mapping = { [field]: { header, format } };
            assert.deepStrictEqual((await call(mapping, {})).identity?.[field], []);
            assertRefusedNaming(await call(mapping, { [field]: "" }), header);
        });
    }
}

describe("base64-json format", () => {
    it("reads base64 of a JSON array (Envoy claim_to_headers)", async () => {
        const { identity } = await call({ roles: { header: "x-roles", format: "base64-json" } }, { roles: b64('["admin","viewer"]') });
        assert.deepStrictEqual(identity?.roles, ["admin", "viewer"]);
    });

    it("reads base64url without padding (Envoy forward_payload_header)", async () => {
        const text = '["admün","viewer"]';
        const { identity } = await call({ roles: { header: "x-roles", format: "base64-json" } }, { roles: b64url(text) });
        assert.deepStrictEqual(identity?.roles, ["admün", "viewer"]);
    });

    it("reads scopes the same way", async () => {
        const { identity } = await call({ scopes: { header: "x-scopes", format: "base64-json" } }, { scopes: b64('["read","write"]') });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    for (const [label, value] of [
        ["surplus padding", "W10=="],
        ["a trailing incomplete group", "W10gA"],
        ["plain JSON that is not base64", '["admin"]'],
        ["a comma list", "admin,viewer"],
        ["base64 of a JSON object", b64('{"admin":true}')],
        ["base64 of text that is not JSON", b64("admin,viewer")],
        ["base64 of a JSON array holding a number", b64('["admin",7]')],
        ["base64 of bytes that are not UTF-8", Buffer.from([0xff, 0xfe, 0xfd]).toString("base64")],
        ["base64 with a character outside the alphabet", `${b64('["admin"]')}!`],
    ] as const) {
        it(`refuses ${label}, naming the header`, async () => {
            assertRefusedNaming(await call({ roles: { header: "x-roles", format: "base64-json" } }, { roles: value }), "x-roles");
        });
    }
});

describe("the declared format on the standard x-auth-* names", () => {
    it("still holds an oversize value to the Connectum header limit, whatever the format", async () => {
        const huge = b64(JSON.stringify(["r".repeat(9000)]));
        const outcome = await call({ roles: { header: "x-auth-roles", format: "base64-json" } }, { roles: huge });
        assert.strictEqual(outcome.reached, false);
        assertConnectError(outcome.failure, Code.Unauthenticated);
    });

    it("decodes the text of each scope item as before", async () => {
        const interceptor = createGatewayAuthInterceptor({
            headerMapping: { subject: "x-auth-subject", scopes: { header: "x-auth-scopes", format: "json" } },
            trustSource: { header: "x-gateway-secret", expectedValues: [SECRET] },
        });
        const req = createMockRequest({ service: "t.v1.S", method: "M" });
        req.header.set("x-gateway-secret", SECRET);
        req.header.set("x-auth-subject", "u1");
        req.header.set("x-auth-encoding", "percent-utf8");
        req.header.set("x-auth-scopes", `["utf-8''caf%C3%A9"]`);
        let identity: AuthContext | undefined;
        await interceptor((async () => {
            identity = getAuthContext();
            return { message: {} };
        }) as never)(req);
        assert.deepStrictEqual(identity?.scopes, ["café"]);
    });
});

describe("stripping with the new mapping shape", () => {
    it("removes the declared roles and scopes headers after reading them", async () => {
        const { headers, reached } = await call({ roles: { header: "x-roles", format: "json" }, scopes: { header: "x-scopes", format: "list" } }, { roles: '["admin"]', scopes: "read" });
        assert.ok(reached);
        assert.strictEqual(headers.get("x-roles"), null);
        assert.strictEqual(headers.get("x-scopes"), null);
    });

    it("removes them on a skipped method too, so a forged list cannot reach the next hop", async () => {
        const interceptor = createGatewayAuthInterceptor({
            headerMapping: { subject: "x-user-id", roles: { header: "x-roles", format: "base64-json" } },
            trustSource: { header: "x-gateway-secret", expectedValues: [SECRET] },
            skipMethods: ["t.v1.S/M"],
        });
        const req = createMockRequest({ service: "t.v1.S", method: "M" });
        req.header.set("x-roles", b64('["admin"]'));
        await interceptor((async () => ({ message: {} })) as never)(req);
        assert.strictEqual(req.header.get("x-roles"), null);
    });

    it("propagates the verified roles in the Connectum format, not in the gateway's", async () => {
        const { headers } = await call({ roles: { header: "x-roles", format: "base64-json" } }, { roles: b64('["admin"]') }, { propagateHeaders: true });
        assert.strictEqual(headers.get("x-auth-roles"), '["admin"]');
        assert.strictEqual(headers.get("x-roles"), null);
    });
});

describe("creation", () => {
    const base = { trustSource: { header: "x-gateway-secret", expectedValues: [SECRET] } };

    it("refuses a function as the roles or scopes mapping, naming the field and the reason", () => {
        for (const field of ["roles", "scopes"] as const) {
            assert.throws(
                () => createGatewayAuthInterceptor({ ...base, headerMapping: { subject: "x-user-id", [field]: (() => ["admin"]) as never } }),
                (error: unknown) => error instanceof TypeError && error.message.includes(`headerMapping.${field}`) && error.message.includes("function"),
            );
        }
    });

    it("refuses an unknown format, naming the field", () => {
        assert.throws(
            () => createGatewayAuthInterceptor({ ...base, headerMapping: { subject: "x-user-id", roles: { header: "x-roles", format: "xml" as GatewayHeaderFormat } } }),
            (error: unknown) => error instanceof TypeError && error.message.includes("headerMapping.roles.format"),
        );
    });

    it("refuses a misspelled key, which would leave the declared format silently off", () => {
        assert.throws(
            () => createGatewayAuthInterceptor({ ...base, headerMapping: { subject: "x-user-id", roles: { header: "x-roles", formt: "json" } as never } }),
            (error: unknown) => error instanceof TypeError && error.message.includes("headerMapping.roles.formt"),
        );
    });

    it("refuses an object without a usable header name", () => {
        for (const header of [undefined, "", "bad name", 5]) {
            assert.throws(
                () => createGatewayAuthInterceptor({ ...base, headerMapping: { subject: "x-user-id", scopes: { header: header as never } } }),
                (error: unknown) => error instanceof TypeError && error.message.includes("headerMapping.scopes.header"),
                `header ${String(header)}`,
            );
        }
    });

    it("refuses a bare header name that is not valid, as before", () => {
        assert.throws(
            () => createGatewayAuthInterceptor({ ...base, headerMapping: { subject: "x-user-id", roles: "bad name" } }),
            (error: unknown) => error instanceof TypeError && error.message.includes("headerMapping.roles"),
        );
    });

    it("refuses an array and a number", () => {
        for (const value of [["x-roles"], 5]) {
            assert.throws(() => createGatewayAuthInterceptor({ ...base, headerMapping: { subject: "x-user-id", roles: value as never } }), TypeError);
        }
    });
});
