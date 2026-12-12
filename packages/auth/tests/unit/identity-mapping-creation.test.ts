/**
 * A claims mapping that can never work is refused when the interceptor is created, naming the
 * factory and the field, instead of failing the first request or silently reading nothing.
 *
 * The empty string and `undefined` are the two ways to say "this field is not mapped" and stay
 * valid; an empty list of segments, a list holding an empty segment and any object that is not a
 * function are not.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { signedTokenTrust } from "../../src/internal-auth-interceptor.ts";
import { createJwtAuthInterceptor } from "../../src/jwt-auth-interceptor.ts";
import { TEST_JWT_SECRET } from "../../src/testing/test-jwt.ts";

const BAD_MAPPERS: ReadonlyArray<readonly [string, unknown]> = [
    ["an empty array", []],
    ["an array holding an empty segment", ["a", ""]],
    ["an array holding a non-string", ["a", 1]],
    ["a plain object", { path: "roles" }],
    ["a number", 7],
    ["null", null],
    ["a boolean", true],
];

const FIELDS = ["subject", "name", "roles", "scopes"] as const;

function namesFactoryAndField(factory: string, field: string) {
    return (error: unknown): boolean => error instanceof TypeError && error.message.includes(factory) && error.message.includes(field);
}

/** The forms a mapping container cannot take: each one would otherwise read as an empty mapping. */
const BAD_CONTAINERS: ReadonlyArray<readonly [string, unknown]> = [
    ["a string", "roles"],
    ["an empty array", []],
    ["an array holding a mapping", [{ roles: "roles" }]],
    ["null", null],
    ["a number", 7],
];

const issuer = (claimsMapping: unknown) => ({ issuers: { "svc-a": { jwksUri: "http://127.0.0.1:1/jwks.json", claimsMapping: claimsMapping as never } } });

describe("a claimsMapping that is not an object", () => {
    for (const [label, value] of BAD_CONTAINERS) {
        it(`createJwtAuthInterceptor refuses ${label}`, () => {
            assert.throws(() => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, claimsMapping: value as never }), namesFactoryAndField("createJwtAuthInterceptor", "claimsMapping"));
        });

        it(`signedTokenTrust refuses ${label}`, () => {
            assert.throws(() => signedTokenTrust(issuer(value)), namesFactoryAndField("signedTokenTrust", "claimsMapping"));
        });
    }

    it("an omitted mapping is accepted", () => {
        assert.doesNotThrow(() => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET }));
    });
});

describe("createJwtAuthInterceptor claimsMapping", () => {
    for (const field of FIELDS) {
        for (const [label, value] of BAD_MAPPERS) {
            it(`refuses ${label} for ${field}`, () => {
                assert.throws(() => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, claimsMapping: { [field]: value } as never }), namesFactoryAndField("createJwtAuthInterceptor", `claimsMapping.${field}`));
            });
        }
    }

    it("accepts a dot path, a segment list, a function, the empty string and undefined for every field", () => {
        for (const field of FIELDS) {
            for (const value of ["a.b", ["https://example.com/x"], () => "x", "", undefined]) {
                assert.doesNotThrow(() => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, claimsMapping: { [field]: value } as never }));
            }
        }
    });
});

describe("signedTokenTrust claimsMapping", () => {
    for (const field of FIELDS) {
        for (const [label, value] of BAD_MAPPERS) {
            it(`refuses ${label} for ${field}`, () => {
                assert.throws(() => signedTokenTrust(issuer({ [field]: value })), namesFactoryAndField("signedTokenTrust", `claimsMapping.${field}`));
            });
        }
    }

    it("names the issuer whose mapping is wrong", () => {
        assert.throws(() => signedTokenTrust(issuer({ roles: [] })), (error: unknown) => error instanceof TypeError && error.message.includes("svc-a"));
    });

    it("accepts the usable forms", () => {
        for (const value of ["a.b", ["https://example.com/x"], () => "x", "", undefined]) {
            assert.doesNotThrow(() => signedTokenTrust(issuer({ roles: value })));
        }
    });
});
