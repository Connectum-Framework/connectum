/**
 * Server implementation with explicit lifecycle
 *
 * Provides the new Server API (PRD v1.1) with explicit start/stop control.
 *
 * @module Server
 */

import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import type { DescFile, DescService } from "@bufbuild/protobuf";
import type { Client, ConnectRouter, HandlerContext, Interceptor, Transport } from "@connectrpc/connect";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { validateAdmissionOptions, validateListenOptions, validateShutdownOptions, validateShutdownSignals, warnIfReadLimitUnset } from "./admission.ts";
import { buildRoutes } from "./buildRoutes.ts";
import { CatalogDispatcher, type CatalogDispatchHost, remoteTransportCacheKey } from "./catalogDispatcher.ts";
import { CatalogConfigError } from "./catalogErrors.ts";
import { assertEnabledServicesAreSupplied, assertNoDuplicateService, assertResolvedTransport, normalizeEndpoint, validatePropagateHeaders } from "./catalogOptions.ts";
import type { Context } from "./context.ts";
import type { ServiceDefinition } from "./defineService.ts";
import { createShutdownReason } from "./finishStreamOnAbort.ts";
import { performGracefulShutdown } from "./gracefulShutdown.ts";
import { createLocalTransport } from "./localTransport.ts";
import { resolveLogger } from "./logger.ts";
import { withOutgoingInterceptors } from "./outgoingTransport.ts";
import { assertPeerVersions } from "./peerVersions.ts";
import { onProcessSignal } from "./processSignals.ts";
import { ShutdownManager } from "./ShutdownManager.ts";
import { assertCatalogShape } from "./serviceCatalog.ts";
import { TransportManager } from "./TransportManager.ts";
import { resolveEffectiveTransport, validateTransport } from "./TransportValidation.ts";
import type { CreateServerOptions, EventBusLike, ProtocolRegistration, Server, ServerClientOptions, ServerLogger, ShutdownHook, TransportServer } from "./types.ts";
import { ServerState } from "./types.ts";

/**
 * Server implementation class
 *
 * Internal implementation of the Server interface.
 * Use createServer() factory function to create instances.
 */
class ServerImpl extends EventEmitter implements Server {
    // =========================================================================
    // Private state
    // =========================================================================

    private _state: ServerState = ServerState.CREATED;
    private readonly _options: CreateServerOptions;
    private readonly _routes: ServiceDefinition[];
    private readonly _protocols: ProtocolRegistration[];
    private readonly _interceptors: Interceptor[];
    private readonly _outgoingInterceptors: Interceptor[];
    private readonly _registry: DescFile[] = [];
    /** Destination of the library's own lifecycle messages (`console` unless the `logger` option is set). */
    private readonly _logger: ServerLogger;
    private readonly _shutdownManager: ShutdownManager;
    private readonly _abortController = new AbortController();
    /** Ends of this server's subscriptions to the shared process signal listeners. */
    private readonly _signalSubscriptions: Array<() => void> = [];
    private _stopPromise: Promise<void> | null = null;
    /** Settles when start() has finished, successfully or not; set while the state is STARTING. */
    private _startSettled: Promise<void> | null = null;
    /** The stop() requested during start(): shared by every such call. */
    private _stopAfterStart: Promise<void> | null = null;
    private readonly _transport: TransportManager;
    private readonly _eventBus: EventBusLike | null = null;

    /**
     * Memoized output of buildRoutes() — populated on first access (either via
     * server.start() or via the in-process transport accessor). Once built, the
     * registered services/interceptors/protocols become immutable.
     */
    private _builtRoutes: ReturnType<typeof buildRoutes> | null = null;

    /** Memoized in-process transport (lazy, created on first localClient call) */
    private _localTransport: Transport | null = null;

    /**
     * Memoized in-process transport for `ctx.call` local dispatch. Distinct from
     * {@link _localTransport} because it carries `outgoingInterceptors` on the
     * client side (lazy, created on first local `ctx.call`).
     */
    private _catalogLocalTransport: Transport | null = null;

    /** Resolver-supplied remote transports, cached per `(typeName, endpoint)` key. */
    private readonly _remoteTransports = new Map<string, Transport>();

    /** Per-server engine behind `ctx.call`; wraps handlers + routes catalog calls. */
    private readonly _dispatcher: CatalogDispatcher;

    // =========================================================================
    // Constructor
    // =========================================================================

    constructor(options: CreateServerOptions) {
        super();
        validateAdmissionOptions(options);
        validateShutdownOptions(options.shutdown);
        validateShutdownSignals(options.shutdown);
        validateListenOptions(options);
        validatePropagateHeaders(options.propagateHeaders);
        this._logger = resolveLogger(options.logger);
        this._shutdownManager = new ShutdownManager(this._logger);
        this._transport = new TransportManager(this._logger);
        if (options.catalog !== undefined) assertCatalogShape(options.catalog, "createServer");
        this._options = options;
        this._routes = [];
        for (const service of options.services) {
            assertNoDuplicateService(this._routes, service, "createServer");
            this._routes.push(service);
        }
        this._protocols = [...(options.protocols ?? [])];
        this._interceptors = [...(options.interceptors ?? [])];
        this._outgoingInterceptors = [...(options.outgoingInterceptors ?? [])];
        this._eventBus = options.eventBus ?? null;

        // Engine behind ctx.call. The host closures read the live server state at
        // call time (routes are materialized by then), so there is no
        // construction-order coupling with route building.
        const host: CatalogDispatchHost = {
            catalog: options.catalog,
            // A frozen copy: what is forwarded must not change when the caller
            // later edits the array it passed (credentials forwarding is opt-in).
            propagateHeaders: Object.freeze([...(options.propagateHeaders ?? [])]),
            hasRemoteResolver: options.remoteResolver !== undefined,
            isLocal: (typeName) => this._getRegisteredServiceTypeNames().has(typeName),
            getLocalTransport: () => this._getCatalogLocalTransport(),
            resolveRemoteTransport: (typeName, endpoint) => this._resolveRemoteTransport(typeName, endpoint),
        };
        this._dispatcher = new CatalogDispatcher(host);

        // Last, so a construction that throws on invalid options has not warned.
        warnIfReadLimitUnset(options, this._logger);
    }

    // =========================================================================
    // State properties
    // =========================================================================

    get address(): AddressInfo | null {
        return this._transport.address;
    }

    get isRunning(): boolean {
        return this._state === ServerState.RUNNING;
    }

    get state(): ServerState {
        return this._state;
    }

    get transport(): TransportServer | null {
        return this._transport.server;
    }

    get routes(): ReadonlyArray<ServiceDefinition> {
        return this._routes;
    }

    get interceptors(): ReadonlyArray<Interceptor> {
        return this._interceptors;
    }

    get protocols(): ReadonlyArray<ProtocolRegistration> {
        return this._protocols;
    }

    get eventBus(): EventBusLike | null {
        return this._eventBus;
    }

    get shutdownSignal(): AbortSignal {
        return this._abortController.signal;
    }

    // =========================================================================
    // Shutdown hooks
    // =========================================================================

    onShutdown(handler: ShutdownHook): void;
    onShutdown(name: string, handler: ShutdownHook): void;
    onShutdown(name: string, dependencies: string[], handler: ShutdownHook): void;
    onShutdown(nameOrHandler: string | ShutdownHook, depsOrHandler?: string[] | ShutdownHook, handler?: ShutdownHook): void {
        if (this._state === ServerState.STOPPED) {
            throw new Error("Cannot add shutdown hook: server is already stopped");
        }
        // Delegate to ShutdownManager with the same overload signature
        if (typeof nameOrHandler === "function") {
            this._shutdownManager.addHook(nameOrHandler);
        } else if (typeof depsOrHandler === "function") {
            this._shutdownManager.addHook(nameOrHandler, depsOrHandler);
        } else {
            this._shutdownManager.addHook(nameOrHandler, depsOrHandler as string[], handler as ShutdownHook);
        }
    }

    // =========================================================================
    // Lifecycle methods
    // =========================================================================

    async start(): Promise<void> {
        if (this._state !== ServerState.CREATED) {
            throw new Error(`Cannot start server: current state is "${this._state}", expected "${ServerState.CREATED}"`);
        }

        this._state = ServerState.STARTING;

        // A stop() requested while starting waits on this and runs once the start has
        // settled. It resolves in `finally`, after the state is final, and before the
        // caller of start() is resumed.
        const settled = Promise.withResolvers<void>();
        this._startSettled = settled.promise;

        // The signal handlers exist from the first moment of the start: a SIGTERM during a
        // slow startup (a broker connect, say) is the one termination request an operator
        // cannot repeat, and without a handler the process dies abruptly, skipping hooks
        // and the event bus shutdown.
        this._setupAutoShutdown();

        try {
            await this._runStart();
        } finally {
            settled.resolve();
        }
    }

    private async _runStart(): Promise<void> {
        try {
            // A throwing start/ready listener is a startup failure: it takes
            // the rollback path below instead of leaving the server half-started.
            this.emit("start");

            // Shape check (always runs): enabledServices must be a subset of the
            // catalog. A typo here is a configuration mistake → CatalogConfigError.
            this._validateCatalogConfig();

            // Lazy-built path: routes may already have been materialized via
            // localClient()/client() before start(). _ensureRoutesBuilt()
            // memoizes the full BuildRoutesResult (including userServices and
            // jsonOptions) so transport validation below runs against the same
            // user-service slice regardless of when routes were built.
            const { handler, registry, userServices } = this._ensureRoutesBuilt();
            // Only push registry entries not already collected (lazy build may
            // have populated it before start()).
            if (this._registry.length === 0) {
                this._registry.push(...registry);
            }

            // Streaming kinds vs transport: USER bidi methods on a plaintext
            // HTTP/1.1 server hang silently at runtime — fail fast instead;
            // on a TLS server that also allows HTTP/1.1 the same hang is a
            // residual risk for HTTP/1.1-negotiating clients → one-time warn.
            // Protocol-contributed services (gRPC Reflection's
            // ServerReflectionInfo is bidi) are excluded: their transport
            // limitations are documented, not a user misconfiguration; so are
            // services declared in a mounted file but not mounted themselves.
            // The thrown error and the 'error' event below carry the SAME
            // object; the framework itself prints nothing (no double reporting).
            const validationError = validateTransport({
                services: userServices,
                // Boolean() mirrors TransportManager's truthy TLS check, so a
                // falsy-but-defined tls (e.g. null from untyped JS) is treated
                // as plaintext consistently with the actual transport selection.
                transport: resolveEffectiveTransport({ hasTls: Boolean(this._options.tls), allowHTTP1: this._options.allowHTTP1 }),
                mode: this._options.transportValidation ?? "error",
                logger: this._logger,
            });
            if (validationError) {
                throw validationError;
            }

            if (this._eventBus) {
                await this._eventBus.start({ signal: this._abortController.signal });
                this._shutdownManager.addHook("eventbus", async () => {
                    await this._eventBus?.stop();
                });
            }

            await this._transport.listen(handler, {
                port: this._options.port,
                host: this._options.host,
                tls: this._options.tls,
                allowHTTP1: this._options.allowHTTP1,
                handshakeTimeout: this._options.handshakeTimeout,
                http2Options: this._options.http2Options,
            });

            this._state = ServerState.RUNNING;
            this.emit("ready");
        } catch (error) {
            this._removeAutoShutdown();
            // RUNNING means listen() completed: only a ready listener can fail
            // after that point, and the bound port must not outlive start().
            if (this._state === ServerState.RUNNING) {
                this._transport.destroyAllSessions();
                await this._transport.close().catch(() => {});
                this._transport.dispose();
            }
            // Clean up event bus if it was started but transport failed
            if (this._eventBus) {
                await this._eventBus.stop().catch(() => {});
            }
            this._state = ServerState.STOPPED;
            this._reportError(error, false);
            throw error;
        }
    }

    async stop(): Promise<void> {
        // Guard against concurrent stop() calls — return existing promise if shutdown is in progress
        if (this._state === ServerState.STOPPING && this._stopPromise) {
            return this._stopPromise;
        }

        // Already stopped: nothing left to do. A repeated stop() is an expected
        // case (a signal handler and a manual call, or a retried shutdown hook),
        // so it resolves without touching the transport or emitting events again.
        if (this._state === ServerState.STOPPED) {
            return;
        }

        // A termination request that arrives while start() is still in progress is honoured,
        // not dropped: it waits for the start to settle and then stops the server. If the start
        // fails the server is already stopped, and there is nothing left to stop. A listener of
        // `ready` may have begun the stop by then: stop() then joins it, so this call settles with
        // the outcome of the shutdown instead of before it.
        if (this._state === ServerState.STARTING && this._startSettled) {
            this._stopAfterStart ??= this._startSettled.then(() => this.stop());
            return this._stopAfterStart;
        }

        if (this._state !== ServerState.RUNNING) {
            throw new Error(`Cannot stop server: current state is "${this._state}", expected "${ServerState.RUNNING}"`);
        }

        this._state = ServerState.STOPPING;
        // Both notifications below can call stop() synchronously.
        const stopped = Promise.withResolvers<void>();
        this._stopPromise = stopped.promise;
        stopped.resolve(this._runStop());
        return stopped.promise;
    }

    private async _runStop(): Promise<void> {
        // Phase 0: Notify listeners (e.g. healthcheck → NOT_SERVING). Every
        // listener runs even if an earlier one throws.
        this._emitIsolated("stopping");

        // Phase 1: Signal shutdown to ConnectRPC handlers (streaming RPCs). The reason
        // lets a stream that has to be cut end with `unavailable` instead of looking
        // like a complete response.
        this._abortController.abort(createShutdownReason());

        let failure: { readonly error: unknown } | undefined;
        try {
            this._armRepeatedSignal();

            // Phases 2-4 with timeout
            await performGracefulShutdown(this._transport, this._shutdownManager, {
                timeout: this._options.shutdown?.timeout ?? 30_000,
                forceCloseOnTimeout: this._options.shutdown?.forceCloseOnTimeout ?? true,
                logger: this._logger,
            });
        } catch (error) {
            failure = { error };
        }
        this._removeAutoShutdown();

        this._state = ServerState.STOPPED;
        this._stopPromise = null;
        // A failed shutdown still ends with "stop" (stopping → error → stop).
        if (failure) {
            this._reportError(failure.error, false);
        }
        this._emitIsolated("stop");
        if (failure) {
            throw failure.error;
        }
    }

    // =========================================================================
    // Runtime operations
    // =========================================================================

    addService(service: ServiceDefinition): void {
        if (this._state !== ServerState.CREATED) {
            throw new Error(`Cannot add service: server is already ${this._state}. Add services before calling start().`);
        }
        if (this._builtRoutes !== null) {
            throw new Error(
                "Cannot add service: routes have already been materialized (e.g. via server.localClient(), or server.hasService() for a service only a protocol provides). Add services before any local-transport access.",
            );
        }
        assertNoDuplicateService(this._routes, service, "addService");
        this._routes.push(service);
    }

    addInterceptor(interceptor: Interceptor): void {
        if (this._state !== ServerState.CREATED) {
            throw new Error(`Cannot add interceptor: server is already ${this._state}. Add interceptors before calling start().`);
        }
        if (this._builtRoutes !== null) {
            throw new Error(
                "Cannot add interceptor: routes have already been materialized (e.g. via server.localClient(), or server.hasService() for a service only a protocol provides). Add interceptors before any local-transport access.",
            );
        }
        this._interceptors.push(interceptor);
    }

    addProtocol(protocol: ProtocolRegistration): void {
        if (this._state !== ServerState.CREATED) {
            throw new Error(`Cannot add protocol: server is already ${this._state}. Add protocols before calling start().`);
        }
        if (this._builtRoutes !== null) {
            throw new Error(
                "Cannot add protocol: routes have already been materialized (e.g. via server.localClient(), or server.hasService() for a service only a protocol provides). Add protocols before any local-transport access.",
            );
        }
        this._protocols.push(protocol);
    }

    // =========================================================================
    // In-process transport
    // =========================================================================

    /**
     * Return a fully-typed ConnectRPC client backed by an in-process transport.
     *
     * The transport dispatches calls directly to handlers registered on this
     * server's `ConnectRouter`, without opening any TCP socket. Safe to call
     * before `server.start()`.
     *
     * @internal Implementation detail: see `createLocalTransport`.
     */
    localClient<T extends DescService>(service: T): Client<T> {
        let transport = this._localTransport;
        if (transport === null) {
            transport = createLocalTransport(this);
            this._localTransport = transport;
        }
        return createClient(service, transport);
    }

    /**
     * Synchronous lookup: is the given proto service descriptor served locally
     * by this `Server`?
     *
     * A service the application defines (`services`, `addService()`, filtered by
     * `enabledServices`) is answered from its definition, so a lookup before the
     * routes exist runs no lazy factory and leaves `addService()`,
     * `addInterceptor()` and `addProtocol()` available. A descriptor that no
     * definition covers can only come from a protocol; when protocols are
     * registered, what they mount is known only once the routes are built, so
     * that lookup builds them (and closes those methods) on first call.
     *
     * @example
     * ```typescript
     * if (server.hasService(GreeterService)) { /* local *\/ }
     * ```
     */
    hasService(desc: DescService): boolean {
        const { typeName } = desc;
        if (this._builtRoutes === null) {
            // Not built yet: the application's own definitions answer without
            // running lazy factories or freezing addService()/addInterceptor().
            const enabled = this._options.enabledServices;
            if (this._routes.some((definition) => definition.descriptor.typeName === typeName && (enabled === undefined || enabled.includes(typeName)))) {
                return true;
            }
            // Only protocols can still provide it, and what they mount is known
            // only once they register on a router: with none, the answer is no.
            if (this._protocols.length === 0) {
                return false;
            }
        }
        return this._getRegisteredServiceTypeNames().has(typeName);
    }

    /**
     * Unified client factory — routes to the in-process transport for locally
     * mounted services and to the configured `remoteResolver` for everything
     * else. The same call site works for monolith and split deployments.
     *
     * Eager checks (Q18): a non-local service with no `remoteResolver` is a
     * configuration mistake → `CatalogConfigError`; a resolver that returns
     * `null` is an operational miss → `ConnectError(Code.Unavailable)`.
     * `Code.Unimplemented` is reserved for a runtime `ctx.call` dispatch miss.
     *
     * Both branches carry `outgoingInterceptors`; `localClient()` is the plain
     * in-process client.
     *
     * @example
     * ```typescript
     * const inventory = server.client(InventoryService); // local or remote — same call
     * ```
     */
    client<T extends DescService>(service: T, options?: ServerClientOptions): Client<T> {
        if (this.hasService(service)) {
            // The catalog-routed client carries `outgoingInterceptors` on every
            // route; `localClient()` stays the plain in-process surface.
            return createClient(service, this._getCatalogLocalTransport());
        }
        if (!this._options.remoteResolver) {
            throw new CatalogConfigError(
                `Cannot create a client for "${service.typeName}": it is not mounted locally and no remoteResolver is configured. ` +
                    `Mount it locally (createServer({ services })) or configure createServer({ remoteResolver }).`,
            );
        }
        const endpoint = normalizeEndpoint(options?.endpoint);
        const transport = this._resolveRemoteTransport(service.typeName, endpoint);
        if (!transport) {
            const at = endpoint !== undefined ? ` (endpoint "${endpoint}")` : "";
            throw new ConnectError(`No route for service "${service.typeName}"${at}: the resolver returned null.`, Code.Unavailable);
        }
        return createClient(service, transport);
    }

    /**
     * Resolve (and cache) the `Transport` for a remote service via the configured
     * `remoteResolver`. Cached per unique `(typeName, endpoint)` key so the
     * resolver runs at most once per route.
     *
     * @internal
     */
    private _resolveRemoteTransport(typeName: string, endpoint?: string): Transport | null {
        const key = remoteTransportCacheKey(typeName, endpoint);
        const cached = this._remoteTransports.get(key);
        if (cached) return cached;
        const ctx = endpoint !== undefined ? { typeName, endpoint } : { typeName };
        const resolver = this._options.remoteResolver;
        if (resolver === undefined) return null;
        const answer: unknown = resolver(ctx);
        if (answer === null) return null;
        // Checked before anything is cached: an invalid value kept in the cache
        // would fail every later call to this route the same way.
        const resolved = assertResolvedTransport(answer, typeName);
        // The resolver's transport is opaque (its own interceptors are fixed at
        // construction), so the server's outgoing chain is applied around it —
        // once per call, outside the transport's own middleware. With an empty
        // chain the resolver's transport is cached as is.
        const transport = withOutgoingInterceptors(resolved, this._outgoingInterceptors);
        this._remoteTransports.set(key, transport);
        return transport;
    }

    /**
     * In-process transport used by `ctx.call` and `server.client()` to dispatch
     * to locally-mounted services. Carries `outgoingInterceptors` on the client side (so the OTel
     * client interceptor and any user-supplied outgoing interceptor wrap the
     * call), distinguishing it from {@link localClient}'s plain transport.
     * Lazily built and memoized.
     *
     * @internal
     */
    private _getCatalogLocalTransport(): Transport {
        if (this._catalogLocalTransport === null) {
            this._catalogLocalTransport = createLocalTransport(this, { interceptors: this._outgoingInterceptors });
        }
        return this._catalogLocalTransport;
    }

    /**
     * Validate the catalog configuration at startup. The always-on shape
     * check: every `enabledServices` entry must be a known catalog key (when a
     * `catalog` is configured) and the type name of a supplied service. A
     * mismatch is a programmer error → `CatalogConfigError`.
     *
     * @internal
     */
    private _validateCatalogConfig(): void {
        const { catalog, enabledServices } = this._options;
        if (!enabledServices) return;
        if (catalog) {
            const missing = enabledServices.filter((name) => !Object.hasOwn(catalog, name));
            if (missing.length > 0) {
                const known = Object.keys(catalog);
                throw new CatalogConfigError(
                    `enabledServices lists ${missing.length} typeName(s) absent from the catalog: ${missing.join(", ")}. ` +
                        `Known catalog services: ${known.length > 0 ? known.join(", ") : "(none)"}.`,
                );
            }
        }
        assertEnabledServicesAreSupplied(enabledServices, new Set(this._routes.map((service) => service.descriptor.typeName)));
    }

    /**
     * Materialize the ConnectRouter routes callback. Idempotent: subsequent
     * calls return the same memoized result, and further mutations to
     * services/interceptors/protocols are rejected.
     *
     * @internal Used by Server.start() and createLocalTransport().
     */
    _ensureRoutesBuilt(): ReturnType<typeof buildRoutes> {
        if (this._builtRoutes === null) {
            this._builtRoutes = buildRoutes({
                services: this._routes,
                protocols: this._protocols,
                interceptors: this._interceptors,
                shutdownSignal: this._abortController.signal,
                registerContext: this._dispatcher,
                // Thread server-wide jsonOptions through the lazy path too, so
                // in-process and HTTP transports share identical JSON
                // serialization (otherwise jsonOptions would be silently
                // dropped on the lazy-built route materialization).
                ...(this._options.jsonOptions ? { jsonOptions: this._options.jsonOptions } : {}),
                // Admission defaults for the HTTP adapter; the in-process
                // routers receive the same values via _getAdmissionOptions().
                ...this._getAdmissionOptions(),
                // Mount only the locally-enabled services; the rest are remote.
                ...(this._options.enabledServices ? { enabledServices: this._options.enabledServices } : {}),
            });
            // Lazy-built path: populate registry now so server.routes consumers
            // see the same DescFile[] before start().
            if (this._registry.length === 0) {
                this._registry.push(...this._builtRoutes.registry);
            }
        }
        return this._builtRoutes;
    }

    /**
     * Expose the underlying `(router) => void` route-registration callback
     * for in-process transport construction.
     *
     * @internal
     */
    _getRoutesCallback(): (router: ConnectRouter) => void {
        return this._ensureRoutesBuilt().routes;
    }

    /**
     * Expose the registered server-side interceptors as a fresh array.
     *
     * @internal
     */
    _getServerInterceptors(): Interceptor[] {
        return [...this._interceptors];
    }

    /**
     * The server-level `requestGate` / `readMaxBytes` defaults, containing
     * only the keys the user set. Shared by the HTTP adapter and every
     * in-process router so both transports admit requests identically, and
     * an unset option never appears as an own `undefined` key (which would
     * change nothing upstream today, but keeps the router options exactly as
     * they were for servers that do not opt in).
     *
     * @internal
     */
    _getAdmissionOptions(): Pick<CreateServerOptions, "requestGate" | "readMaxBytes"> {
        const { requestGate, readMaxBytes } = this._options;
        return {
            ...(requestGate !== undefined ? { requestGate } : {}),
            ...(readMaxBytes !== undefined ? { readMaxBytes } : {}),
        };
    }

    /**
     * Expose the set of `DescService.typeName` strings actually registered via
     * `router.service()` in this server. Drives auto-routing in
     * {@link ServerImpl.client}.
     *
     * @internal
     */
    _getRegisteredServiceTypeNames(): ReadonlySet<string> {
        return this._ensureRoutesBuilt().registeredServiceTypeNames;
    }

    /**
     * Build a catalog {@link Context} over a (typically synthetic)
     * `HandlerContext`, driving the same dispatcher as a live request. Used by
     * `@connectum/testing`'s `createMockContext` to test handler `ctx.call` /
     * `ctx.stream` logic in isolation.
     *
     * @internal
     */
    _makeCatalogContext(hctx: HandlerContext): Context {
        return this._dispatcher.makeContext(hctx);
    }

    // =========================================================================
    // Private methods
    // =========================================================================

    private _setupAutoShutdown(): void {
        const { shutdown = {} } = this._options;

        if (!shutdown.autoShutdown) {
            return;
        }

        const signals = shutdown.signals ?? ["SIGTERM", "SIGINT"];

        for (const signal of signals) {
            const handler = () => {
                this._logger.info(`Received ${signal}, initiating graceful shutdown...`);
                // stop() has already reported a failed shutdown through "error";
                // reporting it again would duplicate the event and, without an
                // "error" listener, turn it into an unhandled rejection.
                const duringStart = this._state === ServerState.STARTING;
                this.stop().catch(() => {});
                if (duringStart) {
                    // The stop now waits for a start that may never settle. A repeated
                    // signal must be able to end the process, exactly as it does once a
                    // running server has begun to stop.
                    this._armRepeatedSignal();
                }
            };

            this._signalSubscriptions.push(onProcessSignal(signal, handler));
        }
    }

    /**
     * Invoke the listeners of a shutdown-phase event one by one, each isolated:
     * a throwing listener is reported but neither hides the remaining
     * listeners nor interrupts the shutdown. `rawListeners` keeps `once()`
     * semantics.
     */
    private _emitIsolated(event: "stopping" | "stop"): void {
        for (const listener of this.rawListeners(event)) {
            try {
                listener.call(this);
            } catch (error) {
                this._reportError(error, true);
            }
        }
    }

    /**
     * Report a failure through the "error" event. Without an "error" listener
     * `emit("error")` would throw out of the lifecycle code; the failure is
     * printed instead when nothing else carries it (`printIfUnheard`), and is
     * left to the rejected promise otherwise.
     */
    private _reportError(error: unknown, printIfUnheard: boolean): void {
        const err = error instanceof Error ? error : new Error(String(error));
        if (this.listenerCount("error") === 0) {
            if (printIfUnheard) {
                this._logger.error("Unhandled error in a server lifecycle listener:", err);
            }
            return;
        }
        try {
            this.emit("error", err);
        } catch (listenerError) {
            this._logger.error("An 'error' listener threw:", listenerError);
        }
    }

    /**
     * Replace the signal handlers of a stop that has begun with ones that make a
     * repeated signal explicit.
     *
     * A repeated SIGTERM/SIGINT ends the process at once: it is the operator's
     * only way out of a shutdown that hangs (a hook that never settles is not
     * bounded by `shutdown.timeout`). The process dies as it would with no
     * handler installed, but only after saying so in the log, because a process
     * that disappears in the middle of its hooks looks like a crash otherwise.
     * When another listener for the signal exists (the application's own, or
     * another server's), Node.js would not have applied the default action, so
     * none is applied here either; the signal has already reached that listener.
     * A `process.once` listener that already ran for this very signal has been
     * removed by Node.js and is no longer visible, so it is not counted.
     * Does nothing without `autoShutdown`.
     */
    private _armRepeatedSignal(): void {
        const { shutdown = {} } = this._options;
        if (!shutdown.autoShutdown) {
            return;
        }
        this._removeAutoShutdown();
        for (const signal of shutdown.signals ?? ["SIGTERM", "SIGINT"]) {
            const handler = () => {
                this._removeAutoShutdown();
                if (process.listenerCount(signal) > 0) {
                    this._logger.warn(
                        `Received ${signal} again while the server is shutting down; other listeners handle it, so the process keeps running until the shutdown completes`,
                    );
                    return;
                }
                this._logger.warn(`Received ${signal} again while the server is shutting down; the process is terminated now, without waiting for the remaining shutdown hooks`);
                // No listener is left, so re-sending the signal applies its default action: the process ends by this signal.
                process.kill(process.pid, signal);
            };
            this._signalSubscriptions.push(onProcessSignal(signal, handler));
        }
    }

    private _removeAutoShutdown(): void {
        for (const unsubscribe of this._signalSubscriptions) {
            unsubscribe();
        }
        this._signalSubscriptions.length = 0;
    }
}

/**
 * Create a new server instance
 *
 * Returns an unstarted server. Call server.start() to begin accepting connections.
 *
 * @param options - Server configuration options
 * @returns Unstarted server instance
 *
 * @example
 * ```typescript
 * import { createServer } from '@connectum/core';
 * import { Healthcheck, healthcheckManager, ServingStatus } from '@connectum/healthcheck';
 * import { Reflection } from '@connectum/reflection';
 *
 * const server = createServer({
 *   services: [myRoutes],
 *   protocols: [Healthcheck({ httpEnabled: true }), Reflection()],
 *   shutdown: { autoShutdown: true },
 * });
 *
 * server.on('ready', () => {
 *   healthcheckManager.update(ServingStatus.SERVING);
 * });
 *
 * await server.start();
 * ```
 */
export function createServer(options: CreateServerOptions): Server {
    // Fail at construction, before any route is built: an out-of-range protobuf or
    // Connect would otherwise surface later as mismatched types or a broken handler.
    assertPeerVersions();
    return new ServerImpl(options);
}
