/**
 * Expected-claim options of the JWT interceptor are checked when it is created.
 *
 * An empty string for `issuer` or `audience` and a `maxTokenAge` of 0 used to be skipped as
 * falsy, which switched the check off. A present value must be usable; an absent one still
 * means "do not check".
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { createJwtAuthInterceptor } from "../../src/jwt-auth-interceptor.ts";
import { TEST_JWT_SECRET } from "../../src/testing/test-jwt.ts";
import type { JwtAuthInterceptorOptions } from "../../src/types.ts";

const create = (extra: Partial<JwtAuthInterceptorOptions>) => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, ...extra });

describe("createJwtAuthInterceptor: expected claims", () => {
    it("accepts strict mode only with both non-empty expectations", () => {
        const options = { requireIssuerAndAudience: true, issuer: "auth", audience: ["api"] };
        create(options);
        for (const name of ["issuer", "audience"] as const) {
            for (const value of [undefined, [], "", ["ok", ""], new Array(1)]) {
                assert.throws(() => create({ ...options, [name]: value }), { name: "TypeError", message: new RegExp(name) });
            }
        }
        for (const value of [null, 0, "true"]) {
            assert.throws(() => create({ requireIssuerAndAudience: value as never }), { name: "TypeError", message: /requireIssuerAndAudience/ });
        }
        create({ requireIssuerAndAudience: false });
    });
    for (const option of ["issuer", "audience"] as const) {
        describe(option, () => {
            for (const value of ["", ["a", ""], [""], [1], [null], 5, null, false, {}]) {
                it(`refuses ${JSON.stringify(value)}`, () => {
                    assert.throws(
                        () => create({ [option]: value } as never),
                        (err: unknown) => {
                            assert.ok(err instanceof TypeError);
                            assert.match(err.message, new RegExp(`createJwtAuthInterceptor ${option} must be a non-empty string or an array of non-empty strings`));
                            return true;
                        },
                    );
                });
            }

            it("accepts a non-empty string, an array of non-empty strings, an empty array and an omitted option", () => {
                create({ [option]: "x" });
                create({ [option]: ["x", "y"] });
                create({ [option]: [] });
                create({ [option]: undefined });
                create({});
            });
        });
    }
});

describe("createJwtAuthInterceptor: maxTokenAge", () => {
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "", "   "]) {
        it(`refuses ${String(value) === "" ? "an empty string" : JSON.stringify(value) ?? String(value)}`, () => {
            assert.throws(
                () => create({ maxTokenAge: value }),
                (err: unknown) => {
                    assert.ok(err instanceof RangeError);
                    assert.match(err.message, /createJwtAuthInterceptor maxTokenAge must/);
                    return true;
                },
            );
        });
    }

    for (const value of [true, null, {}, []]) {
        it(`refuses the non-number, non-string ${JSON.stringify(value)}`, () => {
            assert.throws(
                () => create({ maxTokenAge: value as never }),
                (err: unknown) => err instanceof TypeError && /maxTokenAge must be a number of seconds or a duration string/.test(err.message),
            );
        });
    }

    // jose reads the string on every request and throws for a text it does not know, so such a
    // configuration used to be created and then rejected every token as "Authentication failed".
    for (const value of ["1month", "banana", "2 fortnights", "h", "1 h 30 m", "1h;"]) {
        it(`refuses the duration text ${JSON.stringify(value)} that jose cannot read`, () => {
            assert.throws(
                () => create({ maxTokenAge: value }),
                (err: unknown) => err instanceof RangeError && /maxTokenAge must be a duration such as "2h", "7d" or "30 minutes"/.test(err.message),
            );
        });
    }

    // jose reads a leading "-" and a trailing "ago" as a negative limit and "0s" as zero: every token
    // is then older than the limit and is rejected, which is the unusable setting the number 0 already is.
    for (const value of ["-1h", "1h ago", "1 hour ago", "0s", "0 minutes", "0.4s", "-30 secs"]) {
        it(`refuses the zero or negative duration ${JSON.stringify(value)}`, () => {
            assert.throws(
                () => create({ maxTokenAge: value }),
                (err: unknown) => err instanceof RangeError && /maxTokenAge must be a duration greater than 0/.test(err.message),
            );
        });
    }

    it("accepts a positive number, the duration texts jose reads and an omitted option", () => {
        for (const text of ["+1h", "1h from now", "1 hour", "1s"]) create({ maxTokenAge: text });
        create({ maxTokenAge: 3600 });
        create({ maxTokenAge: 60 });
        create({ maxTokenAge: 0.5 });
        for (const text of ["2h", "30m", "7d", "1.5 hours", "1 week", "90 secs", "2 HOURS"]) create({ maxTokenAge: text });
        create({ maxTokenAge: undefined });
    });
});
