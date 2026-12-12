/**
 * Proto option reader utilities.
 *
 * Reads authorization configuration from protobuf custom options
 * defined in connectum/auth/v1/options.proto. Merges service-level
 * defaults with method-level overrides and caches the result.
 *
 * @module proto/reader
 */

import type { DescMethod, DescService } from "@bufbuild/protobuf";
import { getOption, hasOption, isFieldSet } from "@bufbuild/protobuf";
import { MethodAuthSchema, method_auth, ServiceAuthSchema, service_auth } from "#gen/connectum/auth/v1/options_pb.js";
import type { ResolvedResourceRule } from "./resource-rules.ts";
import { resolveResourceRules } from "./resource-rules.ts";

/**
 * Resolved authorization configuration for a single RPC method.
 *
 * Result of merging service-level defaults with method-level overrides.
 */
export interface ResolvedMethodAuth {
    /** Whether the method is public (skip authn + authz). */
    readonly public: boolean;
    /**
     * Whether the method is internal (service-to-service): skip end-user (JWT)
     * authentication, but require an internal trust marker established by
     * {@link createInternalAuthInterceptor}. Distinct from `public`. See ADR-029.
     */
    readonly internal: boolean;
    /** Authorization policy: "allow", "deny", or undefined (use interceptor default). */
    readonly policy: "allow" | "deny" | undefined;
    /**
     * True when `policy` was not set on the method but taken from the service `default_policy`.
     * A denial inherited that way is a default, which a declared resource rule replaces; a
     * `policy: "deny"` of the method itself is not. Absent otherwise, so that test doubles of this
     * type written before the field existed keep compiling.
     */
    readonly policyInherited?: boolean | undefined;
    /**
     * Required roles and scopes, or undefined if none specified.
     *
     * An empty `roles` or `scopes` list places no restriction on that dimension;
     * `requires {}` (both empty) admits any authenticated caller.
     */
    readonly requires:
        | {
              readonly roles: readonly string[];
              readonly scopes: readonly string[];
          }
        | undefined;
    /**
     * Per-object requirements declared on the method, in declaration order. Absent when the method
     * declares none. Optional so that test doubles of this type written before the field existed
     * keep compiling.
     */
    readonly resources?: readonly ResolvedResourceRule[] | undefined;
}

/**
 * Where a resolved authorization field comes from.
 *
 * `"method"` - the method's own option sets the field; `"service"` - the service
 * default does; `"none"` - neither level sets it and the built-in default applies.
 */
export type AuthOrigin = "method" | "service" | "none";

/**
 * Resolved authorization of a method and the origin of each inheritable field.
 * Resource rules are always declared directly on the method.
 *
 * Result of {@link explainMethodAuth}.
 */
export interface ExplainedMethodAuth {
    /** The authorization the method resolves to, the same value {@link resolveMethodAuth} returns. */
    readonly resolved: ResolvedMethodAuth;
    /**
     * Origin of each inheritable field. A method can take
     * `requires` from itself and `policy` from the service at the same time.
     */
    readonly origin: {
        readonly public: AuthOrigin;
        readonly internal: AuthOrigin;
        readonly requires: AuthOrigin;
        readonly policy: AuthOrigin;
    };
}

/** Cache for explained method auth to avoid repeated proto reads. */
const explainedCache = new WeakMap<DescMethod, ExplainedMethodAuth>();

/**
 * Default resolved auth when no proto options are set.
 */
const DEFAULT_RESOLVED: ResolvedMethodAuth = {
    public: false,
    internal: false,
    policy: undefined,
    requires: undefined,
};

/**
 * Resolve the effective authorization configuration for an RPC method.
 *
 * Merges service-level defaults (`service_auth`) with method-level overrides
 * (`method_auth`). Method-level settings take priority over service-level ones.
 *
 * Results are cached in a `WeakMap` keyed by `DescMethod` (singleton per method,
 * so 100% cache hit after the first call for each method). Returns the `resolved`
 * part of {@link explainMethodAuth}, which reports where each inheritable field comes from.
 *
 * Priority (method overrides service):
 * ```
 * method.public       -> service.public           -> false
 * method.internal     -> service.internal         -> false
 * method.requires     -> service.default_requires -> undefined
 * method.policy       -> service.default_policy    -> undefined
 * ```
 *
 * @param method - The protobuf method descriptor
 * @returns Resolved authorization configuration
 * @throws {Error} When the effective `policy` / `default_policy` is neither empty, `"allow"` nor `"deny"`,
 *   or when the method resolves to both `public` and `internal`. A failed resolution is not cached.
 * @throws {ResourceRuleError} When a `resources` rule cannot be used: empty action, a field path that is
 *   not a singular string field of the request, a missing or conflicting type declaration, a rule on a
 *   public method, or a rule on a client- or bidirectional-streaming method
 */
export function resolveMethodAuth(method: DescMethod): ResolvedMethodAuth {
    return explainMethodAuth(method).resolved;
}

/**
 * Resolve authorization for an RPC method and report the origin of each inheritable field.
 *
 * The merge is per field: a method can take `requires` from itself and `policy` from the
 * service default at the same time, so the origin is reported for each field separately.
 * The same computation backs {@link resolveMethodAuth}, which returns its `resolved` part;
 * both share one cache and return the same objects.
 *
 * @param method - The protobuf method descriptor
 * @returns The resolved authorization and, for each inheritable field, whether it comes from the method's
 *   own option, from the service default, or from neither
 * @throws {Error} Under the same conditions as {@link resolveMethodAuth}: an effective policy
 *   that is not `"allow"` or `"deny"`, or a method that resolves to both `public` and `internal`.
 *   A failed resolution is not cached.
 * @throws {ResourceRuleError} When a method declares an invalid resource rule.
 */
export function explainMethodAuth(method: DescMethod): ExplainedMethodAuth {
    const cached = explainedCache.get(method);
    if (cached !== undefined) {
        return cached;
    }

    const result = computeMethodAuth(method);
    explainedCache.set(method, result);
    return result;
}

/**
 * Compute the resolved auth for a method and the origin of each field (uncached).
 */
function computeMethodAuth(method: DescMethod): ExplainedMethodAuth {
    const service = method.parent;

    // Read service-level defaults
    const hasServiceAuth = hasOption(service, service_auth);
    const svcAuth = hasServiceAuth ? getOption(service, service_auth) : undefined;

    // Read method-level overrides
    const hasMethodAuth = hasOption(method, method_auth);
    const mtdAuth = hasMethodAuth ? getOption(method, method_auth) : undefined;

    // If neither option is set, return default
    if (svcAuth === undefined && mtdAuth === undefined) {
        return {
            resolved: DEFAULT_RESOLVED,
            origin: { public: "none", internal: "none", requires: "none", policy: "none" },
        };
    }

    // Resolve `public` field with presence-aware override logic.
    // Method-level explicit setting takes priority over service-level.
    // Uses isFieldSet() to distinguish "not set" from "set to false" in proto2 optional bool.
    // The origin and the value are taken from the same decision, so a reported origin
    // always names the level the value came from.
    const methodPublicSet = mtdAuth !== undefined && isFieldSet(mtdAuth, MethodAuthSchema.field.public);
    const servicePublicSet = svcAuth !== undefined && isFieldSet(svcAuth, ServiceAuthSchema.field.public);
    const publicOrigin: AuthOrigin = methodPublicSet ? "method" : servicePublicSet ? "service" : "none";
    const isPublic = publicOrigin === "method" ? mtdAuth?.public === true : publicOrigin === "service" ? svcAuth?.public === true : false;

    // Resolve `internal` field with the same presence-aware override logic as `public`.
    const methodInternalSet = mtdAuth !== undefined && isFieldSet(mtdAuth, MethodAuthSchema.field.internal);
    const serviceInternalSet = svcAuth !== undefined && isFieldSet(svcAuth, ServiceAuthSchema.field.internal);
    const internalOrigin: AuthOrigin = methodInternalSet ? "method" : serviceInternalSet ? "service" : "none";
    const isInternal = internalOrigin === "method" ? mtdAuth?.internal === true : internalOrigin === "service" ? svcAuth?.internal === true : false;

    // A method is either reachable without an end-user identity because anyone
    // may call it (`public`) or because only a trusted peer service may call it
    // (`internal`). Both at once has no coherent reading — `public` would win and
    // silently open an internal method to everyone — so the contract is refused.
    if (isPublic && isInternal) {
        throw new Error(
            `@connectum/auth: ${service.typeName}/${method.name} is marked both public and internal, which contradicts itself ` +
                `(public skips every check, internal requires a trusted peer). ` +
                `To make the method public set "public: true, internal: false" on it; to make it internal set "internal: true, public: false" ` +
                `(a method-level "public: false" also overrides a "public: true" inherited from the service).`,
        );
    }

    // Resolve `requires` field.
    // Method-level requires overrides service-level default_requires.
    // An empty `roles` or `scopes` list places no restriction on that dimension
    // and `requires {}` means "authenticated callers only" (see satisfiesRequirements).
    // A submessage field is undefined when not set in proto2, so "set" means present:
    // `requires {}` is set and replaces the service default as a whole.
    let requires: ResolvedMethodAuth["requires"];
    let requiresOrigin: AuthOrigin;
    if (mtdAuth !== undefined && mtdAuth.requires !== undefined) {
        requires = {
            roles: mtdAuth.requires.roles,
            scopes: mtdAuth.requires.scopes,
        };
        requiresOrigin = "method";
    } else if (svcAuth !== undefined && svcAuth.defaultRequires !== undefined) {
        requires = {
            roles: svcAuth.defaultRequires.roles,
            scopes: svcAuth.defaultRequires.scopes,
        };
        requiresOrigin = "service";
    } else {
        requiresOrigin = "none";
    }

    // Resolve `policy` field.
    // Method-level policy overrides service-level default_policy.
    // For proto2 optional string: default is "", so non-empty means explicitly set.
    // Both values are validated even when the method policy wins: a typo in the service
    // default must not stay hidden just because every method happens to set its own policy.
    const servicePolicy = svcAuth !== undefined && svcAuth.defaultPolicy !== "" ? normalizePolicy(svcAuth.defaultPolicy, method, "service_auth.default_policy") : undefined;
    const methodPolicy = mtdAuth !== undefined && mtdAuth.policy !== "" ? normalizePolicy(mtdAuth.policy, method, "method_auth.policy") : undefined;
    const policyOrigin: AuthOrigin = methodPolicy !== undefined ? "method" : servicePolicy !== undefined ? "service" : "none";
    const policy = methodPolicy ?? servicePolicy;
    const policyInherited = policyOrigin === "service";

    // Resource rules exist on the method only: a resource is always specific to one method's request.
    const resources = mtdAuth !== undefined ? resolveResourceRules(method, mtdAuth.resources, isPublic) : undefined;

    return {
        resolved: { public: isPublic, internal: isInternal, policy, requires, ...(policyInherited && { policyInherited }), ...(resources !== undefined && { resources }) },
        origin: { public: publicOrigin, internal: internalOrigin, requires: requiresOrigin, policy: policyOrigin },
    };
}

/**
 * Validate a non-empty policy string and narrow it to "allow" | "deny".
 *
 * Anything else (`"Allow"`, `"dney"`, `"permit"`) is a typo in the contract. Treating it
 * as "not set" would hand the decision to the interceptor default without a trace, so it
 * is an error that names the value, the method and the option. The comparison is
 * case-sensitive on purpose: the accepted spellings are exactly the two documented ones.
 */
function normalizePolicy(value: string, method: DescMethod, option: "method_auth.policy" | "service_auth.default_policy"): "allow" | "deny" {
    if (value === "allow") return "allow";
    if (value === "deny") return "deny";
    throw new Error(
        `@connectum/auth: invalid ${option} ${JSON.stringify(value)} on ${method.parent.typeName}/${method.name}; ` +
            `expected "allow" or "deny" (case-sensitive), or leave it unset to use the interceptor default.`,
    );
}

/**
 * Get the list of public method patterns from a set of service descriptors.
 *
 * Iterates over all methods in the given services, resolves their auth
 * configuration, and returns patterns for methods marked as `public`.
 *
 * The returned patterns follow the `"service.typeName/method.name"` format
 * used by `skipMethods` in auth interceptors.
 *
 * @param services - Service descriptors to scan
 * @returns Array of method patterns in `"ServiceTypeName/MethodName"` format
 *
 * @example
 * ```typescript
 * import { getPublicMethods } from '@connectum/auth/proto';
 *
 * const publicMethods = getPublicMethods([GreeterService, HealthService]);
 * // ["greet.v1.GreeterService/SayHello", "grpc.health.v1.Health/Check"]
 *
 * const authn = createAuthInterceptor({
 *   skipMethods: publicMethods,
 *   verifyCredentials: myVerifier,
 * });
 * ```
 */
export function getPublicMethods(services: readonly DescService[]): string[] {
    const patterns: string[] = [];

    for (const service of services) {
        for (const method of service.methods) {
            const resolved = resolveMethodAuth(method);
            if (resolved.public) {
                patterns.push(`${service.typeName}/${method.name}`);
            }
        }
    }

    return patterns;
}

/**
 * Get the list of internal method patterns from a set of service descriptors.
 *
 * Iterates over all methods in the given services, resolves their auth
 * configuration, and returns patterns for methods marked as `internal`.
 *
 * Mirrors {@link getPublicMethods}. Internal methods skip end-user (JWT)
 * authentication — feed these into the JWT auth interceptor's `skipMethods`
 * exactly like public methods — but, unlike public methods, they still require
 * an internal trust marker established by {@link createInternalAuthInterceptor}.
 *
 * The returned patterns follow the `"service.typeName/method.name"` format
 * used by `skipMethods` in auth interceptors.
 *
 * @param services - Service descriptors to scan
 * @returns Array of method patterns in `"ServiceTypeName/MethodName"` format
 *
 * @example
 * ```typescript
 * import { getInternalMethods, getPublicMethods } from '@connectum/auth/proto';
 *
 * // JWT auth skips both public and internal methods;
 * // the internal interceptor then enforces the trust marker on internal ones.
 * const jwtAuth = createJwtAuthInterceptor({
 *   jwksUri: '...',
 *   skipMethods: [...getPublicMethods(services), ...getInternalMethods(services)],
 * });
 * ```
 */
export function getInternalMethods(services: readonly DescService[]): string[] {
    const patterns: string[] = [];

    for (const service of services) {
        for (const method of service.methods) {
            const resolved = resolveMethodAuth(method);
            if (resolved.internal) {
                patterns.push(`${service.typeName}/${method.name}`);
            }
        }
    }

    return patterns;
}
