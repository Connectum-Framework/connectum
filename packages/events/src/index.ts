/**
 * @connectum/events
 *
 * Universal event adapter layer for Connectum.
 *
 * Provides proto-first pub/sub with pluggable broker adapters:
 * - createEventBus(): Factory for event bus with adapter, routes, middleware
 * - EventRouter: Service-based event handler registration (mirrors ConnectRouter)
 * - MemoryAdapter: In-memory adapter for testing without external broker
 * - Middleware: Built-in retry and DLQ, extensible pipeline
 *
 * @module @connectum/events
 * @mergeModuleWith <project>
 */

// Broadcast / fan-out
export { type BroadcastReactor, type BroadcastSubscribersOptions, createBroadcastSubscribers } from "./broadcast.ts";
// EventBus factory
export { createEventBus, deriveServiceName } from "./EventBus.ts";

// EventContext
export { createEventContext } from "./EventContext.ts";

// EventRouter
export { EventRouterImpl } from "./EventRouter.ts";

// Error classes
export { NonRetryableError, RetryableError } from "./errors.ts";

// Adapters
export { MemoryAdapter } from "./MemoryAdapter.ts";
export { type DlqPublishFailure, dlqMiddleware } from "./middleware/dlq.ts";
export { retryMiddleware } from "./middleware/retry.ts";
// Middleware
export { composeMiddleware } from "./middleware.ts";
// Subscription pattern validation shared by adapters
export type { SubscriptionPatternRule } from "./subscriptionPatterns.ts";
export { assertPublishTopic, assertSubscriptionPatterns } from "./subscriptionPatterns.ts";
// Topic resolution
export type { ExplainedTopicName, TopicOrigin } from "./topic.ts";
export { explainTopicName, resolveTopicName } from "./topic.ts";
// Types
export type {
    AdapterContext,
    DlqOptions,
    EventAdapter,
    EventAdapterFactory,
    EventBus,
    EventBusObserver,
    EventBusObserverEvent,
    EventBusOptions,
    EventBusStopSummary,
    EventContext,
    EventContextInit,
    EventHandlerConfig,
    EventMiddleware,
    EventMiddlewareNext,
    EventRoute,
    EventRouteEntry,
    EventRouter,
    EventSubscription,
    MiddlewareConfig,
    PublishOptions,
    RawEvent,
    RawEventHandler,
    RawSubscribeOptions,
    RetryOptions,
    ServiceEventHandlers,
    TypedEventHandler,
} from "./types.ts";
// Wildcard matching
export { matchPattern } from "./wildcard.ts";
