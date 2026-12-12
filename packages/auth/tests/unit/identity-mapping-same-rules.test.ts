/**
 * The same claims give the same identity whether they arrive as a user JWT or as an internal
 * service token.
 *
 * Each case is signed once with a generated RSA key and presented to `createJwtAuthInterceptor`
 * and to `signedTokenTrust` behind `createInternalAuthInterceptor`, with the same claims mapping.
 * The two readers keep their own answers for a refusal (the user path names the claim; the
 * internal path says only that the request is untrusted), but they must agree on whether the
 * claims are accepted and, when they are, on roles, scopes and subject.
 */

import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { Code } from "@connectrpc/connect";
import { createMockNext, createMockRequest } from "@connectum/testing";
import { getAuthContext } from "../../src/context.ts";
import { type ClaimsMapping, claimKeys } from "../../src/identity-mapping.ts";
import { createInternalAuthInterceptor, signedTokenTrust } from "../../src/internal-auth-interceptor.ts";
import { createJwtAuthInterceptor } from "../../src/jwt-auth-interceptor.ts";
import { createTestJwtRS256, generateRsaTestKeypair, type RsaTestKeypair, startTestJwksServer, type TestJwksServer } from "../../src/testing/test-jwt-rs256.ts";
import type { AuthContext } from "../../src/types.ts";

const ISSUER = "orders-service";
const SERVICE = "trips.v1.TripService";
const METHOD = "RecordTrip";

type Result = { readonly accepted: true; readonly identity: AuthContext } | { readonly accepted: false; readonly code: number; readonly message: string };

let keypair: RsaTestKeypair;
let jwks: TestJwksServer;

before(async () => {
    keypair = await generateRsaTestKeypair("same-rules-key");
    jwks = await startTestJwksServer(keypair.publicJwk);
});

after(async () => {
    await jwks.close();
});

async function mint(claims: Record<string, unknown>): Promise<string> {
    return await createTestJwtRS256(keypair.privateKey, claims, { kid: keypair.kid, issuer: ISSUER });
}

async function run(interceptor: ReturnType<typeof createJwtAuthInterceptor>, req: ReturnType<typeof createMockRequest>): Promise<Result> {
    let seen: AuthContext | undefined;
    const next = createMockNext();
    const handler = interceptor((async (r: unknown) => {
        seen = getAuthContext();
        return next(r);
    }) as never);
    try {
        await handler(req);
    } catch (error) {
        const failure = error as { code: number; rawMessage: string };
        return { accepted: false, code: failure.code, message: failure.rawMessage };
    }
    assert.ok(seen, "an accepted call reaches the handler with an identity");
    return { accepted: true, identity: seen };
}

async function viaJwt(claims: Record<string, unknown>, mapping: ClaimsMapping): Promise<Result> {
    const interceptor = createJwtAuthInterceptor({ publicKey: keypair.publicKey, algorithms: ["RS256"], issuer: ISSUER, claimsMapping: mapping });
    const req = createMockRequest({ service: SERVICE, method: "Other" });
    req.header.set("authorization", `Bearer ${await mint(claims)}`);
    return await run(interceptor, req);
}

async function viaInternal(claims: Record<string, unknown>, mapping: ClaimsMapping): Promise<Result> {
    const interceptor = createInternalAuthInterceptor({
        internalMethods: [`${SERVICE}/${METHOD}`],
        trustSource: signedTokenTrust({ issuers: { [ISSUER]: { jwksUri: jwks.url, algorithms: ["RS256"], claimsMapping: mapping } } }),
    });
    const req = createMockRequest({ service: SERVICE, method: METHOD });
    req.header.set("x-internal-token", await mint(claims));
    return await run(interceptor, req);
}

const ZITADEL_ROLES = "urn:zitadel:iam:org:project:roles";

/** Claims and mappings that both readers must treat alike. */
const ACCEPTED: ReadonlyArray<{ readonly name: string; readonly claims: Record<string, unknown>; readonly mapping: ClaimsMapping; readonly roles: string[]; readonly scopes: string[] }> = [
    { name: "an array of roles", claims: { roles: ["admin", "editor"] }, mapping: { roles: "roles" }, roles: ["admin", "editor"], scopes: [] },
    { name: "a single role string", claims: { roles: "admin" }, mapping: { roles: "roles" }, roles: ["admin"], scopes: [] },
    { name: "roles in a nested path", claims: { realm_access: { roles: ["admin"] } }, mapping: { roles: "realm_access.roles" }, roles: ["admin"], scopes: [] },
    { name: "roles under a claim named like a URL", claims: { "https://example.com/roles": ["admin"] }, mapping: { roles: ["https://example.com/roles"] }, roles: ["admin"], scopes: [] },
    { name: "a ZITADEL role map read by the keys extractor", claims: { [ZITADEL_ROLES]: [{ admin: { "1": "a.example" }, viewer: { "1": "a.example" } }] }, mapping: { roles: claimKeys([ZITADEL_ROLES]) }, roles: ["admin", "viewer"], scopes: [] },
    { name: "Entra scopes as one space-delimited string", claims: { scp: "Files.Read User.Read" }, mapping: { scopes: "scp" }, roles: [], scopes: ["Files.Read", "User.Read"] },
    { name: "scopes as an array", claims: { scp: ["read", "write"] }, mapping: { scopes: "scp" }, roles: [], scopes: ["read", "write"] },
    { name: "roles and scopes from functions", claims: { g: "a b" }, mapping: { roles: (claims) => String(claims.g).split(" "), scopes: () => ["s"] }, roles: ["a", "b"], scopes: ["s"] },
    { name: "an absent mapped claim", claims: {}, mapping: { roles: "roles", scopes: "scp" }, roles: [], scopes: [] },
];

/** Claims and mappings that both readers must refuse. */
const REFUSED: ReadonlyArray<{ readonly name: string; readonly claims: Record<string, unknown>; readonly mapping: ClaimsMapping }> = [
    { name: "an object where roles are expected", claims: { roles: { admin: true } }, mapping: { roles: "roles" } },
    { name: "a number where roles are expected", claims: { roles: 7 }, mapping: { roles: "roles" } },
    { name: "an array holding a non-string", claims: { roles: ["admin", 7] }, mapping: { roles: "roles" } },
    { name: "an object where scopes are expected", claims: { scp: { read: true } }, mapping: { scopes: "scp" } },
    { name: "a ZITADEL role map read as a plain claim", claims: { [ZITADEL_ROLES]: { admin: {} } }, mapping: { roles: ZITADEL_ROLES } },
    {
        name: "a mapping function that throws",
        claims: {},
        mapping: {
            roles: () => {
                throw new Error("boom");
            },
        },
    },
    { name: "a mapped subject that is missing", claims: { sub: "u1" }, mapping: { subject: "uid" } },
    { name: "a mapped subject that is not a string", claims: { uid: 5, sub: "u1" }, mapping: { subject: "uid" } },
];

describe("the same claims give the same identity as a user JWT and as an internal service token", () => {
    for (const { name, claims, mapping, roles, scopes } of ACCEPTED) {
        it(`accepts ${name} in both and reads the same roles and scopes`, async () => {
            const jwt = await viaJwt({ sub: "u1", ...claims }, mapping);
            const internal = await viaInternal({ sub: "u1", ...claims }, mapping);
            assert.ok(jwt.accepted && internal.accepted, `jwt ${JSON.stringify(jwt)}; internal ${JSON.stringify(internal)}`);
            assert.deepStrictEqual([...jwt.identity.roles], roles);
            assert.deepStrictEqual([...internal.identity.roles], roles);
            assert.deepStrictEqual([...jwt.identity.scopes], scopes);
            assert.deepStrictEqual([...internal.identity.scopes], scopes);
        });
    }

    for (const { name, claims, mapping } of REFUSED) {
        it(`refuses ${name} in both`, async () => {
            const jwt = await viaJwt(claims, mapping);
            const internal = await viaInternal(claims, mapping);
            assert.strictEqual(jwt.accepted, false, `jwt ${JSON.stringify(jwt)}`);
            assert.strictEqual(internal.accepted, false, `internal ${JSON.stringify(internal)}`);
            if (!jwt.accepted && !internal.accepted) {
                assert.strictEqual(jwt.code, Code.Unauthenticated);
                assert.strictEqual(internal.code, Code.Unauthenticated);
                // The internal interceptor keeps its own answer for every failure of its trust source.
                assert.strictEqual(internal.message, "Untrusted internal request");
            }
        });
    }

    it("a mapped subject is the subject in both, and sub is not used", async () => {
        const jwt = await viaJwt({ sub: "ignored", uid: "mapped-1" }, { subject: "uid" });
        const internal = await viaInternal({ sub: "ignored", uid: "mapped-1" }, { subject: "uid" });
        assert.ok(jwt.accepted && internal.accepted);
        assert.strictEqual(jwt.identity.subject, "mapped-1");
        assert.strictEqual(internal.identity.subject, "mapped-1");
    });

    it("without a subject mapping the user reader takes sub and the internal reader takes the verified issuer", async () => {
        // A service token names its caller by the issuer whose key signed it; `sub` is a free-form claim
        // the issuer chooses, so it never becomes the subject of an internal identity.
        const jwt = await viaJwt({ sub: "user-7" }, {});
        const internal = await viaInternal({ sub: "user-7" }, {});
        assert.ok(jwt.accepted && internal.accepted);
        assert.strictEqual(jwt.identity.subject, "user-7");
        assert.strictEqual(internal.identity.subject, ISSUER);
    });

    it("the internal reader never takes roles or scopes from a claim its mapping does not name", async () => {
        const internal = await viaInternal({ roles: ["admin"], scope: "read write" }, {});
        assert.ok(internal.accepted);
        assert.deepStrictEqual([...internal.identity.roles], []);
        assert.deepStrictEqual([...internal.identity.scopes], []);
    });

    it("the user reader, without a scopes mapping, reads the standard scope claim by the same shape rule", async () => {
        const accepted = await viaJwt({ sub: "u1", scope: "read write" }, {});
        assert.ok(accepted.accepted);
        assert.deepStrictEqual([...accepted.identity.scopes], ["read", "write"]);
        const refused = await viaJwt({ sub: "u1", scope: { read: true } }, {});
        assert.strictEqual(refused.accepted, false);
        assert.ok(!refused.accepted && refused.code === Code.Unauthenticated);
    });
});
