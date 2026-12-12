/**
 * EventBus implementation.
 *
 * Central component managing adapter, routes, middleware pipeline,
 * and event publishing. Implements EventBusLike for server integration.
 *
 * @module EventBus
 */

import { hostname } from "node:os";
import type { DescMessage, MessageInitShape } from "@bufbuild/protobuf";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import type { EventBusLike } from "@connectum/core";
import { createEventContext } from "./EventContext.ts";
import { EventRouterImpl } from "./EventRouter.ts";
import { dlqMiddleware } from "./middleware/dlq.ts";
import { retryMiddleware } from "./middleware/retry.ts";
import { composeMiddleware } from "./middleware.ts";
import { assertNumberOption, MAX_TIMER_DELAY_MS } from "./optionValidation.ts";
import { resolveTopicName } from "./topic.ts";
import type { EventBus, EventBusObserverEvent, EventBusOptions, EventContext, EventMiddleware, EventSubscription, PublishOptions, RawEvent } from "./types.ts";
import { matchPattern } from "./wildcard.ts";

/**
 * Extract proto package name from a fully qualified type name.
 *
 * @example extractPackageName("order.v1.OrderEventService") → "order.v1"
 */
function extractPackageName(typeName: string): string {
    const lastDot = typeName.lastIndexOf(".");
    return lastDot > 0 ? typeName.substring(0, lastDot) : typeName;
}

// Node accepts unsigned delays in AbortSignal.timeout but truncates overflowing timers to 1 ms.
function longHandlerTimeout(duration: number) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (remaining: number): void => {
        const delay = Math.min(remaining, MAX_TIMER_DELAY_MS);
        timer = setTimeout(() => {
            if (remaining > delay) schedule(remaining - delay);
            else controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        }, delay);
        timer.unref();
    };
    schedule(duration);
    return { signal: controller.signal, cancel: () => clearTimeout(timer) };
}

/**
 * Derive a service identifier from registered proto service type names.
 *
 * Extracts unique package names and appends the hostname for
 * replica disambiguation.
 *
 * @returns Service name in format `"{packages}@{hostname}"`, or undefined if no services registered
 */
export function deriveServiceName(serviceNames: readonly string[]): string | undefined {
    if (serviceNames.length === 0) return undefined;
    const packages = [...new Set(serviceNames.map(extractPackageName))];
    return `${packages.join("/")}@${hostname()}`;
}

/**
 * Create an EventBus instance.
 *
 * @param options - EventBus configuration
 * @returns EventBus instance implementing EventBusLike for server integration
 *
 * @example
 * ```typescript
 * import { createEventBus, MemoryAdapter } from '@connectum/events';
 *
 * const eventBus = createEventBus({
 *   adapter: MemoryAdapter(),
 *   routes: [myEventRoutes],
 *   middleware: {
 *     retry: { maxRetries: 3, backoff: 'exponential' },
 *     dlq: { topic: 'my-service.dlq' },
 *   },
 * });
 *
 * await eventBus.start();
 * await eventBus.publish(UserCreatedSchema, { id: '1', email: 'a@b.c', name: 'Test' });
 * await eventBus.stop();
 * ```
 */
export function createEventBus(options: EventBusOptions): EventBus & EventBusLike {
    const { adapter, routes = [], group, middleware: mwConfig } = options;
    const handlerTimeout = options.handlerTimeout === undefined ? 30_000 : options.handlerTimeout;
    // Validate before the first delivery so a bad timeout cannot fail every handler.
    assertNumberOption({
        owner: "createEventBus",
        name: "handlerTimeout",
        value: handlerTimeout,
        min: 1,
        max: 2 ** 32 - 1,
        integer: true,
        allowed: "an integer number of milliseconds from 1 to 4294967295",
    });
    const strictTopics = options.strictTopics ?? false;
    const subscriptions: EventSubscription[] = [];
    let started = false;
    let starting = false;
    let stopping = false;
    let startPromise: Promise<void> | null = null;
    let stopPromise: Promise<void> | null = null;
    const drainTimeout = options.drainTimeout === undefined ? 30_000 : options.drainTimeout;
    // The drain loop waits on timers of this length: NaN or a negative value would abort running
    // handlers as soon as stop() is called, and a delay above the longest timer (Infinity included)
    // is replaced by 1 ms, so the loop would poll every millisecond. 0 is valid: abort at once.
    assertNumberOption({
        owner: "createEventBus",
        name: "drainTimeout",
        value: drainTimeout,
        min: 0,
        max: MAX_TIMER_DELAY_MS,
        allowed: `a finite number of milliseconds from 0 to ${MAX_TIMER_DELAY_MS}`,
    });
    const drainAbortGrace = options.drainAbortGrace;
    if (drainAbortGrace !== undefined && !(Number.isFinite(drainAbortGrace) && drainAbortGrace >= 0)) {
        throw new RangeError(`createEventBus: drainAbortGrace must be a finite, non-negative number of milliseconds, got ${String(drainAbortGrace)}`);
    }
    const observer = options.observer;
    const onStopped = options.onStopped;
    // Reporting must never stop the shutdown: a throw or a rejected promise is dropped.
    const report = <T>(callback: ((value: T) => void | Promise<void>) | undefined, value: T): void => {
        if (callback === undefined) {
            return;
        }
        try {
            void Promise.resolve(callback(value)).catch(() => undefined);
        } catch {
            // dropped, see above
        }
    };
    const notify = (event: EventBusObserverEvent): void => report(observer, event);
    // Opt-in (#196): undefined or <= 0 disables publish tracking entirely —
    // default behavior stays bit-for-bit.
    const drainPublishTimeout = options.drainPublishTimeout !== undefined && options.drainPublishTimeout > 0 ? options.drainPublishTimeout : undefined;
    const inFlight = new Set<Promise<void>>();
    const inFlightPublishes = new Set<Promise<void>>();
    // Publishes admitted through `ctx.publish` (and republishes of the built-in dead-letter
    // middleware) while the bus is stopping: `stop()` waits for them before it disconnects.
    const relayPublishes = new Set<Promise<void>>();
    // Raised when a stop() finishes; a `ctx.publish` of an earlier cycle is refused with it.
    let generation = 0;
    let drainController = new AbortController();
    let draining = false;
    const defaultSignal = options.signal;
    let shutdownSignal: AbortSignal | undefined;
    // Ends the subscriptions once per start/stop cycle. The abort of the shutdown signal and
    // `stop()` both need it, and an adapter is not required to tolerate a second `unsubscribe()`,
    // so both share the one promise. It never rejects.
    let receptionEnded: Promise<unknown> | null = null;
    const endReception = (): Promise<unknown> => {
        receptionEnded ??= Promise.allSettled(subscriptions.map(async (sub) => sub.unsubscribe()));
        return receptionEnded;
    };
    let removeAbortListener: (() => void) | undefined;

    const trackRelay = (publish: Promise<void>): void => {
        relayPublishes.add(publish);
        // Swallowed on purpose: the caller awaits the original promise and gets the rejection;
        // this observer only removes the entry, and must not surface as an unhandled rejection.
        const forget = (): void => {
            relayPublishes.delete(publish);
        };
        publish.then(forget, forget);
    };
    const trackPublish = (publish: Promise<void>): void => {
        if (drainPublishTimeout === undefined) {
            return;
        }
        inFlightPublishes.add(publish);
        // Removal observer with swallowed outcomes: a publish that
        // settles after the drain deadline (or after the caller
        // dropped its promise) must never surface as an
        // unhandledRejection. The caller awaits the ORIGINAL promise,
        // so rejections still propagate to it unchanged.
        const forget = (): void => {
            inFlightPublishes.delete(publish);
        };
        publish.then(forget, forget);
    };
    const STOPPING_MESSAGE = "EventBus is stopping: it accepts no new events while it drains. Wait for stop() to finish, then call start() again to publish.";

    // Build routes
    const router = new EventRouterImpl();
    for (const route of routes) {
        route(router);
    }

    // Publish topic lookup: message typeName → resolved topic from proto annotation.
    // Populated in start() after routes are registered.
    const publishTopicMap = new Map<string, string>();

    // Build middleware chain
    const middlewares: EventMiddleware[] = [];

    // User custom middleware (outermost)
    if (mwConfig?.custom) {
        middlewares.push(...mwConfig.custom);
    }

    // DLQ middleware (outermost of built-in — catches after retry exhaustion). Its republish is
    // counted among the publishes `stop()` waits for while the bus is stopping, so a failed event
    // that is dead-lettered during shutdown is not cut off by the disconnect.
    if (mwConfig?.dlq) {
        const dlqTopic = mwConfig.dlq.topic;
        middlewares.push(
            dlqMiddleware(
                mwConfig.dlq,
                {
                    publish: (topic, payload, publishOptions) => {
                        const republish = adapter.publish(topic, payload, publishOptions);
                        if (stopping) {
                            notify({ type: "dlq-republish", topic: dlqTopic });
                            trackRelay(republish);
                        }
                        return republish;
                    },
                },
                (failure) => notify({ type: "dlq-failed", ...failure }),
            ),
        );
    }

    // Retry middleware (innermost of built-in — retries before DLQ sees error)
    if (mwConfig?.retry) {
        middlewares.push(retryMiddleware(mwConfig.retry));
    }

    return {
        async start(startOptions?: { signal?: AbortSignal }): Promise<void> {
            if (started || starting || stopping) {
                throw new Error("EventBus already started or stopping");
            }

            starting = true;

            // Accept shutdown signal from server integration (C-2)
            shutdownSignal = startOptions?.signal ?? defaultSignal;
            // An abort ends reception at once: a delivery that starts a handler with an already
            // aborted `ctx.signal` is neither retried nor safe, while a delivery returned to the
            // broker may be redelivered. Running handlers see the signal through AbortSignal.any,
            // `stop()` still drains them and disconnects. Before `started` the subscriptions do not
            // exist yet: `start()` applies the abort itself once they do.
            const abortSignal = shutdownSignal;
            if (abortSignal) {
                const onAbort = (): void => {
                    if (started) {
                        void endReception();
                    }
                };
                abortSignal.addEventListener("abort", onAbort, { once: true });
                removeAbortListener = () => abortSignal.removeEventListener("abort", onAbort);
            }

            startPromise = (async () => {
                try {
                    const derivedName = deriveServiceName(router.serviceNames);
                    await adapter.connect(derivedName ? { serviceName: derivedName } : undefined);

                    // Build publish topic lookup: input message typeName → resolved topic.
                    // Populated from BOTH subscriber routes and publish-only services
                    // (`publishes`), so a pure publisher resolves the declared
                    // `(event).topic` instead of silently falling back to the typeName.
                    publishTopicMap.clear();
                    const setPublishTopic = (messageType: string, topic: string): void => {
                        const existingTopic = publishTopicMap.get(messageType);
                        if (existingTopic !== undefined && existingTopic !== topic) {
                            throw new Error(`Ambiguous publish topic for "${messageType}": "${existingTopic}" and "${topic}". Pass publishOptions.topic explicitly.`);
                        }
                        publishTopicMap.set(messageType, topic);
                    };
                    for (const entry of router.entries) {
                        setPublishTopic(entry.method.input.typeName, entry.topic);
                    }
                    for (const service of options.publishes ?? []) {
                        for (const method of service.methods) {
                            setPublishTopic(method.input.typeName, resolveTopicName(method));
                        }
                    }

                    // Build topic → handler map and compose middleware per topic
                    const topicHandlerMap = new Map<string, (event: RawEvent, ctx: EventContext) => Promise<void>>();

                    for (const entry of router.entries) {
                        if (topicHandlerMap.has(entry.topic)) {
                            throw new Error(
                                `Duplicate event topic "${entry.topic}" on one EventBus — a topic can have at most one handler per bus. ` +
                                    `For INDEPENDENT broadcast reactors on the same topic, give each its OWN EventBus with a distinct consumer group (see createBroadcastSubscribers). ` +
                                    `To route DISTINCT events, give them distinct (connectum.events.v1.event).topic options.`,
                            );
                        }
                        // Per-handler middleware overrides global when present
                        const effectiveMiddleware = entry.middleware !== undefined ? entry.middleware : middlewares;
                        const composedHandler = composeMiddleware(effectiveMiddleware, async (rawEvent, ctx) => {
                            const message = fromBinary(entry.method.input, rawEvent.payload);
                            await entry.handler(message, ctx);
                        });
                        topicHandlerMap.set(entry.topic, composedHandler);
                    }

                    // Single subscribe call with all topics — prevents Kafka consumer group conflicts
                    if (topicHandlerMap.size > 0) {
                        const allTopics = [...topicHandlerMap.keys()];

                        const sub = await adapter.subscribe(
                            allTopics,
                            async (rawEvent: RawEvent, ack: () => Promise<void>, nack: (requeue?: boolean) => Promise<void>) => {
                                // Exact match first, then wildcard fallback
                                let handler = topicHandlerMap.get(rawEvent.eventType);
                                if (!handler) {
                                    for (const [pattern, h] of topicHandlerMap) {
                                        if (pattern !== rawEvent.eventType && matchPattern(pattern, rawEvent.eventType)) {
                                            handler = h;
                                            break;
                                        }
                                    }
                                }
                                if (!handler) {
                                    await ack();
                                    return;
                                }

                                // Gate: nack new messages during drain, and after the shutdown signal
                                // aborted (a delivery buffered before the subscriptions ended)
                                if (draining || shutdownSignal?.aborted) {
                                    await nack(true);
                                    return;
                                }

                                const longTimeout = handlerTimeout > MAX_TIMER_DELAY_MS ? longHandlerTimeout(handlerTimeout) : undefined;
                                const signals: AbortSignal[] = [longTimeout?.signal ?? AbortSignal.timeout(handlerTimeout), drainController.signal];
                                if (shutdownSignal) signals.push(shutdownSignal);
                                const eventSignal = AbortSignal.any(signals);

                                // Track settlement to auto-ack if handler doesn't call ack/nack (C-1)
                                let settled = false;
                                // The right to publish through `ctx.publish` belongs to this delivery
                                // and this start/stop cycle, and lasts while the handler runs.
                                let alive = true;
                                const deliveryGeneration = generation;
                                const deliveryDrain = drainController;
                                const ctxPublish: EventContext["publish"] = async (schema, data, publishOptions) => {
                                    if (!alive || deliveryGeneration !== generation) {
                                        if (stopping) {
                                            notify({ type: "rejected", reason: "not-in-flight" });
                                            throw new Error(STOPPING_MESSAGE);
                                        }
                                        throw new Error(
                                            "ctx.publish was called after its handler returned or after the bus stopped: the right to publish ends with the handler. Publish through the bus instead.",
                                        );
                                    }
                                    if (deliveryDrain.signal.aborted) {
                                        notify({ type: "rejected", reason: "aborted" });
                                        throw new Error(STOPPING_MESSAGE);
                                    }
                                    if (!stopping) {
                                        await publishToAdapter(schema, data, publishOptions, trackPublish);
                                        return;
                                    }
                                    await publishToAdapter(schema, data, publishOptions, (publish) => {
                                        notify({ type: "admitted", topic: publishOptions?.topic ?? publishTopicMap.get(schema.typeName) ?? schema.typeName });
                                        trackRelay(publish);
                                    });
                                };
                                const ctx = createEventContext({
                                    raw: rawEvent,
                                    signal: eventSignal,
                                    publish: ctxPublish,
                                    onAck: async () => {
                                        settled = true;
                                        await ack();
                                    },
                                    onNack: async (requeue) => {
                                        settled = true;
                                        await nack(requeue);
                                    },
                                });

                                const handlerPromise = (async () => {
                                    let completed = false;
                                    try {
                                        await handler(rawEvent, ctx);
                                        completed = true;
                                    } finally {
                                        alive = false;
                                        longTimeout?.cancel();
                                        // Auto-ack fallback for backward compatibility (C-1)
                                        if (!settled && completed) {
                                            try {
                                                await ack();
                                            } catch {
                                                // Auto-ack failed — message will be redelivered by broker timeout
                                            }
                                        }
                                    }
                                })();
                                inFlight.add(handlerPromise);
                                try {
                                    await handlerPromise;
                                } finally {
                                    inFlight.delete(handlerPromise);
                                }
                            },
                            group !== undefined ? { group } : {},
                        );

                        subscriptions.push(sub);
                    }

                    started = true;
                    if (shutdownSignal?.aborted) {
                        void endReception();
                    }
                } catch (error) {
                    removeAbortListener?.();
                    removeAbortListener = undefined;
                    await endReception();
                    receptionEnded = null;
                    subscriptions.length = 0;
                    // The caller needs the error that made start() fail. A disconnect that fails
                    // while rolling back is secondary and must not replace it, as the failed
                    // unsubscribes above do not.
                    try {
                        await adapter.disconnect();
                    } catch {
                        // Preserve the startup error even if the adapter threw synchronously.
                    }
                    throw error;
                } finally {
                    starting = false;
                    startPromise = null;
                }
            })();

            return startPromise;
        },

        async stop(): Promise<void> {
            if (stopPromise) return stopPromise;

            // If start() is in progress, wait for it to complete, then stop
            if (starting && startPromise) {
                await startPromise.catch(() => {});
                // After start completes (or fails), re-check state. Another stop() that waited
                // for the same start may have begun the shutdown while this one was waiting:
                // share it, or the adapter would be disconnected twice.
                if (stopPromise) return stopPromise;
                if (!started) return;
            }

            if (!started) return;

            stopping = true;
            draining = true;
            const startedAt = performance.now();

            stopPromise = (async () => {
                try {
                    // 1. Close iterators — stop receiving new messages. Started
                    //    here but NOT awaited yet: Redis, Kafka and NATS only
                    //    resolve `unsubscribe()` after the handler that is
                    //    running right now returns. Awaiting it before the
                    //    drain starts would leave `handlerTimeout` as the only
                    //    limit and the `drainTimeout` force-abort could never
                    //    fire; the drain below is what lets that handler end.
                    const unsubscribed = endReception();

                    // 2. Drain in-flight handlers and (opt-in, #196) in-flight
                    //    publishes CONCURRENTLY with the unsubscribe above —
                    //    the bus awaits subscription settlement unless handlers
                    //    are abandoned. Disconnect may fail outstanding confirms.
                    // The race timers MUST be cleared after each round: a
                    // leftover ref'd timer would keep the event loop alive for
                    // the full remaining budget after stop() already returned
                    // (a SIGTERM'd process would linger until SIGKILL).
                    const raceSettled = async (pending: Set<Promise<void>>, remaining: number): Promise<void> => {
                        let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
                        try {
                            await Promise.race([
                                Promise.allSettled([...pending]),
                                new Promise<void>((resolve) => {
                                    timer = globalThis.setTimeout(resolve, remaining);
                                }),
                            ]);
                        } finally {
                            if (timer !== undefined) {
                                globalThis.clearTimeout(timer);
                            }
                        }
                    };
                    // Both drains return what was still unsettled when their own budget ended: a
                    // handler or publish that settles while the other drain goes on is still
                    // reported as abandoned.
                    // The relay wait shares the handler grace window when a drain abort occurred.
                    let graceDeadline: number | undefined;
                    const drainHandlers = async (): Promise<number> => {
                        if (inFlight.size > 0 && drainTimeout > 0) {
                            const deadline = Date.now() + drainTimeout;

                            while (inFlight.size > 0) {
                                const remaining = deadline - Date.now();
                                if (remaining <= 0) break;
                                await raceSettled(inFlight, remaining);
                            }
                        }

                        // 3. Force-abort remaining handlers at THIS drain's own
                        //    deadline — it must not wait for a (possibly
                        //    longer) publish drain, or the documented
                        //    drainTimeout abort contract would break.
                        if (inFlight.size > 0) {
                            drainController.abort("Drain timeout exceeded");
                            // Settle window for handlers that react to the abort: unbounded
                            // unless `drainAbortGrace` is set, then the handlers still running
                            // when it ends are abandoned (and reported below).
                            if (drainAbortGrace === undefined) {
                                await Promise.allSettled([...inFlight]);
                            } else {
                                graceDeadline = Date.now() + drainAbortGrace;
                                while (inFlight.size > 0) {
                                    const remaining = graceDeadline - Date.now();
                                    if (remaining <= 0) break;
                                    await raceSettled(inFlight, remaining);
                                }
                            }
                        }
                        // Without `drainAbortGrace` the wait above was unbounded, so nothing is left.
                        return drainAbortGrace === undefined ? 0 : inFlight.size;
                    };
                    const drainPublishes = async (): Promise<number> => {
                        if (drainPublishTimeout === undefined || inFlightPublishes.size === 0) {
                            return 0;
                        }
                        const deadline = Date.now() + drainPublishTimeout;

                        while (inFlightPublishes.size > 0) {
                            const remaining = deadline - Date.now();
                            if (remaining <= 0) break;
                            await raceSettled(inFlightPublishes, remaining);
                        }
                        return inFlightPublishes.size;
                    };
                    // Publishes admitted through ctx.publish (and dead-letter republishes) while stopping
                    // can start until the last handler has returned, so they are awaited after the
                    // handler drain. Bounded by `drainAbortGrace` when set, otherwise unbounded, as
                    // the wait for the handlers themselves is. Returns what was still unsettled.
                    const drainRelay = async (): Promise<number> => {
                        if (drainAbortGrace === undefined) {
                            while (relayPublishes.size > 0) {
                                await Promise.allSettled([...relayPublishes]);
                            }
                            return 0;
                        }
                        // Without an abort there was no grace window yet, so the relay gets its own.
                        const relayDeadline = graceDeadline ?? Date.now() + drainAbortGrace;
                        while (relayPublishes.size > 0) {
                            const remaining = relayDeadline - Date.now();
                            if (remaining <= 0) break;
                            await raceSettled(relayPublishes, remaining);
                        }
                        return relayPublishes.size;
                    };
                    // The Redis, Kafka and NATS adapters finish closing a subscription only when the
                    // handler that is running returns. Skip that wait after abandonment.
                    // Native disconnect can still wait for outstanding work.
                    const handlersThenClose = async (): Promise<{ handlers: number; relay: number }> => {
                        const handlers = await drainHandlers();
                        const relay = await drainRelay();
                        if (handlers === 0) {
                            await unsubscribed;
                        }
                        return { handlers, relay };
                    };
                    const [{ handlers: abandonedHandlers, relay: relayLeftAtDeadline }, publishesLeftAtDeadline] = await Promise.all([handlersThenClose(), drainPublishes()]);
                    subscriptions.length = 0;
                    // Without `drainPublishTimeout` publishes have no budget of their own: whatever is
                    // still pending when the handlers are done is what is given up on.
                    const abandonedPublishes = (drainPublishTimeout === undefined ? inFlightPublishes.size : publishesLeftAtDeadline) + relayLeftAtDeadline;

                    if (abandonedHandlers > 0 || abandonedPublishes > 0) {
                        notify({ type: "abandoned", handlers: abandonedHandlers, publishes: abandonedPublishes });
                    }
                    inFlight.clear();
                    inFlightPublishes.clear();
                    relayPublishes.clear();
                    await adapter.disconnect();
                    if (onStopped) {
                        report(onStopped, { durationMs: performance.now() - startedAt, abandonedHandlers, abandonedPublishes });
                    }
                } finally {
                    started = false;
                    generation++;
                    removeAbortListener?.();
                    removeAbortListener = undefined;
                    receptionEnded = null;
                    shutdownSignal = undefined;
                    stopping = false;
                    draining = false;
                    drainController = new AbortController();
                    stopPromise = null;
                }
            })();

            return stopPromise;
        },

        async publish<Desc extends DescMessage>(schema: Desc, data: MessageInitShape<Desc>, publishOptions?: PublishOptions): Promise<void> {
            // The two causes read differently: a bus that is draining for stop() is not a bus that
            // was never started, and the remedy differs.
            if (stopping) {
                throw new Error(STOPPING_MESSAGE);
            }
            if (!started) {
                throw new Error("EventBus not started. Call start() first.");
            }

            await publishToAdapter(schema, data, publishOptions, trackPublish);
        },
    };

    /** Serialize, resolve the topic and hand the event to the adapter; `track` sees the adapter's promise. */
    async function publishToAdapter<Desc extends DescMessage>(
        schema: Desc,
        data: MessageInitShape<Desc>,
        publishOptions: PublishOptions | undefined,
        track: (publish: Promise<void>) => void,
    ): Promise<void> {
        // Create message instance and serialize
        const message = create(schema, data);
        const payload = toBinary(schema, message);
        const declaredTopic = publishOptions?.topic ?? publishTopicMap.get(schema.typeName);
        if (strictTopics && declaredTopic === undefined) {
            throw new Error(
                `Cannot resolve a topic for "${schema.typeName}" (strictTopics is enabled): it is covered by neither a subscriber route nor the publishes option, and no publishOptions.topic was given. ` +
                    `Register the event service in routes/publishes so its (connectum.events.v1.event).topic is used, or pass publishOptions.topic explicitly.`,
            );
        }
        const eventType = declaredTopic ?? schema.typeName;

        const publishPromise = adapter.publish(eventType, payload, publishOptions);
        track(publishPromise);
        await publishPromise;
    }
}
