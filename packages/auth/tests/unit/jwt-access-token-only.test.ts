/**
 * Refusing a token of the wrong kind: `typ` and `acceptToken` of `createJwtAuthInterceptor`.
 *
 * A ZITADEL ID token and access token share key, issuer and, once the project audience scope is
 * requested, audience, so signature and claim checks pass both. The claim sets below are the ones
 * observed on ZITADEL v4.20.5: the access token has `jti`, `nbf` and `client_id` and no
 * `auth_time`; the ID token has `auth_time`, `amr`, `azp` and `at_hash` and no `jti`; both carry
 * the header `typ: JWT`. The checks are opt-in, so every test also says what happens without them.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { Code } from "@connectrpc/connect";
import { assertConnectError, createMockRequest } from "@connectum/testing";
import { SignJWT } from "jose";
import { createJwtAuthInterceptor } from "../../src/jwt-auth-interceptor.ts";
import { TEST_JWT_SECRET } from "../../src/testing/test-jwt.ts";
import type { JwtAuthInterceptorOptions } from "../../src/types.ts";

const REQUEST = { service: "test.Service", method: "Method" } as const;
const ISSUER = "http://zitadel:8080";
const PROJECT_ID = "401002781965549575";
const KEY = new TextEncoder().encode(TEST_JWT_SECRET);

/** Claims of a ZITADEL v4.20.5 access token for the project audience. */
const ZITADEL_ACCESS_TOKEN_CLAIMS = { sub: "401002782099767303", aud: [PROJECT_ID], client_id: "alice", nbf: 1_700_000_000, jti: "V2_1-at_1" };
/** Claims of the ID token issued next to it: same key, issuer, audience and `typ`. */
const ZITADEL_ID_TOKEN_CLAIMS = { sub: "401002782099767303", aud: [PROJECT_ID, "alice"], azp: "alice", client_id: "alice", auth_time: 1_700_000_000, amr: ["pwd"], at_hash: "o5TIYTLpSTDDcBMv_ah-Dg" };

/** The check the ZITADEL recipe uses: an access token has `jti` and never `auth_time`. */
const zitadelAccessTokenOnly = (claims: Readonly<Record<string, unknown>>): boolean => typeof claims.jti === "string" && claims.auth_time === undefined;

async function sign(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "HS256", typ: "JWT" }): Promise<string> {
    return await new SignJWT(claims)
        .setProtectedHeader(header as never)
        .setIssuer(ISSUER)
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(KEY);
}

type Outcome = { readonly reached: true; readonly seenSubject: string | undefined } | { readonly reached: false; readonly error: unknown };

async function call(token: string, options: Partial<JwtAuthInterceptorOptions>): Promise<Outcome> {
    const interceptor = createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, algorithms: ["HS256"], issuer: ISSUER, audience: PROJECT_ID, ...options });
    let reached = false;
    const handler = interceptor((async () => {
        reached = true;
        return { message: {} };
    }) as never);
    const req = createMockRequest(REQUEST);
    req.header.set("authorization", `Bearer ${token}`);
    try {
        await handler(req);
    } catch (error) {
        return { reached: false, error };
    }
    assert.ok(reached, "a call that did not fail must reach the handler");
    return { reached: true, seenSubject: undefined };
}

function assertRefused(outcome: Outcome, message = "Authentication failed"): void {
    assert.strictEqual(outcome.reached, false, "the call must not reach the handler");
    if (!outcome.reached) {
        assertConnectError(outcome.error, Code.Unauthenticated, message);
    }
}

/** Yield to the event loop until Node has reported every pending unhandled rejection. */
async function settleRejections(): Promise<void> {
    for (let round = 0; round < 3; round++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

describe("without typ and acceptToken", () => {
    it("an ID token is accepted as an access token, exactly as before (the opt-in default)", async () => {
        const outcome = await call(await sign(ZITADEL_ID_TOKEN_CLAIMS), {});
        assert.strictEqual(outcome.reached, true);
    });
});

describe("acceptToken", () => {
    it("refuses the ZITADEL ID token", async () => {
        assertRefused(await call(await sign(ZITADEL_ID_TOKEN_CLAIMS), { acceptToken: zitadelAccessTokenOnly }));
    });

    it("accepts the ZITADEL access token with the same check", async () => {
        const outcome = await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS), { acceptToken: zitadelAccessTokenOnly });
        assert.strictEqual(outcome.reached, true);
    });

    it("receives the verified claims and the protected header", async () => {
        let claims: Readonly<Record<string, unknown>> | undefined;
        let header: Readonly<Record<string, unknown>> | undefined;
        await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS, { alg: "HS256", typ: "at+jwt" }), {
            acceptToken: (receivedClaims, receivedHeader) => {
                claims = receivedClaims;
                header = receivedHeader;
                return true;
            },
        });
        assert.strictEqual(claims?.jti, "V2_1-at_1");
        assert.strictEqual(claims?.iss, ISSUER);
        assert.strictEqual(header?.typ, "at+jwt");
        assert.strictEqual(header?.alg, "HS256");
    });

    it("runs only after the signature is verified: a forged token never reaches it", async () => {
        let calls = 0;
        const token = await sign(ZITADEL_ACCESS_TOKEN_CLAIMS);
        const forged = `${token.slice(0, -4)}AAAA`;
        const outcome = await call(forged, {
            acceptToken: () => {
                calls++;
                return true;
            },
        });
        assertRefused(outcome);
        assert.strictEqual(calls, 0);
    });

    it("runs only after the audience is verified", async () => {
        let calls = 0;
        const outcome = await call(await sign({ ...ZITADEL_ACCESS_TOKEN_CLAIMS, aud: ["another-project"] }), {
            acceptToken: () => {
                calls++;
                return true;
            },
        });
        assertRefused(outcome);
        assert.strictEqual(calls, 0);
    });

    for (const [label, result] of [
        ["1", 1],
        ["the string \"true\"", "true"],
        ["an object", {}],
        ["an array", [true]],
        ["undefined", undefined],
        ["null", null],
        ["false", false],
        ["a promise that resolves to true", Promise.resolve(true)],
    ] as const) {
        it(`refuses when the check returns ${label}: only the literal true accepts`, async () => {
            const outcome = await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS), { acceptToken: (() => result) as never });
            assertRefused(outcome);
        });
    }

    it("refuses when the check throws, and the thrown message does not reach the client", async () => {
        const outcome = await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS), {
            acceptToken: () => {
                throw new Error("secret detail");
            },
        });
        assertRefused(outcome);
        if (!outcome.reached) {
            assert.ok(!(outcome.error as Error).message.includes("secret detail"), (outcome.error as Error).message);
        }
    });

    it("refuses a check that returns a rejected promise without an unhandled rejection", async () => {
        const seen: unknown[] = [];
        const record = (reason: unknown): void => {
            seen.push(reason);
        };
        process.on("unhandledRejection", record);
        try {
            const outcome = await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS), {
                acceptToken: (() => Promise.reject(new Error("secret detail"))) as never,
            });
            assertRefused(outcome);
            await settleRejections();
            assert.deepStrictEqual(seen, []);
        } finally {
            process.off("unhandledRejection", record);
        }
    });

    it("the check decides before the claims are mapped: a refused token with an unreadable roles claim answers as refused", async () => {
        const outcome = await call(await sign({ ...ZITADEL_ID_TOKEN_CLAIMS, roles: { admin: true } }), {
            acceptToken: zitadelAccessTokenOnly,
            claimsMapping: { roles: "roles" },
        });
        assertRefused(outcome);
    });
});

describe("typ", () => {
    it("refuses a token whose header typ is JWT when at+jwt is expected", async () => {
        assertRefused(await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS, { alg: "HS256", typ: "JWT" }), { typ: "at+jwt" }));
    });

    it("refuses a token with no header typ", async () => {
        assertRefused(await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS, { alg: "HS256" }), { typ: "at+jwt" }));
    });

    it("accepts a token whose header typ is at+jwt", async () => {
        const outcome = await call(await sign(ZITADEL_ACCESS_TOKEN_CLAIMS, { alg: "HS256", typ: "at+jwt" }), { typ: "at+jwt" });
        assert.strictEqual(outcome.reached, true);
    });
});

describe("creation", () => {
    it("refuses an acceptToken that is not a function, naming the option", () => {
        for (const value of ["true", true, {}, 1, null]) {
            assert.throws(
                () => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, acceptToken: value as never }),
                (error: unknown) => error instanceof TypeError && error.message.includes("createJwtAuthInterceptor") && error.message.includes("acceptToken"),
                `value ${String(value)}`,
            );
        }
    });

    it("refuses an empty typ or one that is not a string, naming the option", () => {
        for (const value of ["", 1, true, null, {}]) {
            assert.throws(
                () => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, typ: value as never }),
                (error: unknown) => error instanceof TypeError && error.message.includes("createJwtAuthInterceptor") && error.message.includes("typ"),
                `value ${String(value)}`,
            );
        }
    });

    it("leaves both options off when they are undefined", () => {
        assert.doesNotThrow(() => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, typ: undefined, acceptToken: undefined }));
    });
});
