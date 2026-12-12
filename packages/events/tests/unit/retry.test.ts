import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventBus } from "../../src/EventBus.ts";
import { createEventContext } from "../../src/EventContext.ts";
import { NonRetryableError, RetryableError } from "../../src/errors.ts";
import { MemoryAdapter } from "../../src/MemoryAdapter.ts";
import { retryMiddleware } from "../../src/middleware/retry.ts";
import type { RawEvent } from "../../src/types.ts";

function makeRawEvent(overrides?: Partial<RawEvent>): RawEvent {
    return {
        eventId: "test-1",
        eventType: "test.event",
        payload: new Uint8Array(),
        publishedAt: new Date(),
        attempt: 1,
        metadata: new Map(),
        ...overrides,
    };
}

function makeCtx(signal?: AbortSignal) {
    return createEventContext({
        raw: makeRawEvent(),
        signal: signal ?? AbortSignal.timeout(5000),
        onAck: async () => {},
        onNack: async () => {},
    });
}

/**
 * Run `run` while recording the delay of every `setTimeout` the retry sleep
 * schedules, firing each timer immediately so the backoff schedule can be
 * observed without waiting for it.
 */
async function recordBackoffDelays(run: () => Promise<unknown>): Promise<number[]> {
    const delays: number[] = [];
    const original = globalThis.setTimeout;
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
        delays.push(delay ?? 0);
        return original(callback, 0);
    }) as unknown as typeof globalThis.setTimeout;
    try {
        await run();
    } finally {
        globalThis.setTimeout = original;
    }
    return delays;
}

describe("retryMiddleware", () => {
    it("retries on failure up to maxRetries", async () => {
        let callCount = 0;
        const mw = retryMiddleware({ maxRetries: 2, backoff: "fixed", initialDelay: 10 });

        const event = makeRawEvent();
        await mw(event, makeCtx(), async () => {
            callCount++;
            if (callCount < 3) throw new Error("fail");
        });

        // 1 initial + 2 retries = 3 total calls
        assert.equal(callCount, 3);
    });

    it("throws after all retries exhausted", async () => {
        const mw = retryMiddleware({ maxRetries: 1, backoff: "fixed", initialDelay: 10 });

        await assert.rejects(
            () =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    throw new Error("persistent failure");
                }),
            { message: /persistent failure/ },
        );
    });

    it("propagates attempt number to event on retries", async () => {
        const attempts: number[] = [];
        const mw = retryMiddleware({ maxRetries: 2, backoff: "fixed", initialDelay: 10 });

        const event = makeRawEvent({ attempt: 1 });
        let callCount = 0;

        // next() receives an optional updatedEvent from retry middleware (C-1).
        // We capture the attempt from the updatedEvent when provided,
        // falling back to the original event for the first call.
        await mw(event, makeCtx(), async (updatedEvent) => {
            const currentEvent = updatedEvent ?? event;
            attempts.push(currentEvent.attempt);
            callCount++;
            if (callCount < 3) throw new Error("fail");
        });

        // Original event is NOT mutated (readonly contract preserved)
        assert.equal(event.attempt, 1);

        assert.equal(attempts[0], 1); // First attempt
        assert.equal(attempts[1], 2); // Second attempt (retry 1)
        assert.equal(attempts[2], 3); // Third attempt (retry 2)
    });

    it("respects abort signal during retry", async () => {
        const ac = new AbortController();
        const mw = retryMiddleware({ maxRetries: 5, backoff: "fixed", initialDelay: 5000 });

        // Abort after 50ms
        const timer = globalThis.setTimeout(() => ac.abort(), 50);

        let calls = 0;
        const startTime = Date.now();
        // A stop that interrupts the pause ends the middleware without an error: the event is
        // returned to the broker (see stop-during-retry.test.ts), not reported as failed.
        await mw(makeRawEvent(), makeCtx(ac.signal), async () => {
            calls++;
            throw new Error("fail");
        });

        const elapsed = Date.now() - startTime;
        // Should abort quickly, NOT wait 5000ms for retry delay
        assert.ok(elapsed < 2000, `Expected abort within 2s, got ${elapsed}ms`);
        // The abort ends processing: the handler is not re-entered afterwards. An
        // abort that only woke the sleep and kept the retry loop running would
        // call the handler again.
        assert.equal(calls, 1, "no further attempts after the signal aborted");
        globalThis.clearTimeout(timer);
    });

    it("skips retry for non-retryable errors", async () => {
        let callCount = 0;
        const mw = retryMiddleware({
            maxRetries: 3,
            backoff: "fixed",
            initialDelay: 10,
            retryableErrors: (err) => err instanceof Error && err.message !== "fatal",
        });

        await assert.rejects(
            () =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    callCount++;
                    throw new Error("fatal");
                }),
            { message: /fatal/ },
        );

        // Should not retry -- only 1 call
        assert.equal(callCount, 1);
    });

    it("retries retryable errors but not non-retryable", async () => {
        let callCount = 0;
        const mw = retryMiddleware({
            maxRetries: 3,
            backoff: "fixed",
            initialDelay: 10,
            retryableErrors: (err) => err instanceof Error && err.message === "transient",
        });

        // First 2 calls throw retryable, third throws non-retryable
        await assert.rejects(
            () =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    callCount++;
                    if (callCount <= 2) throw new Error("transient");
                    throw new Error("fatal");
                }),
            { message: /fatal/ },
        );

        assert.equal(callCount, 3);
    });

    it("succeeds without retries when handler passes", async () => {
        let callCount = 0;
        const mw = retryMiddleware({ maxRetries: 3, backoff: "fixed", initialDelay: 10 });

        await mw(makeRawEvent(), makeCtx(), async () => {
            callCount++;
        });

        assert.equal(callCount, 1);
    });

    it("uses the documented defaults when none provided: 3 retries, exponential backoff from 1000ms, multiplier 2", async () => {
        let callCount = 0;
        const mw = retryMiddleware();

        const delays = await recordBackoffDelays(() =>
            assert.rejects(() =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    callCount++;
                    throw new Error("always fails");
                }),
            ),
        );

        // maxRetries 3 = 1 initial + 3 retries; delays 1000 * 2^(n-1)
        assert.equal(callCount, 4);
        assert.deepEqual(delays, [1000, 2000, 4000]);
    });

    it("caps the default exponential backoff at the documented maxDelay of 30000ms", async () => {
        const mw = retryMiddleware({ maxRetries: 6 });

        const delays = await recordBackoffDelays(() =>
            assert.rejects(() =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    throw new Error("always fails");
                }),
            ),
        );

        // 1000, 2000, 4000, 8000, 16000, then 32000 capped to 30000
        assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000]);
    });

    it("skips retry for NonRetryableError", async () => {
        let callCount = 0;
        const mw = retryMiddleware({ maxRetries: 3, backoff: "fixed", initialDelay: 10 });

        await assert.rejects(
            () =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    callCount++;
                    throw new NonRetryableError("validation failed");
                }),
            { message: /validation failed/ },
        );

        // Should not retry -- only 1 call
        assert.equal(callCount, 1);
    });

    it("forces retry for RetryableError even when predicate rejects", async () => {
        let callCount = 0;
        const mw = retryMiddleware({
            maxRetries: 2,
            backoff: "fixed",
            initialDelay: 10,
            // Predicate rejects all errors
            retryableErrors: () => false,
        });

        await mw(makeRawEvent(), makeCtx(), async () => {
            callCount++;
            if (callCount < 3) throw new RetryableError("temporary failure");
        });

        // RetryableError overrides predicate: 1 initial + 2 retries = 3
        assert.equal(callCount, 3);
    });

    it("NonRetryableError takes priority over RetryableError brand", async () => {
        let callCount = 0;
        const mw = retryMiddleware({ maxRetries: 3, backoff: "fixed", initialDelay: 10 });

        // Create an error with both brands
        const NON_RETRYABLE = Symbol.for("@connectum/events.NonRetryableError");
        const RETRYABLE = Symbol.for("@connectum/events.RetryableError");
        const dualBranded = Object.assign(new Error("dual branded"), {
            [NON_RETRYABLE]: true,
            [RETRYABLE]: true,
        });

        await assert.rejects(
            () =>
                mw(makeRawEvent(), makeCtx(), async () => {
                    callCount++;
                    throw dualBranded;
                }),
            { message: /dual branded/ },
        );

        // NonRetryable wins -- only 1 call
        assert.equal(callCount, 1);
    });

    describe("documented backoff strategies", () => {
        it("schedules three zero delays before the fourth call succeeds", async () => {
            let calls = 0;
            const retry = retryMiddleware({ maxRetries: 3, backoff: "exponential", initialDelay: 0 });
            const delays = await recordBackoffDelays(() =>
                retry(makeRawEvent(), makeCtx(new AbortController().signal), async () => {
                    if (++calls < 4) throw new Error("transient");
                }),
            );
            assert.equal(calls, 4);
            assert.deepEqual(delays, [0, 0, 0]);
        });

        // The middleware guide's table of delay formulas (initialDelay=1000, multiplier=2):
        // exponential 1000, 2000, 4000, 8000; linear 1000, 2000, 3000, 4000; fixed 1000 x4.
        const alwaysFails = async () => {
            throw new Error("always fails");
        };
        const schedule = (options: Parameters<typeof retryMiddleware>[0]) =>
            recordBackoffDelays(() => assert.rejects(() => retryMiddleware(options)(makeRawEvent(), makeCtx(), alwaysFails)));

        it("exponential: initialDelay * multiplier^(attempt-1)", async () => {
            assert.deepEqual(await schedule({ maxRetries: 4, backoff: "exponential", initialDelay: 1000, multiplier: 2 }), [1000, 2000, 4000, 8000]);
        });

        it("exponential honours a custom multiplier", async () => {
            assert.deepEqual(await schedule({ maxRetries: 3, backoff: "exponential", initialDelay: 100, multiplier: 3 }), [100, 300, 900]);
        });

        it("linear: initialDelay * attempt", async () => {
            assert.deepEqual(await schedule({ maxRetries: 4, backoff: "linear", initialDelay: 1000 }), [1000, 2000, 3000, 4000]);
        });

        it("fixed: initialDelay every time", async () => {
            assert.deepEqual(await schedule({ maxRetries: 4, backoff: "fixed", initialDelay: 1000 }), [1000, 1000, 1000, 1000]);
        });

        it("every strategy is capped at maxDelay", async () => {
            assert.deepEqual(await schedule({ maxRetries: 4, backoff: "linear", initialDelay: 1000, maxDelay: 2500 }), [1000, 2000, 2500, 2500], "linear");
            assert.deepEqual(await schedule({ maxRetries: 4, backoff: "exponential", initialDelay: 1000, multiplier: 2, maxDelay: 3000 }), [1000, 2000, 3000, 3000], "exponential");
            assert.deepEqual(await schedule({ maxRetries: 2, backoff: "fixed", initialDelay: 5000, maxDelay: 1000 }), [1000, 1000], "fixed");
        });

        it("a non-retryable error is thrown immediately, without any backoff delay", async () => {
            const mw = retryMiddleware({ maxRetries: 3, backoff: "fixed", initialDelay: 1000 });
            const failure = new NonRetryableError("invalid payload");
            let calls = 0;
            const delays = await recordBackoffDelays(() =>
                assert.rejects(
                    () =>
                        mw(makeRawEvent(), makeCtx(), async () => {
                            calls += 1;
                            throw failure;
                        }),
                    (error: unknown) => error === failure,
                ),
            );
            assert.deepEqual(delays, []);
            assert.equal(calls, 1, "the handler runs once and is not retried");
        });
    });

    // A maxRetries that cannot work used to be accepted: the attempt loop then never ran, the
    // handler was never called and `undefined` was thrown to the dead-letter middleware.
    describe("maxRetries validation", () => {
        for (const [label, value, errorType] of [
            ["a negative number", -1, RangeError],
            ["NaN", Number.NaN, RangeError],
            ["a fraction", 2.5, RangeError],
            ["Infinity", Number.POSITIVE_INFINITY, RangeError],
            ["a string", "3", TypeError],
            ["null", null, TypeError],
        ] as const) {
            it(`refuses ${label} when the middleware is created, naming the option and the value`, () => {
                assert.throws(
                    () => retryMiddleware({ maxRetries: value as unknown as number }),
                    (error: unknown) =>
                        error instanceof errorType && error.message.includes("retryMiddleware") && error.message.includes("maxRetries") && error.message.includes(String(value)),
                );
            });
        }

        it("refuses a bad maxRetries of an EventBus before any event is handled", () => {
            assert.throws(
                () => createEventBus({ adapter: MemoryAdapter(), middleware: { retry: { maxRetries: -1 } } }),
                (error: unknown) => error instanceof RangeError && error.message.includes("maxRetries"),
            );
        });

        it("maxRetries 0 calls the handler once, waits no delay and throws the handler's own error", async () => {
            const failure = new Error("boom");
            let calls = 0;
            const mw = retryMiddleware({ maxRetries: 0, backoff: "fixed", initialDelay: 1000 });
            const delays = await recordBackoffDelays(() =>
                assert.rejects(
                    () =>
                        mw(makeRawEvent(), makeCtx(), async () => {
                            calls += 1;
                            throw failure;
                        }),
                    (error: unknown) => error === failure,
                ),
            );
            assert.equal(calls, 1);
            assert.deepEqual(delays, []);
        });

        it("an omitted maxRetries calls a failing handler 4 times and throws its own error", async () => {
            const failure = new Error("boom");
            let calls = 0;
            const mw = retryMiddleware({ backoff: "fixed", initialDelay: 1 });
            await assert.rejects(
                () =>
                    mw(makeRawEvent(), makeCtx(), async () => {
                        calls += 1;
                        throw failure;
                    }),
                (error: unknown) => error === failure,
            );
            assert.equal(calls, 4);
        });

        it("maxRetries 2 calls a failing handler 3 times and throws its own error", async () => {
            const failure = new Error("boom");
            let calls = 0;
            const mw = retryMiddleware({ maxRetries: 2, backoff: "fixed", initialDelay: 1 });
            await assert.rejects(
                () =>
                    mw(makeRawEvent(), makeCtx(), async () => {
                        calls += 1;
                        throw failure;
                    }),
                (error: unknown) => error === failure,
            );
            assert.equal(calls, 3);
        });
    });
});
