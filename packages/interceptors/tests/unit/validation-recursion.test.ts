/**
 * Mutually recursive messages under the validation interceptor.
 *
 * `RecursiveA.b` and `RecursiveB.a` point at each other, and only the outermost
 * `RecursiveB.v` satisfies the rule. A validator that stops descending after one
 * pass over a recursive shape never reads the nested `v`, so the request reaches
 * the handler. This test sends exactly that message: the nested violation must be
 * the reason for the rejection, not merely some error.
 *
 * The message is run through the validation interceptor of the shipped default
 * chain, so the test covers the dependency and the wiring together.
 *
 * @module validation-recursion.test
 */

import assert from "node:assert";
import { describe, it } from "node:test";
import { create } from "@bufbuild/protobuf";
import type { Interceptor } from "@connectrpc/connect";
import { Code, ConnectError } from "@connectrpc/connect";
import { createMockNext, createMockRequest } from "@connectum/test-fixtures";
import { RecursiveASchema, RecursiveBSchema } from "../../../testing/tests/fixtures/validated/pb/validated/v1/recursion_pb.ts";
import { createDefaultInterceptors } from "../../src/defaults.ts";

describe("validation and mutually recursive messages", () => {
    it("rejects a nested value that breaks the rule one level down", async () => {
        const validation = createDefaultInterceptors()[1] as Interceptor;
        const reached = createMockNext();

        // A{b:{v:101, a:{b:{v:5}}}}: every value on the way is valid except the
        // innermost one, which is only reachable by revisiting the same two types.
        const message = create(RecursiveASchema, {
            b: create(RecursiveBSchema, {
                v: 101,
                a: create(RecursiveASchema, {
                    b: create(RecursiveBSchema, { v: 5 }),
                }),
            }),
        });
        const request = createMockRequest({ message });
        request.method = { name: "Revisit", input: RecursiveASchema, output: RecursiveASchema };

        // Wrapped in an async function: the interceptor throws before returning a
        // promise, and assert.rejects would surface that throw as its own failure.
        await assert.rejects(
            async () => validation(reached as never)(request),
            (err: unknown) => {
                const connectError = ConnectError.from(err);
                assert.strictEqual(connectError.code, Code.InvalidArgument);
                assert.match(connectError.rawMessage, /greater than 100/);
                assert.match(connectError.rawMessage, /a\.b\.v/);
                return true;
            },
        );
        assert.strictEqual(reached.mock.calls.length, 0, "the invalid request must not reach the handler");
    });
});
