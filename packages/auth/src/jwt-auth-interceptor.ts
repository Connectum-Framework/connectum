/**
 * JWT authentication interceptor
 *
 * Convenience wrapper for JWT-based authentication using the jose library.
 * Supports JWKS remote key sets, HMAC secrets, and asymmetric public keys.
 *
 * @module jwt-auth-interceptor
 */

import type { Interceptor } from "@connectrpc/connect";
import { Code, ConnectError } from "@connectrpc/connect";
import { createRemoteJWKSet, type JWTVerifyOptions, type JWTVerifyResult, jwtVerify } from "jose";
import { createAuthInterceptor } from "./auth-interceptor.ts";
import { isUsableSubject } from "./headers.ts";
import { assertClaimsMapping, hasMappedName, hasMappedSubject, IdentityMappingError, mapIdentityClaims, readStandardScopes, refuseUnreadableIdentity } from "./identity-mapping.ts";
import { assertExpectedClaim, assertJwksOptions, assertMaxTokenAge, assertPropagatedClaims, assertTokenAcceptance } from "./option-validation.ts";
import { discardThenableRejection } from "./thenable.ts";
import type { AuthContext, JwtAuthInterceptorOptions } from "./types.ts";

/**
 * Get minimum HMAC key size in bytes per RFC 7518.
 * HS256 requires 32 bytes, HS384 requires 48, HS512 requires 64.
 */
function getMinHmacKeyBytes(algorithms?: string[]): number {
    if (!algorithms) return 32;
    if (algorithms.includes("HS512")) return 64;
    if (algorithms.includes("HS384")) return 48;
    return 32;
}

/**
 * Build a JWT verification function from options.
 *
 * Separates JWKS (dynamic key resolution) from static keys (HMAC / asymmetric)
 * to satisfy jose's overloaded jwtVerify signatures.
 *
 * Priority: jwksUri > publicKey > secret
 */
function buildVerifier(options: JwtAuthInterceptorOptions, verifyOptions: JWTVerifyOptions): (token: string) => Promise<JWTVerifyResult> {
    if (options.jwksUri) {
        // Only the settings the caller gave are passed on, so an omitted one keeps jose's default.
        const { cooldownDuration, cacheMaxAge, timeoutDuration } = options.jwks ?? {};
        const jwks = createRemoteJWKSet(new URL(options.jwksUri), {
            ...(cooldownDuration !== undefined && { cooldownDuration }),
            ...(cacheMaxAge !== undefined && { cacheMaxAge }),
            ...(timeoutDuration !== undefined && { timeoutDuration }),
        });
        return (token) => jwtVerify(token, jwks, verifyOptions);
    }
    if (options.publicKey) {
        const key = options.publicKey;
        return (token) => jwtVerify(token, key, verifyOptions);
    }
    if (options.secret) {
        const key = new TextEncoder().encode(options.secret);
        const minBytes = getMinHmacKeyBytes(options.algorithms);
        if (key.byteLength < minBytes) {
            throw new Error(
                `@connectum/auth: HMAC secret must be at least ${minBytes} bytes (${minBytes * 8} bits) per RFC 7518. ` +
                    `Got ${key.byteLength} bytes. Generate with: openssl rand -base64 ${minBytes}`,
            );
        }
        return (token) => jwtVerify(token, key, verifyOptions);
    }
    throw new Error("@connectum/auth: JWT interceptor requires one of: jwksUri, secret, or publicKey");
}

/**
 * Throw an Unauthenticated error for a missing JWT subject claim.
 */
function throwMissingSubject(): never {
    throw new ConnectError("JWT missing subject claim", Code.Unauthenticated);
}

/**
 * Create a JWT authentication interceptor.
 *
 * Convenience wrapper around createAuthInterceptor() that handles
 * JWT extraction from Authorization header, verification via jose,
 * and standard claim mapping to AuthContext.
 *
 * A token is accepted only with a `sub` (or the claim named by `claimsMapping.subject`)
 * that is a string holding a character after the control characters are removed (tab is kept);
 * otherwise the call ends with `Unauthenticated: JWT missing subject claim`.
 *
 * With `jwksUri`, a failure to get the key set (the identity provider is down, answers with an
 * error or garbage, or does not answer within `jwks.timeoutDuration`) ends the call with
 * `Unauthenticated: Authentication failed`, the same as a bad token; nothing is logged. A token signed
 * with a key that is not in the cached key set triggers a refetch only once `jwks.cooldownDuration`
 * (30 s by default) has passed since the last successful fetch, and a cached key set older than
 * `jwks.cacheMaxAge` (10 min by default) is fetched again on the next call, which can come before the
 * cooldown ends. After a key rotation such a token is therefore rejected for up to the cooldown, and a
 * retired key keeps verifying only until the next fetch (at the latest when the cache expires); both
 * are upper bounds, not fixed periods.
 *
 * Roles, scopes, name and subject are read through `claimsMapping`, which takes a dot path, an array
 * of literal segments (for a claim named like a URL) or a function of the claims. A roles or scopes
 * claim that is present but is neither an array of strings nor a string ends the call with
 * `Unauthenticated: Invalid identity claim: roles at <path>: expected string list, got ...`; the
 * claim value is never in the message. A mapped subject has no fallback to `sub`.
 *
 * With `typ` and `acceptToken` the interceptor can refuse a validly signed token of the wrong kind,
 * such as an ID token sent where an access token is expected; without them it accepts every token
 * that passes signature, issuer, audience and expiry.
 *
 * @param options - JWT authentication options
 * @returns ConnectRPC interceptor
 * @throws {TypeError} When `issuer` or `audience` is present and is an empty string, an array with an empty or non-string entry, or another type
 * @throws {RangeError} When `maxTokenAge` is present and is not a finite number greater than 0, or is a blank string
 * @throws {TypeError} When `propagatedClaims` is present and is not an array of non-empty strings
 * @throws {TypeError} When a defined `claimsMapping` field is neither a string, a non-empty array of non-empty strings nor a function. An empty string leaves that field unmapped.
 * @throws {TypeError} When `typ` is present and is not a non-empty string, or `acceptToken` is present and is not a function
 * @throws {TypeError} When `jwks` is not an object, names an option other than `cooldownDuration`, `cacheMaxAge` or `timeoutDuration`, holds a non-number, or is set without `jwksUri`
 * @throws {RangeError} When `jwks.cooldownDuration` is not a finite number of 0 or more, `jwks.cacheMaxAge` is negative, or `jwks.timeoutDuration` is not a whole number from 1 to 2147483647
 *
 * @example JWKS-based JWT auth (Auth0, Keycloak, etc.)
 * ```typescript
 * import { createJwtAuthInterceptor } from '@connectum/auth';
 *
 * const jwtAuth = createJwtAuthInterceptor({
 *   jwksUri: 'https://auth.example.com/.well-known/jwks.json',
 *   issuer: 'https://auth.example.com/',
 *   audience: 'my-api',
 *   requireIssuerAndAudience: true,
 *   algorithms: ['RS256'],
 *   claimsMapping: {
 *     roles: 'realm_access.roles',
 *     scopes: 'scope',
 *   },
 * });
 * ```
 *
 * @example HMAC secret (testing / simple setups)
 * ```typescript
 * const jwtAuth = createJwtAuthInterceptor({
 *   secret: process.env.JWT_SECRET,
 *   issuer: 'my-service',
 * });
 * ```
 */
export function createJwtAuthInterceptor(options: JwtAuthInterceptorOptions): Interceptor {
    const { claimsMapping = {}, skipMethods, propagateHeaders, propagatedClaims, acceptToken } = options;

    assertPropagatedClaims("createJwtAuthInterceptor", propagatedClaims);
    assertJwksOptions("createJwtAuthInterceptor", options.jwks, options.jwksUri);

    // An expected issuer, audience or age that is present must be usable: an empty string or 0
    // used to be skipped as falsy, which switched the check off without saying so.
    const { requireIssuerAndAudience = false } = options;
    if (typeof requireIssuerAndAudience !== "boolean") {
        throw new TypeError("@connectum/auth: createJwtAuthInterceptor requireIssuerAndAudience must be a boolean");
    }
    const verifyOptions: JWTVerifyOptions = {};
    for (const name of ["issuer", "audience"] as const) {
        const configured = options[name];
        // A spread also materializes holes so the entry validator sees them.
        const value = requireIssuerAndAudience && Array.isArray(configured) ? [...configured] : configured;
        assertExpectedClaim("createJwtAuthInterceptor", name, value);
        if (requireIssuerAndAudience && (value === undefined || value.length === 0)) {
            throw new TypeError(`@connectum/auth: createJwtAuthInterceptor ${name} must be provided and non-empty when requireIssuerAndAudience is true`);
        }
        if (value !== undefined) verifyOptions[name] = value;
    }
    assertMaxTokenAge("createJwtAuthInterceptor", options.maxTokenAge);
    assertTokenAcceptance("createJwtAuthInterceptor", options.typ, acceptToken);
    // A mapping that can never work fails here, naming the field, not on the first request.
    assertClaimsMapping("createJwtAuthInterceptor", "claimsMapping", claimsMapping);

    if (options.algorithms) {
        verifyOptions.algorithms = options.algorithms;
    }
    if (options.maxTokenAge !== undefined) {
        verifyOptions.maxTokenAge = options.maxTokenAge;
    }
    if (options.typ !== undefined) {
        verifyOptions.typ = options.typ;
    }
    if (options.requireExpiration !== false) {
        verifyOptions.requiredClaims = ["exp"];
    }

    const verify = buildVerifier(options, verifyOptions);

    return createAuthInterceptor({
        skipMethods,
        propagateHeaders,
        propagatedClaims,
        verifyCredentials: async (token: string): Promise<AuthContext> => {
            const { payload, protectedHeader } = await verify(token);
            const claims = payload as Record<string, unknown>;

            // Signature, issuer, audience and expiry say the token is genuine, not that it is the
            // kind the service wants (an ID token shares key, issuer and audience with an access
            // token). Only the literal `true` accepts: a truthy value, a promise or a throw refuses,
            // and what a throwing check said stays out of the response.
            if (acceptToken) {
                let accepted: unknown = false;
                try {
                    accepted = acceptToken(claims, protectedHeader as Record<string, unknown>);
                } catch {
                    // Left as refused.
                }
                // A promise is not `true`, so it is refused below. It has no reader, though, and a
                // rejected one would surface as an unhandled rejection; handle it before that.
                discardThenableRejection(accepted);
                if (accepted !== true) {
                    throw new ConnectError("Authentication failed", Code.Unauthenticated);
                }
            }

            let mapped: ReturnType<typeof mapIdentityClaims>;
            let standardScopes: string[] = [];
            try {
                mapped = mapIdentityClaims(claims, claimsMapping);
                if (mapped.scopes === undefined) {
                    standardScopes = readStandardScopes(claims);
                }
            } catch (error) {
                if (error instanceof IdentityMappingError) {
                    throw refuseUnreadableIdentity(error);
                }
                throw error;
            }

            // The identity needs a subject that is usable: a string with a character left after the
            // control characters are removed. A mapped subject is the only source: falling back to
            // `sub` would authenticate as someone the operator did not name. Unmapped, `sub` is
            // whatever the token carries (an empty string, control characters only, a number, an
            // object), and AuthContext.subject is a string.
            const subject = hasMappedSubject(claimsMapping) ? mapped.subject : payload.sub;
            if (typeof subject !== "string" || !isUsableSubject(subject)) {
                throwMissingSubject();
            }

            return {
                subject,
                name: hasMappedName(claimsMapping) ? mapped.name : typeof claims.name === "string" ? claims.name : undefined,
                roles: mapped.roles ?? [],
                scopes: mapped.scopes ?? standardScopes,
                claims,
                type: "jwt",
                expiresAt: payload.exp ? new Date(payload.exp * 1000) : undefined,
            };
        },
    });
}
