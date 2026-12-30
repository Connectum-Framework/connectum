/**
 * @connectum/auth
 *
 * Authentication and authorization interceptors for Connectum.
 *
 * Provides nine interceptor factories:
 * - createAuthInterceptor() — generic, pluggable authentication
 * - createJwtAuthInterceptor() — JWT convenience with jose
 * - createGatewayAuthInterceptor() — gateway-injected headers
 * - createInternalAuthInterceptor() — internal (service-to-service) trust marker
 * - createSessionAuthInterceptor() — session-based auth (better-auth, etc.)
 * - createAuthzInterceptor() — declarative rules-based authorization
 * - createProtoAuthzInterceptor() — proto-option-driven authorization
 * - createClientBearerInterceptor() — client-side Bearer token
 * - createClientGatewayInterceptor() — client-side gateway service-to-service auth
 *
 * Plus context propagation via AsyncLocalStorage and request headers.
 *
 * @module @connectum/auth
 * @mergeModuleWith <project>
 */

// Interceptor factories (server-side)
export { createAuthInterceptor } from "./auth-interceptor.ts";
export { createAuthzInterceptor } from "./authz-interceptor.ts";
// Cache
export { LruCache } from "./cache.ts";
// Interceptor factories (client-side)
export { createClientBearerInterceptor } from "./client-bearer-interceptor.ts";
export { createClientGatewayInterceptor } from "./client-gateway-interceptor.ts";
// Context management
export { authContextStorage, getAuthContext, requireAuthContext } from "./context.ts";
export type { AuthzDeniedDetails } from "./errors.ts";
export { AuthzDeniedError } from "./errors.ts";
export { createGatewayAuthInterceptor } from "./gateway-auth-interceptor.ts";
// Header utilities
export { parseAuthHeaders, setAuthHeaders } from "./headers.ts";
// Identity mapping
export type { ClaimMapper, ClaimPath, ClaimsMapping, MappedField } from "./identity-mapping.ts";
export { claimKeys, claimList, IdentityMappingError, normalizeList, resolvePath } from "./identity-mapping.ts";
// Internal (service-to-service) auth
export { createInternalAuthInterceptor, meshIdentityTrust, sharedSecretTrust, signedTokenTrust } from "./internal-auth-interceptor.ts";
export { createJwtAuthInterceptor } from "./jwt-auth-interceptor.ts";
// Method pattern matching
export { matchesMethodPattern } from "./method-match.ts";
// Proto-based authorization
export { createProtoAuthzInterceptor } from "./proto/proto-authz-interceptor.ts";
export type { AuthOrigin, ExplainedMethodAuth, ResolvedMethodAuth } from "./proto/reader.ts";
export { explainMethodAuth, getInternalMethods, getPublicMethods, resolveMethodAuth } from "./proto/reader.ts";
export type { ResolvedResourceRule } from "./proto/resource-rules.ts";
export { ResourceRuleError } from "./proto/resource-rules.ts";
export { createSessionAuthInterceptor } from "./session-auth-interceptor.ts";

// Types and constants
export type {
    AuthContext,
    AuthInterceptorOptions,
    AuthzInterceptorOptions,
    AuthzRule,
    CacheOptions,
    ClientBearerInterceptorOptions,
    ClientGatewayInterceptorOptions,
    GatewayAuthInterceptorOptions,
    GatewayHeaderFormat,
    GatewayHeaderMapping,
    GatewayListHeader,
    HideExistence,
    InterceptorFactory,
    InternalAuthInterceptorOptions,
    InternalTrustSource,
    JwksOptions,
    JwtAuthInterceptorOptions,
    MeshIdentityEntry,
    MeshIdentityTrustOptions,
    ProtoAuthzInterceptorOptions,
    ResourceAuthorizer,
    ResourceAuthzLogger,
    ResourceCheck,
    ResourceDecision,
    SessionAuthInterceptorOptions,
    SharedSecretTrustOptions,
    SignedTokenIssuer,
    SignedTokenTrustOptions,
} from "./types.ts";

export { AUTH_HEADERS, AuthzEffect } from "./types.ts";
