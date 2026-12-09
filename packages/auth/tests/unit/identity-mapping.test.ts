/**
 * The identity-mapping module on its own: how a path is read, which values count as a list, what
 * the extractors return, and what a creation-time check refuses.
 *
 * Every refusal is checked for two things: it is an `IdentityMappingError` (or a `TypeError` at
 * creation) that names the claim, and its message never contains the value that was found.
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { assertClaimMapper, assertClaimsMapping, claimKeys, claimList, IdentityMappingError, mapIdentityClaims, normalizeList, resolvePath } from "../../src/identity-mapping.ts";

/** The assertion that a call fails with an `IdentityMappingError` whose message is free of `secret`. */
function failsWithoutEchoing(call: () => unknown, secret: string): IdentityMappingError {
    let caught: unknown;
    try {
        call();
    } catch (error) {
        caught = error;
    }
    assert.ok(caught instanceof IdentityMappingError, `expected an IdentityMappingError, got ${String(caught)}`);
    assert.ok(!caught.message.includes(secret), `the message must not echo the value: ${caught.message}`);
    return caught;
}

/** Yield to the event loop until Node has reported every pending unhandled rejection. */
async function settleRejections(): Promise<void> {
    for (let round = 0; round < 3; round++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

describe("resolvePath", () => {
    it("walks a dot path through nested objects", () => {
        assert.deepStrictEqual(resolvePath({ a: { b: ["x"] } }, "a.b"), ["x"]);
    });

    it("reads a segment list as literal keys without splitting on dots", () => {
        assert.deepStrictEqual(resolvePath({ "https://example.com/roles": ["admin"] }, ["https://example.com/roles"]), ["admin"]);
    });

    it("walks several literal segments, each one key", () => {
        assert.strictEqual(resolvePath({ "a.b": { "c.d": 1 } }, ["a.b", "c.d"]), 1);
    });

    it("a string path does not reach a key that contains a dot", () => {
        assert.strictEqual(resolvePath({ "a.b": 1 }, "a.b"), undefined);
    });

    it("gives undefined when a step is missing or is not an object", () => {
        assert.strictEqual(resolvePath({ a: 1 }, "a.b"), undefined);
        assert.strictEqual(resolvePath({ a: null }, "a.b"), undefined);
        assert.strictEqual(resolvePath({}, "a.b"), undefined);
    });

    it("does not read inherited members: an absent claim stays absent", () => {
        assert.strictEqual(resolvePath({}, "constructor"), undefined);
        assert.strictEqual(resolvePath({}, "toString"), undefined);
        assert.strictEqual(resolvePath({}, ["__proto__"]), undefined);
    });

    it("keeps a claim whose value is falsy", () => {
        assert.strictEqual(resolvePath({ a: 0 }, "a"), 0);
        assert.strictEqual(resolvePath({ a: "" }, "a"), "");
        assert.strictEqual(resolvePath({ a: null }, "a"), null);
    });
});

describe("normalizeList", () => {
    it("returns an array of strings as it is, and as a copy", () => {
        const source = ["admin", "editor"];
        const list = normalizeList(source);
        assert.deepStrictEqual(list, ["admin", "editor"]);
        assert.notStrictEqual(list, source);
    });

    it("keeps an empty array empty", () => {
        assert.deepStrictEqual(normalizeList([]), []);
    });

    it("splits a string on whitespace by default and drops empty parts", () => {
        assert.deepStrictEqual(normalizeList("  read \t write\nadmin  "), ["read", "write", "admin"]);
    });

    it("a string without a separator is one entry", () => {
        assert.deepStrictEqual(normalizeList("admin"), ["admin"]);
    });

    it("an empty string is an empty list", () => {
        assert.deepStrictEqual(normalizeList(""), []);
    });

    it("splits on a given separator, trims the parts and drops empty ones", () => {
        assert.deepStrictEqual(normalizeList("a, b,,c ,", ","), ["a", "b", "c"]);
        assert.deepStrictEqual(normalizeList("a|b", /\|/), ["a", "b"]);
    });

    it("an absent value (undefined) is an empty list", () => {
        assert.deepStrictEqual(normalizeList(undefined), []);
    });

    it("JSON null is an empty list, as an absent claim is", () => {
        assert.deepStrictEqual(normalizeList(null), []);
    });

    for (const [label, value] of [
        ["an object", { admin: true }],
        ["a number", 7],
        ["a boolean", false],
        ["a function", () => []],
        ["a promise", Promise.resolve(["admin"])],
    ] as const) {
        it(`refuses ${label} without echoing it`, () => {
            const error = failsWithoutEchoing(() => normalizeList(value), "admin");
            assert.ok(error.reason.startsWith("expected string list, got "), error.reason);
        });
    }

    it("refuses an array that holds a non-string, whichever position it is in", () => {
        for (const array of [["a", 1], [1, "a"], ["a", null, "b"], ["a", { r: 1 }], ["a", ["b"]]]) {
            failsWithoutEchoing(() => normalizeList(array), "never-present");
        }
    });

    it("refuses a sparse array: a hole is not a string", () => {
        // biome-ignore lint/suspicious/noSparseArray: a hole is exactly the input under test
        failsWithoutEchoing(() => normalizeList(["a", , "b"]), "never-present");
    });

    it("names a promise as a promise so a mapping that returns one can be told apart", () => {
        const error = failsWithoutEchoing(() => normalizeList(Promise.resolve([])), "never-present");
        assert.ok(error.reason.includes("promise"), error.reason);
    });
});

describe("claimKeys", () => {
    const ROLES = "urn:zitadel:iam:org:project:roles";

    it("reads the keys of an object", () => {
        assert.deepStrictEqual(claimKeys([ROLES])({ [ROLES]: { admin: { "1": "a.example" }, viewer: { "1": "a.example" } } }), ["admin", "viewer"]);
    });

    it("reads the keys of an array holding one object (the ZITADEL shape)", () => {
        assert.deepStrictEqual(claimKeys([ROLES])({ [ROLES]: [{ admin: { "1": "a.example" }, viewer: { "1": "a.example" } }] }), ["admin", "viewer"]);
    });

    it("joins the keys of several objects in order of first appearance, without repeats", () => {
        assert.deepStrictEqual(claimKeys("r")({ r: [{ b: 1, a: 1 }, { a: 1, c: 1 }, {}] }), ["b", "a", "c"]);
    });

    it("gives an empty list for an absent claim, an empty object and an empty array", () => {
        assert.deepStrictEqual(claimKeys("r")({}), []);
        assert.deepStrictEqual(claimKeys("r")({ r: {} }), []);
        assert.deepStrictEqual(claimKeys("r")({ r: [] }), []);
    });

    it("gives an empty list for a null claim", () => {
        assert.deepStrictEqual(claimKeys("r")({ r: null }), []);
    });

    it("reads a dotted path and a segment list the same way as a mapping does", () => {
        assert.deepStrictEqual(claimKeys("a.b")({ a: { b: { x: 1 } } }), ["x"]);
        assert.deepStrictEqual(claimKeys(["a.b"])({ "a.b": { x: 1 } }), ["x"]);
    });

    for (const [label, value] of [
        ["a string", "super-secret"],
        ["a number", 42],
        ["a boolean", true],
        ["an array holding a string", ["super-secret"]],
        ["an array holding an array", [["super-secret"]]],
        ["an array holding null", [null]],
    ] as const) {
        it(`refuses ${label}, names the claim and does not echo the value`, () => {
            const error = failsWithoutEchoing(() => claimKeys(["roles-claim"])({ "roles-claim": value }), "super-secret");
            assert.strictEqual(error.path, JSON.stringify(["roles-claim"]));
        });
    }

    it("refuses a path that cannot work when it is created", () => {
        for (const path of ["", [], [""], ["a", ""], 5, null, undefined, () => "a"]) {
            assert.throws(() => claimKeys(path as never), TypeError, `path ${String(path)}`);
        }
    });
});

describe("claimList", () => {
    it("splits a delimited string on the separator", () => {
        assert.deepStrictEqual(claimList("groups", { separator: "," })({ groups: "a, b ,c" }), ["a", "b", "c"]);
    });

    it("accepts a regular expression separator", () => {
        assert.deepStrictEqual(claimList("groups", { separator: /[;,]/ })({ groups: "a;b,c" }), ["a", "b", "c"]);
    });

    it("does not take what a capture group matched as a part", () => {
        assert.deepStrictEqual(claimList("groups", { separator: /([;,])/ })({ groups: "a;b,c" }), ["a", "b", "c"]);
    });

    it("does not fail when the separator holds alternative capture groups", () => {
        assert.deepStrictEqual(claimList("groups", { separator: /(;)|(,)/ })({ groups: "a,viewer" }), ["a", "viewer"]);
    });

    it("finds every delimiter of a sticky separator and leaves its lastIndex alone", () => {
        const separator = /,/y;
        separator.lastIndex = 3;
        assert.deepStrictEqual(claimList("groups", { separator })({ groups: "admin,viewer" }), ["admin", "viewer"]);
        assert.strictEqual(separator.lastIndex, 3);
    });

    it("reads an array of strings as it is", () => {
        assert.deepStrictEqual(claimList("groups", { separator: "," })({ groups: ["a b", "c"] }), ["a b", "c"]);
    });

    it("an absent claim is an empty list", () => {
        assert.deepStrictEqual(claimList("groups", { separator: "," })({}), []);
    });

    it("refuses an object, naming the claim and not echoing the value", () => {
        const error = failsWithoutEchoing(() => claimList(["g.r"], { separator: "," })({ "g.r": { token: "super-secret" } }), "super-secret");
        assert.strictEqual(error.path, JSON.stringify(["g.r"]));
    });

    it("refuses an unusable path or separator when it is created", () => {
        assert.throws(() => claimList("", { separator: "," }), TypeError);
        assert.throws(() => claimList("g", { separator: "" }), TypeError);
        assert.throws(() => claimList("g", { separator: 1 as never }), TypeError);
        assert.throws(() => claimList("g", {} as never), TypeError);
        assert.throws(() => claimList("g", undefined as never), TypeError);
    });
});

describe("mapIdentityClaims", () => {
    it("reads nothing for a field that is not mapped, the empty string included", () => {
        const mapped = mapIdentityClaims({ sub: "u1", roles: ["admin"], scope: "read", name: "N" }, { subject: "", name: undefined, roles: "", scopes: undefined });
        assert.deepStrictEqual(mapped, {});
    });

    it("reads nothing when there is no mapping", () => {
        assert.deepStrictEqual(mapIdentityClaims({ roles: ["admin"] }, undefined), {});
    });

    it("a mapped list whose claim is absent is empty, not undefined", () => {
        assert.deepStrictEqual(mapIdentityClaims({}, { roles: "roles", scopes: "scp" }), { roles: [], scopes: [] });
    });

    it("a mapped subject or name that is not a string is left undefined", () => {
        assert.deepStrictEqual(mapIdentityClaims({ uid: 7, display: {} }, { subject: "uid", name: "display" }), {});
    });

    it("passes the verified claims to a function and takes its result", () => {
        const claims = { first: "a", second: "b" };
        let received: unknown;
        const mapped = mapIdentityClaims(claims, {
            roles: (input) => {
                received = input;
                return [input.first, input.second];
            },
        });
        assert.strictEqual(received, claims);
        assert.deepStrictEqual(mapped.roles, ["a", "b"]);
    });

    it("a function that throws is reported as a failed mapping and keeps the original as the cause", () => {
        const original = new Error("secret detail");
        const error = failsWithoutEchoing(
            () =>
                mapIdentityClaims(
                    {},
                    {
                        roles: () => {
                            throw original;
                        },
                    },
                ),
            "secret detail",
        );
        assert.strictEqual(error.field, "roles");
        assert.ok(error.message.includes("mapping function failed"), error.message);
        assert.strictEqual(error.cause, original);
    });

    it("a function that returns a promise is refused", () => {
        failsWithoutEchoing(() => mapIdentityClaims({}, { scopes: (() => Promise.resolve(["read"])) as never }), "never-present");
    });

    it("a function that returns a rejected promise is refused without an unhandled rejection", async () => {
        const seen: unknown[] = [];
        const record = (reason: unknown): void => {
            seen.push(reason);
        };
        process.on("unhandledRejection", record);
        try {
            failsWithoutEchoing(() => mapIdentityClaims({}, { roles: () => Promise.reject(new Error("secret detail")) }), "secret detail");
            await settleRejections();
            assert.deepStrictEqual(seen, []);
        } finally {
            process.off("unhandledRejection", record);
        }
    });

    it("a function that returns a number is refused for a list and ignored for a name", () => {
        failsWithoutEchoing(() => mapIdentityClaims({}, { roles: () => 3 }), "never-present");
        assert.deepStrictEqual(mapIdentityClaims({}, { name: () => 3 }), {});
    });

    it("names the field and the claim path in the message", () => {
        const error = failsWithoutEchoing(() => mapIdentityClaims({ "a.b": { x: "super-secret" } }, { scopes: ["a.b"] }), "super-secret");
        assert.strictEqual(error.message, 'Invalid identity claim: scopes at ["a.b"]: expected string list, got an object');
    });

    it("a dot path appears in the message as written", () => {
        const error = failsWithoutEchoing(() => mapIdentityClaims({ realm_access: { roles: 5 } }, { roles: "realm_access.roles" }), "never-present");
        assert.strictEqual(error.message, "Invalid identity claim: roles at realm_access.roles: expected string list, got a number");
    });

    it("an error raised by an extractor carries the field the mapping assigned it to", () => {
        const error = failsWithoutEchoing(() => mapIdentityClaims({ r: "super-secret" }, { roles: claimKeys("r") }), "super-secret");
        assert.strictEqual(error.field, "roles");
        assert.strictEqual(error.path, "r");
    });
});

describe("assertClaimMapper and assertClaimsMapping", () => {
    it("accepts the forms a mapping can take, and an unmapped field", () => {
        for (const value of [undefined, "", "roles", "a.b", ["https://example.com/roles"], ["a", "b"], () => []]) {
            assert.doesNotThrow(() => assertClaimMapper("createJwtAuthInterceptor", "claimsMapping.roles", value));
        }
    });

    it("refuses anything else with a TypeError that names the factory and the field", () => {
        for (const value of [[], [""], ["a", ""], ["a", 1], {}, 5, null, true]) {
            assert.throws(
                () => assertClaimMapper("createJwtAuthInterceptor", "claimsMapping.roles", value),
                (error: unknown) => {
                    assert.ok(error instanceof TypeError);
                    assert.ok(error.message.includes("createJwtAuthInterceptor") && error.message.includes("claimsMapping.roles"), error.message);
                    return true;
                },
                `value ${JSON.stringify(value)}`,
            );
        }
    });

    it("checks each of the four fields of a mapping and names the one that is wrong", () => {
        for (const field of ["subject", "name", "roles", "scopes"] as const) {
            assert.throws(
                () => assertClaimsMapping("signedTokenTrust", "claimsMapping", { [field]: [] }),
                (error: unknown) => error instanceof TypeError && error.message.includes(`claimsMapping.${field}`),
            );
        }
    });

    it("does not look at a mapping that is absent", () => {
        assert.doesNotThrow(() => assertClaimsMapping("signedTokenTrust", "claimsMapping", undefined));
    });

    it("refuses a container that is not an object, and still accepts an omitted one", () => {
        for (const value of ["roles", [], [{ roles: "roles" }], null, 7, () => []]) {
            assert.throws(
                () => assertClaimsMapping("f", "claimsMapping", value),
                (error: unknown) => error instanceof TypeError && error.message.includes("f") && error.message.includes("claimsMapping"),
                `value ${JSON.stringify(value)}`,
            );
        }
        assert.doesNotThrow(() => assertClaimsMapping("f", "claimsMapping", undefined));
    });

    it("does not echo a refused value", () => {
        assert.throws(
            () => assertClaimMapper("f", "o", { secret: "super-secret" }),
            (error: unknown) => error instanceof TypeError && !error.message.includes("super-secret"),
        );
    });
});
