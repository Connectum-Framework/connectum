/**
 * Tests for the broadcast / fan-out helper (`createBroadcastSubscribers`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EventOptionsSchema } from "../../gen/connectum/events/v1/options_pb.js";
import { createBroadcastSubscribers } from "../../src/broadcast.ts";
import { MemoryAdapter } from "../../src/MemoryAdapter.ts";
import type { EventRoute } from "../../src/types.ts";

// Minimal fake DescMethod/DescService (mirrors per-handler-middleware.test.ts):
// a real schema (EventOptionsSchema) is used as the event message so the bus can
// decode an empty payload; the topic falls back to its typeName.
// biome-ignore lint/suspicious/noExplicitAny: minimal proto desc fake for tests
function fakeDescMethod(localName: string, typeName: string, realInput: any) {
    const input = Object.create(realInput, { typeName: { value: typeName, writable: false, enumerable: true } });
    return { localName, input, proto: { options: undefined } };
}

// biome-ignore lint/suspicious/noExplicitAny: minimal proto desc fake for tests
function fakeDescService(typeName: string, methods: any[]) {
    return { typeName, methods };
}

describe("createBroadcastSubscribers", () => {
    it("isolates throwing, rejected and pending callbacks across subscribers", async () => {
        let calls = 0;
        const buses = createBroadcastSubscribers({
            adapter: () => MemoryAdapter(),
            reactors: ["one", "two", "three"].map((group) => ({ group, routes: [] })),
            onStopped: () => {
                calls++;
                if (calls === 1) throw new Error("callback failed");
                if (calls === 2) return Promise.reject(new Error("callback rejected"));
                return new Promise<void>(() => undefined);
            },
        });
        await Promise.all(buses.map((bus) => bus.start()));
        await Promise.all(buses.map((bus) => bus.stop()));
        assert.equal(calls, 3);
    });

    it("throws when two reactors share a consumer group", () => {
        assert.throws(
            () =>
                createBroadcastSubscribers({
                    adapter: MemoryAdapter(),
                    reactors: [
                        { group: "shared", routes: [] },
                        { group: "shared", routes: [] },
                    ],
                }),
            /distinct group/i,
        );
    });

    it("builds one bus per reactor, each subscribing to its OWN topics under its OWN consumer group", async () => {
        // Each reactor declares a distinct topic. A bus that dropped its reactor's
        // routes would not subscribe at all; one that dropped the group would
        // subscribe without the consumer group that makes fan-out independent.
        const subscribed: Array<{ patterns: string[]; group: string | undefined }> = [];
        const adapter = MemoryAdapter();
        const recording = {
            ...adapter,
            subscribe: (patterns: string[], handler: Parameters<typeof adapter.subscribe>[1], options?: Parameters<typeof adapter.subscribe>[2]) => {
                subscribed.push({ patterns, group: options?.group });
                return adapter.subscribe(patterns, handler, options);
            },
        };
        const routeFor =
            (topic: string): EventRoute =>
            (router) => {
                const method = fakeDescMethod("onEvent", topic, EventOptionsSchema);
                // biome-ignore lint/suspicious/noExplicitAny: fake service desc
                router.service(fakeDescService(`test.v1.Service_${topic}`, [method]) as any, { onEvent: async () => {} } as any);
            };

        const buses = createBroadcastSubscribers({
            adapter: recording,
            reactors: [
                { group: "a", routes: [routeFor("topic.a")] },
                { group: "b", routes: [routeFor("topic.b")] },
                { group: "c", routes: [routeFor("topic.c")] },
            ],
        });
        assert.equal(buses.length, 3);

        try {
            // Starting sequentially keeps the recorded order tied to the reactor order.
            for (const bus of buses) {
                await bus.start();
            }
            assert.deepEqual(subscribed, [
                { patterns: ["topic.a"], group: "a" },
                { patterns: ["topic.b"], group: "b" },
                { patterns: ["topic.c"], group: "c" },
            ]);
        } finally {
            await Promise.all(buses.map((bus) => bus.stop()));
        }
    });

    it("invokes the adapter factory once per reactor (own connection per bus)", () => {
        let built = 0;
        createBroadcastSubscribers({
            adapter: () => {
                built++;
                return MemoryAdapter();
            },
            reactors: [
                { group: "a", routes: [] },
                { group: "b", routes: [] },
            ],
        });
        assert.equal(built, 2);
    });

    it("fans one published event out to EVERY reactor (shared adapter)", async () => {
        const topic = EventOptionsSchema.typeName;
        const method = fakeDescMethod("onEvent", topic, EventOptionsSchema);
        const service = fakeDescService("test.v1.BroadcastService", [method]);

        const fired: string[] = [];
        const reactorRoute =
            (name: string): EventRoute =>
            (router) => {
                router.service(
                    // biome-ignore lint/suspicious/noExplicitAny: fake service desc
                    service as any,
                    {
                        onEvent: async () => {
                            fired.push(name);
                        },
                        // biome-ignore lint/suspicious/noExplicitAny: fake handler map
                    } as any,
                );
            };

        const adapter = MemoryAdapter();
        const buses = createBroadcastSubscribers({
            adapter,
            reactors: [
                { group: "pricing", routes: [reactorRoute("pricing")] },
                { group: "audit", routes: [reactorRoute("audit")] },
                { group: "notify", routes: [reactorRoute("notify")] },
            ],
        });

        try {
            await Promise.all(buses.map((bus) => bus.start()));
            await adapter.publish(topic, new Uint8Array());
            assert.deepEqual([...fired].sort(), ["audit", "notify", "pricing"]);
        } finally {
            await Promise.all(buses.map((bus) => bus.stop()));
        }
    });
});
