/**
 * `drainAbortGrace` and the shutdown observer.
 *
 * After `drainTimeout` the bus aborts the handlers that are still running and, without
 * `drainAbortGrace`, waits for them without limit. With it, a handler that ignores the abort is
 * abandoned when the grace ends: `stop()` returns, the observer is told, and the adapter is
 * disconnected. Uses a fake adapter that hands the wrapped handler to the test.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { create } from "@bufbuild/protobuf";
import { EventOptionsSchema } from "../../gen/connectum/events/v1/options_pb.js";
import { createEventBus } from "../../src/EventBus.ts";
import type { EventBusStopSummary } from "../../src/index.ts";
import { MemoryAdapter } from "../../src/MemoryAdapter.ts";
import type { EventAdapter, EventBusObserverEvent, EventBusOptions, EventSubscription, RawEvent, RawEventHandler } from "../../src/types.ts";

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const fakeMethod = {
    localName: "simpleEvent",
    input: Object.create(EventOptionsSchema, { typeName: { value: EventOptionsSchema.typeName, writable: false, enumerable: true } }),
    proto: { options: undefined },
    // biome-ignore lint/suspicious/noExplicitAny: minimal fake descriptor for route registration
} as any;
// biome-ignore lint/suspicious/noExplicitAny: minimal fake descriptor for route registration
const fakeService = { typeName: "test.v1.GraceService", methods: [fakeMethod] } as any;

const rawEvent: RawEvent = {
    eventId: "evt-grace",
    eventType: EventOptionsSchema.typeName,
    payload: new Uint8Array(),
    publishedAt: new Date(),
    attempt: 1,
    metadata: new Map(),
};

/** A bus whose handler runs `body`; the raw handler is captured so the test can deliver an event. */
function makeBus(
    body: (ctx: { signal: AbortSignal }) => Promise<void>,
    extra: Partial<EventBusOptions>,
    options: { closeWaitsForDisconnect?: boolean; unsubscribe?: () => Promise<void>; disconnect?: () => Promise<void>; publish?: () => Promise<void> } = {},
) {
    let captured: RawEventHandler | null = null;
    const disconnects: number[] = [];
    // Like the Redis, Kafka and NATS adapters: closing the subscription finishes only when the
    // running handler returns. Here the stuck handler never returns, so only the disconnect ends it.
    let closed: () => void = () => undefined;
    const closing = new Promise<void>((resolve) => {
        closed = resolve;
    });
    const adapter: EventAdapter = {
        name: "grace",
        connect: async () => undefined,
        disconnect: async () => {
            disconnects.push(Date.now());
            closed();
            await options.disconnect?.();
        },
        publish: options.publish ?? stuck,
        subscribe: async (_patterns, handler): Promise<EventSubscription> => {
            captured = handler;
            return { unsubscribe: options.unsubscribe ?? (async () => (options.closeWaitsForDisconnect === true ? closing : undefined)) };
        },
    };
    const bus = createEventBus({
        adapter,
        drainTimeout: 100,
        routes: [
            (router) => {
                router.service(fakeService, {
                    simpleEvent: async (_msg: unknown, ctx: { signal: AbortSignal }) => body(ctx),
                    // biome-ignore lint/suspicious/noExplicitAny: route map against a fake descriptor
                } as any);
            },
        ],
        ...extra,
    });
    const deliver = (): Promise<void> =>
        (captured as unknown as RawEventHandler)(
            rawEvent,
            async () => undefined,
            async () => undefined,
        );
    return { bus, deliver, disconnects };
}

/** Never returns: ignores the abort signal, as a handler stuck in a call without cancellation does. */
const stuck = (): Promise<void> => new Promise<void>(() => undefined);

describe("shutdown reporting", () => {
    it("does not report rollback of a failed start even with a concurrent stop", async () => {
        let reported = false;
        const adapter = MemoryAdapter();
        const bus = createEventBus({
            adapter: {
                ...adapter,
                connect: async () => {
                    throw new Error("cannot connect");
                },
            },
            routes: [],
            onStopped: () => {
                reported = true;
            },
        });
        const starting = bus.start();
        await Promise.all([assert.rejects(starting, /cannot connect/), bus.stop()]);
        assert.equal(reported, false);
    });

    it("keeps an exhaustive observer compatible and excludes untracked ordinary publishes", async () => {
        const counts: number[] = [];
        const { bus } = makeBus(stuck, {
            observer(event) {
                switch (event.type) {
                    case "abandoned":
                    case "admitted":
                    case "rejected":
                    case "dlq-republish":
                    case "dlq-failed":
                        return;
                    default: {
                        const unexpected: never = event;
                        assert.fail(String(unexpected));
                    }
                }
            },
            onStopped: (report) => void counts.push(report.abandonedPublishes),
        });
        await bus.start();
        void bus.publish(EventOptionsSchema, create(EventOptionsSchema, {}));
        await bus.stop();
        assert.deepEqual(counts, [0]);
    });
    it("waits for subscription close and native disconnect, reporting once per started cycle", async () => {
        const reports: EventBusStopSummary[] = [];
        const closing = Promise.withResolvers<void>();
        const disconnecting = Promise.withResolvers<void>();
        const disconnected = Promise.withResolvers<void>();
        const { bus, disconnects } = makeBus(
            stuck,
            { drainTimeout: 0, drainAbortGrace: 0, onStopped: (s) => void reports.push(s) },
            {
                unsubscribe: () => closing.promise,
                disconnect: () => {
                    disconnecting.resolve();
                    return disconnected.promise;
                },
            },
        );
        await bus.stop();
        await bus.start();
        const both = Promise.all([bus.stop(), bus.stop()]);
        await sleep(0);
        assert.equal(disconnects.length, 0);
        closing.resolve();
        await disconnecting.promise;
        const before = performance.now();
        await sleep(5);
        assert.equal(reports.length, 0);
        const elapsed = performance.now() - before;
        disconnected.resolve();
        await both;
        await bus.stop();
        assert.equal(disconnects.length, 1);
        assert.equal(reports.length, 1);
        const durationMs = reports[0]?.durationMs;
        assert.ok(durationMs !== undefined && durationMs >= elapsed);
        assert.deepEqual(reports[0], { durationMs, abandonedHandlers: 0, abandonedPublishes: 0 });
        await bus.start();
        await bus.stop();
        assert.equal(reports.length, 2);
    });

    it("propagates a failed disconnect to both callers without reporting success", async () => {
        let count = 0;
        const error = new Error("disconnect failed");
        const { bus, disconnects } = makeBus(
            stuck,
            {
                onStopped: () => {
                    count++;
                },
            },
            {
                disconnect: async () => {
                    throw error;
                },
            },
        );
        await bus.start();
        await Promise.all([bus.stop(), bus.stop()].map((stop) => assert.rejects(stop, (cause) => cause === error)));
        assert.equal(disconnects.length, 1);
        assert.equal(count, 0);
    });

    it("awaits a tracked publish independently of handler grace", async () => {
        const published = Promise.withResolvers<void>();
        const { bus, disconnects } = makeBus(stuck, { drainTimeout: 0, drainAbortGrace: 0, drainPublishTimeout: 30000 }, { publish: () => published.promise });
        await bus.start();
        const sending = bus.publish(EventOptionsSchema, create(EventOptionsSchema, {}));
        const stopping = bus.stop();
        await sleep(0);
        assert.equal(disconnects.length, 0);
        published.resolve();
        await Promise.all([sending, stopping]);
        assert.equal(disconnects.length, 1);
    });

    for (const first of ["server", "handler", "drain"]) {
        it(`preserves the first cancellation from the ${first}`, async () => {
            const server = new AbortController();
            const entered = Promise.withResolvers<AbortSignal>();
            const { bus, deliver } = makeBus(
                async ({ signal }) => {
                    entered.resolve(signal);
                    await stuck();
                },
                { signal: server.signal, drainTimeout: 0, drainAbortGrace: 0, handlerTimeout: first === "handler" ? 10 : 30000 },
            );
            await bus.start();
            void deliver();
            const signal = await entered.promise;
            if (first === "server") server.abort("server stop");
            if (first === "handler") await sleep(25);
            await bus.stop();
            if (first === "handler") assert.equal(signal.reason.name, "TimeoutError");
            else assert.equal(signal.reason, first === "server" ? "server stop" : "Drain timeout exceeded");
        });
    }
});

describe("drainAbortGrace", () => {
    it("abandons a handler that ignores the abort when the grace ends, reports it, and disconnects", async () => {
        const events: EventBusObserverEvent[] = [];
        const { bus, deliver, disconnects } = makeBus(stuck, { drainAbortGrace: 150, observer: (event) => void events.push(event) });
        await bus.start();
        void deliver();
        await sleep(10);

        const startedAt = Date.now();
        await bus.stop();
        const took = Date.now() - startedAt;

        assert.ok(took >= 230, `stop() must wait drainTimeout + drainAbortGrace (took ${took}ms)`);
        assert.ok(took < 1_000, `stop() must not wait for a handler that never returns (took ${took}ms)`);
        assert.equal(disconnects.length, 1, "the adapter is disconnected once");
        assert.deepEqual(events, [{ type: "abandoned", handlers: 1, publishes: 0 }]);
    });

    it("does not wait for an adapter that closes the subscription only when the stuck handler returns", async () => {
        const events: EventBusObserverEvent[] = [];
        const { bus, deliver, disconnects } = makeBus(stuck, { drainAbortGrace: 100, observer: (event) => void events.push(event) }, { closeWaitsForDisconnect: true });
        await bus.start();
        void deliver();
        await sleep(10);

        let timer: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([
            bus.stop().then(() => "stopped" as const),
            new Promise<"hung">((resolve) => {
                timer = setTimeout(() => resolve("hung"), 3_000);
            }),
        ]);
        clearTimeout(timer);

        assert.equal(outcome, "stopped", "stop() must go on to disconnect instead of waiting for the subscription close of a stuck handler");
        assert.equal(disconnects.length, 1);
        assert.deepEqual(events, [{ type: "abandoned", handlers: 1, publishes: 0 }]);
    });

    it("drainAbortGrace 0 abandons at once after the abort", async () => {
        const events: EventBusObserverEvent[] = [];
        const { bus, deliver } = makeBus(stuck, { drainAbortGrace: 0, observer: (event) => void events.push(event) });
        await bus.start();
        void deliver();
        await sleep(10);

        const startedAt = Date.now();
        await bus.stop();
        const took = Date.now() - startedAt;

        assert.ok(took < 400, `grace 0 must not wait after the abort (took ${took}ms)`);
        assert.deepEqual(events, [{ type: "abandoned", handlers: 1, publishes: 0 }]);
    });

    it("a handler that returns within the grace is not abandoned", async () => {
        const events: EventBusObserverEvent[] = [];
        const { bus, deliver } = makeBus(
            async (ctx) => {
                await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => setTimeout(resolve, 50), { once: true }));
            },
            { drainAbortGrace: 2_000, observer: (event) => void events.push(event) },
        );
        await bus.start();
        const handled = deliver();
        await sleep(10);

        await bus.stop();
        await handled;

        assert.deepEqual(events, [], "nothing was left, so nothing is reported");
    });

    it("a restart after a drain abort gives handlers a signal that is not aborted", async () => {
        // The drain abort ends cycle one. A bus that kept its aborted controller across stop()/start()
        // would hand cycle two a signal that is aborted before the handler runs.
        let cycle = 0;
        const seenAborted: boolean[] = [];
        const { bus, deliver } = makeBus(
            async (ctx) => {
                cycle++;
                if (cycle === 1) {
                    await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
                    return;
                }
                seenAborted.push(ctx.signal.aborted);
            },
            { drainAbortGrace: 2_000 },
        );
        await bus.start();
        const first = deliver();
        await sleep(10);
        await bus.stop();
        await first;
        assert.equal(cycle, 1);

        await bus.start();
        await deliver();
        await bus.stop();

        assert.deepEqual(seenAborted, [false], "the handler of the second cycle must see a live signal");
    });

    it("without drainAbortGrace the wait after the abort has no limit (a slow handler is waited for)", async () => {
        const events: EventBusObserverEvent[] = [];
        const { bus, deliver } = makeBus(
            async (ctx) => {
                await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => setTimeout(resolve, 400), { once: true }));
            },
            { observer: (event) => void events.push(event) },
        );
        await bus.start();
        const handled = deliver();
        await sleep(10);

        const startedAt = Date.now();
        await bus.stop();
        const took = Date.now() - startedAt;
        await handled;

        assert.ok(took >= 480, `the slow handler must be waited for (took ${took}ms)`);
        assert.deepEqual(events, []);
    });

    it("reports a publish that is still unsettled when drainPublishTimeout ends", async () => {
        const events: EventBusObserverEvent[] = [];
        const { bus } = makeBus(async () => undefined, { drainPublishTimeout: 80, observer: (event) => void events.push(event) });
        await bus.start();
        void bus.publish(EventOptionsSchema, create(EventOptionsSchema, {})).catch(() => undefined);
        await sleep(10);

        await bus.stop();

        assert.deepEqual(events, [{ type: "abandoned", handlers: 0, publishes: 1 }]);
    });

    it("still reports a handler abandoned at its own deadline when it settles while the publish drain goes on", async () => {
        const events: EventBusObserverEvent[] = [];
        const summaries: EventBusStopSummary[] = [];
        const order: string[] = [];
        const { bus, deliver } = makeBus(() => sleep(250), {
            drainTimeout: 30,
            drainAbortGrace: 0,
            drainPublishTimeout: 600,
            observer: (event) => {
                events.push(event);
                order.push(event.type);
            },
            onStopped: (summary) => {
                summaries.push(summary);
                order.push("complete");
            },
        });
        await bus.start();
        void deliver();
        void bus.publish(EventOptionsSchema, create(EventOptionsSchema, {})).catch(() => undefined);
        await sleep(10);

        await bus.stop();

        assert.deepEqual(events, [{ type: "abandoned", handlers: 1, publishes: 1 }], "the handler was given up on at its deadline although it returned later");
        assert.deepEqual(order, ["abandoned", "complete"]);
        assert.deepEqual(summaries, [{ durationMs: summaries[0]?.durationMs, abandonedHandlers: 1, abandonedPublishes: 1 }]);
    });

    it("an observer that throws does not stop the shutdown", async () => {
        const { bus, deliver, disconnects } = makeBus(stuck, {
            drainAbortGrace: 0,
            observer: () => {
                throw new Error("observer failed");
            },
        });
        await bus.start();
        void deliver();
        await sleep(10);

        await bus.stop();

        assert.equal(disconnects.length, 1);
    });

    it("an observer whose promise rejects does not raise an unhandled rejection", async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on("unhandledRejection", onUnhandled);
        try {
            const { bus, deliver, disconnects } = makeBus(stuck, { drainAbortGrace: 0, observer: async () => Promise.reject(new Error("observer rejected")) });
            await bus.start();
            void deliver();
            await sleep(10);

            await bus.stop();
            await sleep(20);

            assert.equal(disconnects.length, 1);
            assert.deepEqual(unhandled, []);
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    });

    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        it(`rejects ${String(bad)} at creation`, () => {
            assert.throws(() => makeBus(stuck, { drainAbortGrace: bad }), RangeError);
        });
    }
});
