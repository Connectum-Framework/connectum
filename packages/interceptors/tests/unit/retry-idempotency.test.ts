import assert from "node:assert/strict";
import { it } from "node:test";
import { MethodOptions_IdempotencyLevel as Level } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, type Interceptor } from "@connectrpc/connect";
import { createMockRequest } from "@connectum/test-fixtures";
import { createDefaultInterceptors } from "../../src/defaults.ts";
import { createRetryInterceptor } from "../../src/retry.ts";

for (const [level, attempts] of [
    [Level.IDEMPOTENCY_UNKNOWN, 1],
    [undefined, 1],
    [42, 1],
    [Level.IDEMPOTENT, 2],
    [Level.NO_SIDE_EFFECTS, 2],
] as const) {
    for (const stream of [false, true]) {
        it(`idempotentOnly respects level ${level} (stream: ${stream}, attempts: ${attempts})`, async () => {
            const request = createMockRequest({ stream });
            request.method.idempotency = level;
            const failure = new ConnectError("busy", Code.Unavailable);
            let calls = 0;
            const run = createRetryInterceptor({ idempotentOnly: true, skipStreaming: false, initialDelay: 0, maxRetries: 1 })(async () => {
                calls++;
                throw failure;
            });
            await assert.rejects(run(request), (error) => error === failure);
            assert.equal(calls, attempts);
        });
    }
}

it("only explicit false bypasses the contract check", async () => {
    const request = createMockRequest();
    Object.defineProperty(request.method, "idempotency", { get: () => assert.fail("unexpected contract lookup") });
    let calls = 0;
    const run = createRetryInterceptor({ idempotentOnly: false, initialDelay: 0, maxRetries: 1 })(async () => {
        calls++;
        throw new ConnectError("busy", Code.Unavailable);
    });
    await assert.rejects(run(request), { code: Code.Unavailable });
    assert.equal(calls, 2);
});

it("a non-boolean idempotentOnly fails at construction", () => {
    for (const value of ["yes", null, 1]) {
        assert.throws(() => createRetryInterceptor({ idempotentOnly: value as unknown as boolean }), {
            name: "TypeError",
            message: /createRetryInterceptor: idempotentOnly must be true or false/,
        });
    }
});

for (const retry of [true, {}, false] as const) {
    it(`stack retry=${JSON.stringify(retry)} never replays an unmarked write or enables disabled retry`, async () => {
        const request = createMockRequest();
        request.method.idempotency = retry === false ? Level.IDEMPOTENT : Level.IDEMPOTENCY_UNKNOWN;
        const stack = createDefaultInterceptors({ retry, errorHandler: false, validation: false });
        let calls = 0;
        const run = stack.reduceRight<Parameters<Interceptor>[0]>(
            (next, interceptor) => interceptor(next),
            async () => {
                calls++;
                throw new ConnectError("busy", Code.Unavailable);
            },
        );
        await assert.rejects(run(request), { code: Code.Unavailable });
        assert.equal(calls, 1);
    });
}
