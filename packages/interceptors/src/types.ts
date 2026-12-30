/**
 * Shared types for ConnectRPC interceptors
 *
 * Provides common TypeScript types for interceptor development.
 *
 * @module types
 */

import type { Code, Interceptor } from "@connectrpc/connect";

/**
 * Interceptor factory function type
 *
 * @template TOptions - Options type for the interceptor
 */
export type InterceptorFactory<TOptions = void> = TOptions extends void ? () => Interceptor : (options: TOptions) => Interceptor;

/**
 * Error handler interceptor options
 */
export interface ErrorHandlerOptions {
    /**
     * Log errors to console.
     * @default process.env.NODE_ENV !== "production"
     * @deprecated Use onError callback instead
     */
    logErrors?: boolean;

    /**
     * Pass the stack of the failure to `onError` as `info.stack`. The console log is not
     * affected: it prints the failure as an object, which already carries its stack and
     * its `cause` chain, once per handled error.
     * @default process.env.NODE_ENV !== "production"
     */
    includeStackTrace?: boolean;

    /**
     * Callback for error logging. Replaces console.error when provided.
     * Receives rich error info including serverDetails from SanitizableError.
     *
     * The callback may be `async`. The interceptor does not wait for it. A failure
     * of the callback, a throw or a rejected promise, never changes what the caller
     * receives and never becomes an unhandled rejection: the first failure is
     * written once to `console.error`, later ones are dropped.
     */
    onError?: (info: { error: Error; code: number; serverDetails?: Readonly<Record<string, unknown>>; stack?: string }) => void;

    /**
     * Send the text of a non-Connect failure to the client.
     *
     * By default the text of an exception that is not a `ConnectError` or a
     * `SanitizableError` (an `Error`, a thrown string, an object with a numeric
     * `code`) never leaves the server: the client receives the fixed text
     * `"internal error"` for code `Internal`, and an empty text when the exception
     * carried its own numeric code from 1 to 16 other than `Internal`, or is an
     * `AbortError` or `TimeoutError` (sent as `Canceled`). Such text
     * routinely contains connection strings, queries, file paths or values from the
     * request (CWE-209).
     *
     * The original is kept on the server in three places: as `cause` of the
     * thrown `ConnectError` (it is never serialized onto the wire), as
     * `info.error` of `onError` (original text, `cause`, code and stack), and in
     * the console log.
     *
     * Set to `true` only when every caller is trusted (internal clients behind
     * a gateway) or while debugging: the original text then reaches the client
     * as it did before this option existed. The choice is server-side only; a
     * client cannot request it. It does not depend on `NODE_ENV`.
     * `ConnectError` and `SanitizableError` are not affected by this option.
     *
     * @default false
     */
    exposeErrorMessages?: boolean;
}

/**
 * Logger interceptor options
 */
export interface LoggerOptions {
    /**
     * Log level
     * @default "debug"
     */
    level?: "debug" | "info" | "warn" | "error";

    /**
     * Skip logging for the gRPC health service: a service type name with `grpc.health`
     * as whole package segments (`grpc.health.v1.Health`). A name that only contains the
     * text inside a longer segment, such as `acme.grpc.healthcare.v1.Svc`, is logged.
     * @default true
     */
    skipHealthCheck?: boolean;

    /**
     * Custom logger function
     * @default console[level]
     */
    logger?: (message: string, ...args: unknown[]) => void;

    /**
     * Tag every log line with the transport that carried the call, right
     * after the `RPC` / `STREAM` prefix: `[in-process]` for calls made through
     * `server.localClient()` / `createLocalTransport()` of `@connectum/core`,
     * `[http]` for every other call (gRPC, Connect or gRPC-Web over HTTP).
     *
     * The tag is for reading logs only. It comes from a framework-internal
     * request marker, so it must not drive authorization or any other
     * security decision; decide on `req.service.typeName` and
     * `req.method.name` instead.
     *
     * @default false
     */
    includeTransport?: boolean;

    /**
     * Pass request and response bodies to the log sink.
     *
     * Off by default: bodies carry credentials, tokens and personal data, and a
     * log line is usually kept far longer and readable by more people than the
     * call itself. By default a line carries only metadata (path, event,
     * duration, failure code). When on, a unary call passes its request and
     * response message to the sink as an extra argument, and a streaming call
     * passes the request message and the JSON form of each response message.
     *
     * @default false
     */
    includeBodies?: boolean;
}

/**
 * Serializer interceptor options
 */
export interface SerializerOptions {
    /**
     * Skip services whose protobuf type name starts with `grpc.`.
     * The check applies to the service namespace, regardless of wire protocol.
     * @default true
     */
    skipGrpcServices?: boolean;

    /**
     * Always emit implicit fields in JSON
     * @default true
     */
    alwaysEmitImplicit?: boolean;

    /**
     * Ignore unknown fields when deserializing
     * @default true
     */
    ignoreUnknownFields?: boolean;
}

/**
 * Retry interceptor options
 */
export interface RetryOptions {
    /**
     * Only retry methods declaring `idempotency_level = IDEMPOTENT` or
     * `NO_SIDE_EFFECTS` in their protobuf contract. An undeclared method
     * runs once. Set false only if every method on this chain is safe
     * to replay independently of the contract. This option does not
     * deduplicate requests.
     * @default true
     */
    idempotentOnly?: boolean;

    /**
     * Maximum number of retries after the initial attempt.
     * Non-negative finite fractional values retain the retry-count comparison:
     * for example, 0.5 allows one retry. NaN, Infinity and negative values are refused.
     * @default 3
     */
    maxRetries?: number;

    /**
     * Initial scale in milliseconds for exponential decorrelated jitter.
     * Actual retry delays are randomized rather than a fixed sequence.
     * Integer from 0 to 2147483647 (the platform timer ceiling).
     * @default 200
     */
    initialDelay?: number;

    /**
     * Maximum delay in milliseconds for exponential backoff.
     * Integer from 0 to 2147483647 (the platform timer ceiling).
     * @default 5000
     */
    maxDelay?: number;

    /**
     * Skip retry for streaming requests. If false, retry covers opening the
     * response, not failures during iteration of an already opened stream.
     * @default true
     */
    skipStreaming?: boolean;

    /**
     * Error codes that trigger a retry
     * @default [Code.Unavailable, Code.ResourceExhausted]
     */
    retryableCodes?: Code[];
}

/**
 * Circuit breaker interceptor options
 */
export interface CircuitBreakerOptions {
    /** Isolate by protobuf service or service/method. Omit for one shared breaker. Use separate instances per endpoint. */
    keyBy?: "service" | "method";
    /**
     * Number of consecutive failures before opening circuit. Integer of at least 1.
     * @default 5
     */
    threshold?: number;

    /**
     * Time in milliseconds to wait before attempting to close circuit.
     * Integer from 0 to 2147483647 (the platform timer ceiling).
     * @default 30000 (30 seconds)
     */
    halfOpenAfter?: number;

    /**
     * Skip circuit breaker for streaming calls
     * @default true
     */
    skipStreaming?: boolean;

    /**
     * Decides whether an error counts as a circuit failure.
     *
     * Receives the default predicate as the second argument so the default
     * policy can be composed (extended or restricted) instead of reimplemented:
     *
     * ```typescript
     * // Extend: also trip on NotFound
     * failurePredicate: (err, def) =>
     *     def(err) || (err instanceof ConnectError && err.code === Code.NotFound)
     *
     * // Restrict: never trip on ResourceExhausted (e.g. upstream rate limits)
     * failurePredicate: (err, def) =>
     *     def(err) && !(err instanceof ConnectError && err.code === Code.ResourceExhausted)
     *
     * // Legacy behavior: every error trips the breaker
     * failurePredicate: () => true
     * ```
     *
     * Errors NOT classified as failures never open or re-arm the breaker and,
     * in half-open state, close the circuit (treated as a successful probe).
     * A predicate that throws is treated as if it returned `true` (fail-closed);
     * the original upstream error is always the one propagated to the caller.
     *
     * @default defaultFailurePredicate (infrastructure codes only: Unknown,
     * DeadlineExceeded, Internal, Unavailable, DataLoss, ResourceExhausted;
     * non-ConnectError values count as failures)
     */
    failurePredicate?: (error: unknown, defaultPredicate: (error: unknown) => boolean) => boolean;
}

/**
 * Timeout interceptor options
 */
export interface TimeoutOptions {
    /**
     * Timeout in milliseconds for waiting on the downstream response.
     * Expiration cancels downstream work cooperatively and returns DeadlineExceeded.
     * Integer from 1 to 2147483647 (the platform timer ceiling); a larger value
     * would fire after 1 ms, so it is refused at construction.
     * @default 30000 (30 seconds)
     */
    duration?: number;

    /**
     * Skip timeout for streaming calls. If false, the timeout covers opening
     * the response, not its subsequent iteration. Caller cancellation continues
     * to reach the opened stream.
     * @default true
     */
    skipStreaming?: boolean;
}

/**
 * Bulkhead interceptor options
 */
export interface BulkheadOptions {
    /**
     * Maximum number of concurrent requests. Integer of at least 1.
     * @default 10
     */
    capacity?: number;

    /**
     * Maximum queue size for pending requests. Integer of at least 0 (0 rejects
     * every request that arrives while all slots are busy).
     * @default 10
     */
    queueSize?: number;

    /**
     * Skip bulkhead for streaming calls
     * @default true
     */
    skipStreaming?: boolean;
}

/**
 * Fallback interceptor options
 */
export interface FallbackOptions<T = unknown> {
    /**
     * Fallback function to call on error.
     *
     * Returns the response message of the method being called: a message created for
     * its output type, or a plain object holding that message's fields (a oneof is set
     * as `{ case, value }` under the oneof's name). A plain object is checked field by
     * field: `undefined`, `null`, a key that is not a field, a value of another kind than
     * its field takes (a number in a string field, a non-boolean in a bool field, a
     * non-array in a repeated field), a map key that is not in the canonical form of its
     * key type (`"01"` for an int32, `"yes"` for a bool), a string with a lone surrogate,
     * bytes that are not a `Uint8Array` or an array of integers 0 to 255, a non-canonical
     * string for a 64-bit integer and a number the encoder cannot write fail the call
     * with a `TypeError` naming the expected type and the path of the problem. Fields use
     * the protobuf-es forms: a wrapper such as `StringValue` in a singular field outside a
     * oneof is its bare value, and a `Struct` is a plain JSON object.
     */
    handler: (error: Error) => T | Promise<T>;

    /**
     * Skip fallback for streaming calls. If false, the fallback covers a streaming
     * call whose opening fails, and the `handler`'s message becomes the call's only
     * message (the single response of a client-streaming call). A failure after the
     * response has opened, while its messages are being read, is not replaced and
     * reaches the caller as it is.
     * @default true
     */
    skipStreaming?: boolean;
}

/**
 * Method pattern to interceptors mapping.
 *
 * Patterns:
 * - `"*"` -- matches all methods (global)
 * - `"package.Service/*"` -- matches all methods of a service (service wildcard)
 * - `"package.Service/Method"` -- matches exact method
 *
 * Key format uses protobuf fully-qualified service name: `service.typeName + "/" + method.name`
 *
 * All matching patterns are executed in order: global -> service wildcard -> exact match.
 * Within each pattern, interceptors execute in array order.
 *
 * @example
 * ```typescript
 * const methods: MethodFilterMap = {
 *   "*": [logRequest],
 *   "admin.v1.AdminService/*": [requireAdmin],
 *   "user.v1.UserService/DeleteUser": [requireAdmin, auditLog],
 * };
 * ```
 */
export type MethodFilterMap = Record<string, Interceptor[]>;
