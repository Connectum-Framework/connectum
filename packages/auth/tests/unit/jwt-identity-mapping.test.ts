/**
 * What `createJwtAuthInterceptor` makes of the claims named by `claimsMapping`.
 *
 * The cases are the claim shapes real identity providers send. Each test signs a token with the
 * claims the provider documents, runs it through the interceptor and looks at the identity the
 * handler sees, or at the refusal the caller gets:
 * - ZITADEL sends roles as an object keyed by role name, Auth0 puts them under a claim whose name
 *   is a URL, Entra ID sends scopes as one space-delimited string in `scp`;
 * - a claim that is present but unreadable ends authentication instead of giving an empty list,
 *   because an authenticated caller with silently dropped roles is a misconfiguration nobody sees;
 * - an authorization rule behind the interceptor therefore sees either the real roles or no call.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { Code } from "@connectrpc/connect";
import { assertConnectError, createMockNext, createMockRequest } from "@connectum/testing";
import { createAuthzInterceptor } from "../../src/authz-interceptor.ts";
import { getAuthContext } from "../../src/context.ts";
import { claimKeys, IdentityMappingError } from "../../src/identity-mapping.ts";
import { createJwtAuthInterceptor } from "../../src/jwt-auth-interceptor.ts";
import { createTestJwt, TEST_JWT_SECRET } from "../../src/testing/test-jwt.ts";
import type { AuthContext, JwtAuthInterceptorOptions } from "../../src/types.ts";

const REQUEST = { service: "test.Service", method: "Method" } as const;

const ZITADEL_ROLES_CLAIM = "urn:zitadel:iam:org:project:roles";
const AUTH0_ROLES_CLAIM = "https://example.com/roles";

type Mapping = NonNullable<JwtAuthInterceptorOptions["claimsMapping"]>;

/** Takes the role names out of the ZITADEL role map, the one shape a plain claim path cannot read. */
const zitadelRoleNames = (claims: Readonly<Record<string, unknown>>): string[] => Object.keys(claims[ZITADEL_ROLES_CLAIM] as object);

/** Run a token with `claims` through the interceptor and report the identity the handler saw. */
async function identityFor(claims: Record<string, unknown>, mapping: Mapping): Promise<AuthContext | undefined> {
    const token = await createTestJwt({ sub: "user-1", ...claims });
    const interceptor = createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, claimsMapping: mapping });
    let seen: AuthContext | undefined;
    const handler = interceptor((async () => {
        seen = getAuthContext();
        return { message: {} };
    }) as never);
    const req = createMockRequest(REQUEST);
    req.header.set("authorization", `Bearer ${token}`);
    await handler(req);
    return seen;
}

/** Run the same token and return what the call failed with; the handler must not have run. */
async function refusalFor(claims: Record<string, unknown>, mapping: Mapping): Promise<unknown> {
    let handlerRan = false;
    const token = await createTestJwt({ sub: "user-1", ...claims });
    const interceptor = createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, claimsMapping: mapping });
    const handler = interceptor((async () => {
        handlerRan = true;
        return { message: {} };
    }) as never);
    const req = createMockRequest(REQUEST);
    req.header.set("authorization", `Bearer ${token}`);
    let failure: unknown;
    try {
        await handler(req);
    } catch (err) {
        failure = err;
    }
    assert.strictEqual(handlerRan, false, "the handler must not run");
    assert.ok(failure !== undefined, "the call must fail");
    return failure;
}

describe("claimsMapping.roles: shapes a provider sends", () => {
    it("a claim whose own name contains dots is read through a segment list", async () => {
        const identity = await identityFor({ [AUTH0_ROLES_CLAIM]: ["admin"] }, { roles: [AUTH0_ROLES_CLAIM] });
        assert.deepStrictEqual(identity?.roles, ["admin"]);
    });

    it("a dot path still walks nested objects, one key per segment", async () => {
        const identity = await identityFor({ realm_access: { roles: ["admin", "editor"] } }, { roles: "realm_access.roles" });
        assert.deepStrictEqual(identity?.roles, ["admin", "editor"]);
    });

    it("a string path is still split on every dot, so it does not reach a claim stored under a dotted name", async () => {
        // Existing configurations keep their meaning; only the segment list addresses a dotted name literally.
        const identity = await identityFor({ [AUTH0_ROLES_CLAIM]: ["admin"] }, { roles: AUTH0_ROLES_CLAIM });
        assert.deepStrictEqual(identity?.roles, []);
    });

    it("a single role sent as a string is one role", async () => {
        const identity = await identityFor({ roles: "admin" }, { roles: "roles" });
        assert.deepStrictEqual(identity?.roles, ["admin"]);
    });

    it("roles sent as a space-delimited string are split on whitespace", async () => {
        const identity = await identityFor({ roles: "admin  editor" }, { roles: "roles" });
        assert.deepStrictEqual(identity?.roles, ["admin", "editor"]);
    });

    it("the ZITADEL role map is read by a function that takes the role names", async () => {
        const identity = await identityFor({ [ZITADEL_ROLES_CLAIM]: { admin: { "orgId-1": "example.zitadel.cloud" }, viewer: { "orgId-1": "example.zitadel.cloud" } } }, { roles: zitadelRoleNames });
        assert.deepStrictEqual(identity?.roles, ["admin", "viewer"]);
    });

    it("the ZITADEL role map, an array holding one object, is read through the keys extractor", async () => {
        const identity = await identityFor({ [ZITADEL_ROLES_CLAIM]: [{ admin: { "orgId-1": "example.zitadel.cloud" }, viewer: { "orgId-1": "example.zitadel.cloud" } }] }, { roles: claimKeys([ZITADEL_ROLES_CLAIM]) });
        assert.deepStrictEqual(identity?.roles, ["admin", "viewer"]);
    });

    it("a function mapping receives the verified claims", async () => {
        let received: Record<string, unknown> | undefined;
        const identity = await identityFor(
            { groups: "a,b" },
            {
                roles: (claims) => {
                    received = claims;
                    return String(claims.groups).split(",");
                },
            },
        );
        assert.deepStrictEqual(identity?.roles, ["a", "b"]);
        assert.strictEqual(received?.sub, "user-1", "the function receives the verified payload");
    });
});

describe("claimsMapping.roles: an unreadable shape ends authentication", () => {
    it("an object value read as a plain claim fails with Unauthenticated naming the field and the claim", async () => {
        const failure = await refusalFor({ [ZITADEL_ROLES_CLAIM]: { admin: { "orgId-1": "example.zitadel.cloud" } } }, { roles: ZITADEL_ROLES_CLAIM });
        assertConnectError(failure, Code.Unauthenticated);
        const message = (failure as Error).message;
        assert.ok(message.includes("roles"), message);
        assert.ok(message.includes(ZITADEL_ROLES_CLAIM), message);
    });

    it("the message never carries the claim value", async () => {
        const failure = await refusalFor({ roles: { secretRole: "personal-data@example.com" } }, { roles: "roles" });
        assertConnectError(failure, Code.Unauthenticated);
        const message = (failure as Error).message;
        assert.ok(!message.includes("secretRole") && !message.includes("personal-data"), message);
    });

    for (const [label, value] of [
        ["a number", 7],
        ["a boolean", true],
        ["an array holding a non-string", ["admin", 7]],
        ["an array holding an object", ["admin", { r: 1 }]],
    ] as const) {
        it(`${label} fails with Unauthenticated`, async () => {
            const failure = await refusalFor({ roles: value }, { roles: "roles" });
            assertConnectError(failure, Code.Unauthenticated);
        });
    }

    it("an absent claim gives no roles and the call is authenticated", async () => {
        const identity = await identityFor({}, { roles: "roles" });
        assert.ok(identity, "the call must be authenticated");
        assert.deepStrictEqual(identity.roles, []);
    });

    it("a null claim gives no roles and the call is authenticated", async () => {
        const identity = await identityFor({ roles: null }, { roles: "roles" });
        assert.ok(identity, "the call must be authenticated");
        assert.deepStrictEqual(identity.roles, []);
    });

    it("a null scopes claim gives no scopes", async () => {
        const identity = await identityFor({ scp: null }, { scopes: "scp" });
        assert.deepStrictEqual(identity?.scopes, []);
    });

    it("a mapping function that throws fails with Unauthenticated and its message is not sent", async () => {
        const failure = await refusalFor(
            {},
            {
                roles: () => {
                    throw new Error("secret detail from the mapping");
                },
            },
        );
        assertConnectError(failure, Code.Unauthenticated);
        assert.ok(!(failure as Error).message.includes("secret detail"), (failure as Error).message);
    });

    it("keeps a custom mapping error's reason and path out of the response", async () => {
        const failure = await refusalFor({}, {
            roles: () => {
                throw new IdentityMappingError("private reason", { path: "private path" });
            },
        });
        assertConnectError(failure, Code.Unauthenticated);
        assert.doesNotMatch((failure as Error).message, /private/);
        assert.match((failure as Error).message, /roles: mapping function failed/);
    });

    it("refuses an asynchronous name even though the display name is optional", async () => {
        const failure = await refusalFor({}, { name: () => Promise.reject(new Error("private")) });
        assertConnectError(failure, Code.Unauthenticated);
        assert.doesNotMatch((failure as Error).message, /private/);
    });

    it("a mapping function that returns a promise fails: mappings are synchronous", async () => {
        const failure = await refusalFor({}, { roles: (() => Promise.resolve(["admin"])) as never });
        assertConnectError(failure, Code.Unauthenticated);
    });
});

describe("claimsMapping.scopes: shapes a provider sends", () => {
    it("Entra ID sends scopes as a space-delimited string in scp", async () => {
        const identity = await identityFor({ scp: "Files.Read User.Read" }, { scopes: "scp" });
        assert.deepStrictEqual(identity?.scopes, ["Files.Read", "User.Read"]);
    });

    it("scopes sent as an array are read as they are", async () => {
        const identity = await identityFor({ scp: ["read", "write"] }, { scopes: "scp" });
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("an object where scopes are expected fails with Unauthenticated", async () => {
        const failure = await refusalFor({ scp: { read: true } }, { scopes: "scp" });
        assertConnectError(failure, Code.Unauthenticated);
        assert.ok((failure as Error).message.includes("scopes"));
    });

    it("a mapped scopes claim that is absent gives no scopes, not the standard scope claim", async () => {
        const identity = await identityFor({ scope: "read" }, { scopes: "scp" });
        assert.deepStrictEqual(identity?.scopes, []);
    });

    it("without a scopes mapping the standard scope claim is read as before", async () => {
        const identity = await identityFor({ scope: "read write" }, {});
        assert.deepStrictEqual(identity?.scopes, ["read", "write"]);
    });

    it("without a scopes mapping a standard scope claim of another shape fails with Unauthenticated", async () => {
        const failure = await refusalFor({ scope: { read: true } }, {});
        assertConnectError(failure, Code.Unauthenticated);
    });
});

describe("claimsMapping.subject and name", () => {
    it("a mapped subject is the subject", async () => {
        const identity = await identityFor({ uid: "mapped-1" }, { subject: "uid" });
        assert.strictEqual(identity?.subject, "mapped-1");
    });

    it("a mapped subject that is missing fails and sub is not used", async () => {
        const failure = await refusalFor({ sub: "u1" }, { subject: "uid" });
        assertConnectError(failure, Code.Unauthenticated);
    });

    it("a mapped subject that is not a string fails and sub is not used", async () => {
        const failure = await refusalFor({ uid: 12, sub: "u1" }, { subject: "uid" });
        assertConnectError(failure, Code.Unauthenticated);
    });

    it("a mapped subject that is an empty string fails and sub is not used", async () => {
        const failure = await refusalFor({ uid: "", sub: "u1" }, { subject: "uid" });
        assertConnectError(failure, Code.Unauthenticated);
    });

    it("a subject function that throws fails and sub is not used", async () => {
        const failure = await refusalFor(
            { sub: "u1" },
            {
                subject: () => {
                    throw new Error("boom");
                },
            },
        );
        assertConnectError(failure, Code.Unauthenticated);
        assert.ok(!(failure as Error).message.includes("boom"));
    });

    it("a subject function is the only source of the subject", async () => {
        const identity = await identityFor({ tenant: "t", user: "u" }, { subject: (claims) => `${claims.tenant}/${claims.user}` });
        assert.strictEqual(identity?.subject, "t/u");
    });

    it("without a subject mapping the standard sub claim is the subject", async () => {
        const identity = await identityFor({ sub: "u1" }, {});
        assert.strictEqual(identity?.subject, "u1");
    });

    it("a mapped name that is not a string is ignored and does not lock the caller out", async () => {
        const identity = await identityFor({ display: 5 }, { name: "display" });
        assert.ok(identity, "the call must be authenticated");
        assert.strictEqual(identity.name, undefined);
    });

    it("a mapped name that is absent gives no name even when the standard name claim is present", async () => {
        const identity = await identityFor({ name: "Standard Name" }, { name: "display" });
        assert.ok(identity, "the call must be authenticated");
        assert.strictEqual(identity.name, undefined);
    });

    it("a mapped name that is a number gives no name even when the standard name claim is present", async () => {
        const identity = await identityFor({ display: 5, name: "Standard Name" }, { name: "display" });
        assert.ok(identity, "the call must be authenticated");
        assert.strictEqual(identity.name, undefined);
    });

    it("a mapped name that is a string is the name", async () => {
        const identity = await identityFor({ display: "Mapped Name", name: "Standard Name" }, { name: "display" });
        assert.strictEqual(identity?.name, "Mapped Name");
    });

    it("without a name mapping the standard name claim is the name", async () => {
        const identity = await identityFor({ name: "Standard Name" }, {});
        assert.strictEqual(identity?.name, "Standard Name");
    });

    it("a name function that throws fails with Unauthenticated", async () => {
        const failure = await refusalFor(
            {},
            {
                name: () => {
                    throw new Error("boom");
                },
            },
        );
        assertConnectError(failure, Code.Unauthenticated);
    });
});

describe("a role requirement behind the interceptor", () => {
    const rule = { name: "admin-only", methods: ["test.Service/*"], requires: { roles: ["admin"] }, effect: "allow" } as const;

    async function callWith(claims: Record<string, unknown>, mapping: Mapping) {
        const token = await createTestJwt({ sub: "user-1", ...claims });
        const authn = createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, claimsMapping: mapping });
        const authz = createAuthzInterceptor({ defaultPolicy: "deny", rules: [rule] });
        const next = createMockNext();
        const handler = authn(authz(next as never) as never);
        const req = createMockRequest(REQUEST);
        req.header.set("authorization", `Bearer ${token}`);
        let failure: unknown;
        try {
            await handler(req);
        } catch (err) {
            failure = err;
        }
        return { failure, handlerCalls: next.mock.calls.length };
    }

    it("admits a ZITADEL admin once a function takes the role names from the role map", async () => {
        const { failure, handlerCalls } = await callWith({ [ZITADEL_ROLES_CLAIM]: { admin: { "orgId-1": "example.zitadel.cloud" } } }, { roles: zitadelRoleNames });
        assert.strictEqual(failure, undefined);
        assert.strictEqual(handlerCalls, 1);
    });

    it("refuses the same token at authentication when the mapping cannot read the role map", async () => {
        const { failure, handlerCalls } = await callWith({ [ZITADEL_ROLES_CLAIM]: { admin: { "orgId-1": "example.zitadel.cloud" } } }, { roles: ZITADEL_ROLES_CLAIM });
        assertConnectError(failure, Code.Unauthenticated);
        assert.strictEqual(handlerCalls, 0);
    });
});
