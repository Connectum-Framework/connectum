/**
 * Internal (service-to-service) authentication interceptor (ADR-029).
 *
 * For `internal` methods, authorizes the call from a configurable per-service
 * trust source rather than an end-user token, and rejects a missing/invalid
 * marker as `Code.Unauthenticated`. Non-internal methods skip trust verification.
 * Declared trust headers are removed on every route.
 *
 * Ships three trust-source factories:
 * - {@link meshIdentityTrust} — production default, per-service via the mesh.
 * - {@link signedTokenTrust} — non-mesh, per-service JWT/JWKS with mandatory
 *   issuer-bound key selection.
 * - {@link sharedSecretTrust} — dev-only fallback (single shared secret).
 *
 * Chain ordering is load-bearing: this interceptor runs BEFORE
 * `createProtoAuthzInterceptor` — it populates the `AuthContext` proto-authz
 * consumes (`errorHandler -> (jwtAuth | internalAuth) -> protoAuthz`).
 *
 * @module internal-auth-interceptor
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { Interceptor, StreamRequest, UnaryRequest } from "@connectrpc/connect";
import { Code, ConnectError } from "@connectrpc/connect";
import { createRemoteJWKSet, decodeJwt, type JWTPayload, type JWTVerifyOptions, jwtVerify } from "jose";
import { isAuthContext } from "./auth-context-check.ts";
import { isUsableSubject } from "./headers.ts";
import { assertClaimsMapping, hasMappedSubject, IdentityMappingError, mapIdentityClaims } from "./identity-mapping.ts";
import { markInternalContext } from "./internal-context.ts";
import { matchesMethodPattern } from "./method-match.ts";
import { assertHeaderName, assertUsableIdentityText } from "./option-checks.ts";
import { assertExpectedClaim, assertMaxTokenAge, assertMethodPatterns } from "./option-validation.ts";
import { runWithAuthContext } from "./run-with-auth-context.ts";
import type { AuthContext, InternalAuthInterceptorOptions, InternalTrustSource, MeshIdentityTrustOptions, SharedSecretTrustOptions, SignedTokenTrustOptions } from "./types.ts";

/**
 * Create an internal (service-to-service) authentication interceptor.
 *
 * For methods matched by `internalMethods`, the configured `trustSource`
 * authorizes the call and sets an `AuthContext`. A trust source returning
 * `null` (or throwing) is rejected as `Code.Unauthenticated`. Non-internal
 * methods skip trust verification and continue with declared headers removed.
 *
 * MUST run BEFORE `createProtoAuthzInterceptor`: the internal interceptor
 * populates the `AuthContext` that proto-authz's `internal` rule consumes.
 * An `internal` method without `requires` is open only to an identity established
 * here: with this interceptor missing from the chain, or not covering the method in
 * `internalMethods`, an identity from any other interceptor (an end-user JWT) is
 * rejected as `Unauthenticated`.
 *
 * The interceptor removes declared trust headers on every route. Built-in sources
 * declare their configured names. For wrappers and custom sources, set `trustHeaders`.
 * Use dedicated names distinct from user credentials. Run JWT authentication first,
 * then this interceptor and proto authorization. Include both `getPublicMethods(services)`
 * and `getInternalMethods(services)` in JWT `skipMethods`. Pass the internal methods
 * as `internalMethods` here so calls with only internal credentials reach their verifier.
 * Ingress must still strip untrusted markers before injecting a verified identity.
 *
 * @param options - Internal auth configuration.
 * @returns ConnectRPC interceptor.
 * @throws {Error} When `trustSource` is not a function
 * @throws {TypeError} When `internalMethods` is not an array, or holds a pattern other than `"*"`, `"Service/*"` or `"Service/Method"`
 *
 * @example Mesh deployment (production default)
 * ```typescript
 * import { createInternalAuthInterceptor, meshIdentityTrust, getInternalMethods } from '@connectum/auth';
 *
 * const internalAuth = createInternalAuthInterceptor({
 *   internalMethods: getInternalMethods(services),
 *   trustSource: meshIdentityTrust({
 *     allowlist: [
 *       { principal: 'cluster.local/ns/default/sa/trips', roles: ['worker'] },
 *     ],
 *   }),
 * });
 * ```
 *
 * @example Non-mesh, per-service signed tokens
 * ```typescript
 * import { createInternalAuthInterceptor, signedTokenTrust, getInternalMethods } from '@connectum/auth';
 *
 * const internalAuth = createInternalAuthInterceptor({
 *   internalMethods: getInternalMethods(services),
 *   trustSource: signedTokenTrust({
 *     issuers: {
 *       'trips-service': { jwksUri: 'https://trips/.well-known/jwks.json', claimsMapping: { roles: 'roles' } },
 *       'billing-service': { jwksUri: 'https://billing/.well-known/jwks.json' },
 *     },
 *   }),
 * });
 * ```
 */
export function createInternalAuthInterceptor(options: InternalAuthInterceptorOptions): Interceptor {
    const { trustSource, internalMethods } = options;

    if (typeof trustSource !== "function") {
        throw new Error("@connectum/auth: createInternalAuthInterceptor requires a trustSource function");
    }
    assertMethodPatterns("createInternalAuthInterceptor internalMethods", internalMethods);
    const names = new Set<string>();
    for (const list of [trustSource.trustHeaders, options.trustHeaders]) {
        if (list === undefined) continue;
        if (!Array.isArray(list)) throw new TypeError("@connectum/auth: createInternalAuthInterceptor trustHeaders must be an array");
        for (const name of list) {
            assertHeaderName("createInternalAuthInterceptor trustHeaders", name);
            names.add(name.toLowerCase());
        }
    }
    const strip = (headers: Headers): void => {
        for (const name of names) headers.delete(name);
    };

    return (next) => async (req: UnaryRequest | StreamRequest) => {
        const serviceName: string = req.service.typeName;
        const methodName: string = req.method.name;

        if (!matchesMethodPattern(serviceName, methodName, internalMethods)) {
            strip(req.header);
            return await next(req);
        }

        // Internal method: require a valid trust marker.
        // A null result OR any thrown error from the trust source maps to
        // Unauthenticated (never leak as Internal/Unknown).
        let authContext: AuthContext | null;
        try {
            authContext = await trustSource(req);
        } catch {
            authContext = null;
        } finally {
            strip(req.header);
        }

        // A custom trust source may return any truthy value; only an AuthContext with a usable
        // subject is an identity. A subject that is empty after the control characters are removed
        // is no subject, whichever trust source produced it.
        if (!authContext || !isAuthContext(authContext) || !isUsableSubject(authContext.subject)) {
            throw new ConnectError("Untrusted internal request", Code.Unauthenticated);
        }

        // Proto authorization admits an `internal` method only for an identity recorded here.
        markInternalContext(authContext);
        return await runWithAuthContext(authContext, () => next(req));
    };
}

function withTrustHeader(header: string, source: InternalTrustSource): InternalTrustSource {
    return Object.defineProperty(source, "trustHeaders", { value: Object.freeze([header]) });
}

// ---------------------------------------------------------------------------
// Trust source (a): mesh identity allow-list
// ---------------------------------------------------------------------------

/**
 * Trust source that verifies a mesh-forwarded peer identity against an
 * allow-list (ADR-029 option (a) — production default, inherently per-service).
 *
 * In a service mesh the sidecar terminates mTLS and forwards the verified peer
 * identity as a header (e.g. an Istio short-form ServiceAccount principal
 * `cluster.local/ns/<ns>/sa/<name>`, or a SPIFFE id). The mesh issues each
 * workload its OWN mTLS identity, so matching that forwarded principal against
 * an allow-list is per-service by construction — compromising one workload
 * cannot forge another's identity.
 *
 * The identity header is stripped after extraction to prevent downstream
 * spoofing.
 *
 * @param options - Allow-list and the identity header name.
 * @returns An {@link InternalTrustSource}.
 */
export function meshIdentityTrust(options: MeshIdentityTrustOptions): InternalTrustSource {
    const { allowlist, header = "x-forwarded-client-principal", type = "mesh" } = options;
    assertHeaderName("meshIdentityTrust header", header);

    if (allowlist.length === 0) {
        throw new Error("@connectum/auth: meshIdentityTrust requires a non-empty allowlist");
    }
    // Every allowlisted principal becomes the subject of the identities admitted with it, and the
    // type is fixed the same way: a value that cannot be an identity's is refused here, not on
    // every call it would admit.
    assertUsableIdentityText("meshIdentityTrust type", type, "type");
    for (let index = 0; index < allowlist.length; index++) {
        assertUsableIdentityText(`meshIdentityTrust allowlist[${index}].principal`, allowlist[index]?.principal, "subject");
    }

    // Index by principal for O(1) lookup.
    const byPrincipal = new Map(allowlist.map((entry) => [entry.principal, entry]));

    return withTrustHeader(header, (req) => {
        const principal = req.header.get(header);
        // Strip the identity header regardless of outcome (anti-spoofing).
        req.header.delete(header);

        if (!principal) {
            return null;
        }
        const entry = byPrincipal.get(principal);
        if (!entry) {
            return null;
        }

        const context: AuthContext = {
            subject: entry.principal,
            name: entry.name,
            roles: entry.roles ? [...entry.roles] : [],
            scopes: entry.scopes ? [...entry.scopes] : [],
            claims: { principal: entry.principal },
            type,
        };
        return context;
    });
}

// ---------------------------------------------------------------------------
// Trust source (b): per-service signed token (issuer-bound JWKS)
// ---------------------------------------------------------------------------

/** Strip an optional `Bearer ` prefix from a header value. */
function stripBearer(value: string): string {
    const trimmed = value.trim();
    if (trimmed.toLowerCase().startsWith("bearer ")) {
        return trimmed.slice(7).trim();
    }
    return trimmed;
}

/**
 * Trust source that verifies a per-service signed JWT via issuer-bound JWKS
 * (ADR-029 option (b) — non-mesh per-service containment, NOT a shared secret).
 *
 * Each caller signs a short-lived JWT with its OWN private key; this trust
 * source verifies it against that service's published public key (JWKS).
 * Compromising service A's key forges only A.
 *
 * **Hard security requirement — issuer-bound key selection (verified
 * empirically with `jose`).** The keyset is selected by the token's claimed
 * `iss` (`issuers[iss].jwksUri`), and `jwtVerify` is pinned to that same
 * `issuer`. Each issuer gets its OWN `createRemoteJWKSet` — no `jwtVerify` call
 * ever receives a keyset containing more than one issuer's keys. A single shared
 * JWKS holding multiple services' keys does NOT contain compromise: `jose`
 * resolves the signing key by `kid` independently of the `iss` claim, so a token
 * claiming `iss: "B"` signed with A's key (header `kid: kid_A`) would be accepted
 * against a shared keyset. This per-issuer binding prevents that forge.
 *
 * **Identity.** The resulting `subject` is the verified `iss`. `sub` and `scope` are read
 * only through an explicit `claimsMapping` (`subject`, `scopes`); a mapped subject that is
 * absent or not a string rejects the call. Roles come from `claimsMapping.roles` only. A mapped
 * roles or scopes claim that is present in a shape the mapping cannot read (an object, a number, an
 * array holding a non-string) also rejects the call; an absent one gives an empty list.
 *
 * The framework ships only the verification primitive; key issuance/rotation/
 * JWKS publication belong to the deployment (SPIRE / the IdP / the mesh).
 *
 * @param options - Per-issuer JWKS configuration and the token header name.
 * @returns An {@link InternalTrustSource}.
 */
export function signedTokenTrust(options: SignedTokenTrustOptions): InternalTrustSource {
    const { issuers, header = "x-internal-token", type = "service" } = options;
    assertHeaderName("signedTokenTrust header", header);

    const issuerKeys = Object.keys(issuers);
    if (issuerKeys.length === 0) {
        throw new Error("@connectum/auth: signedTokenTrust requires at least one issuer");
    }
    assertUsableIdentityText("signedTokenTrust type", type, "type");

    // One JWKSet per issuer (issuer-bound). NEVER a shared keyset across issuers.
    const keysets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
    for (const iss of issuerKeys) {
        const cfg = issuers[iss];
        if (!cfg) continue;
        // The same rules as the JWT interceptor: an expectation that is present must be usable.
        assertExpectedClaim(`signedTokenTrust issuers[${JSON.stringify(iss)}]`, "audience", cfg.audience);
        assertMaxTokenAge(`signedTokenTrust issuers[${JSON.stringify(iss)}]`, cfg.maxTokenAge);
        assertClaimsMapping(`signedTokenTrust issuers[${JSON.stringify(iss)}]`, "claimsMapping", cfg.claimsMapping);
        // Without a subject mapping the verified issuer is the subject of every identity this
        // entry produces, so the key itself must be usable. A mapping takes the subject from the
        // token instead, where the interceptor holds it to the rule at request time.
        if (!cfg.claimsMapping?.subject) {
            assertUsableIdentityText(`signedTokenTrust issuers[${JSON.stringify(iss)}]`, iss, "subject");
        }
        keysets.set(iss, createRemoteJWKSet(new URL(cfg.jwksUri)));
    }

    return withTrustHeader(header, async (req) => {
        const raw = req.header.get(header);
        // Strip the token header regardless of outcome (anti-spoofing).
        req.header.delete(header);

        if (!raw) {
            return null;
        }
        const token = stripBearer(raw);
        if (!token) {
            return null;
        }

        // Selection only: read the claimed issuer WITHOUT trusting it.
        let claimedIssuer: string | undefined;
        try {
            claimedIssuer = decodeJwt(token).iss;
        } catch {
            return null;
        }
        if (typeof claimedIssuer !== "string") {
            return null;
        }

        const cfg = issuers[claimedIssuer];
        const keyset = keysets.get(claimedIssuer);
        if (!cfg || !keyset) {
            // Unknown / unconfigured issuer.
            return null;
        }

        // Verify against ONLY this issuer's keyset, pinned to this same issuer.
        // The `issuer` pin makes the iss claim load-bearing; the per-issuer
        // keyset makes the kid load-bearing within that one issuer only.
        const verifyOptions: JWTVerifyOptions = {
            issuer: claimedIssuer,
            algorithms: cfg.algorithms ?? ["RS256"],
        };
        if (cfg.audience !== undefined) verifyOptions.audience = cfg.audience;
        if (cfg.maxTokenAge !== undefined) verifyOptions.maxTokenAge = cfg.maxTokenAge;
        if (cfg.requireExpiration !== false) verifyOptions.requiredClaims = ["exp"];

        let payload: JWTPayload;
        try {
            ({ payload } = await jwtVerify(token, keyset, verifyOptions));
        } catch {
            // Bad signature, no matching key, expired, wrong issuer, etc.
            return null;
        }

        // Nothing is read from a claim the issuer entry does not name: without a mapping the token
        // contributes no roles, no scopes and no name (the standard `scope` claim included), so a
        // service cannot widen its own grants by adding claims to a token it signs. A claim that is
        // named but unreadable is no identity: the call is untrusted, the same answer as any other
        // failure of this trust source.
        let mapped: ReturnType<typeof mapIdentityClaims>;
        try {
            mapped = mapIdentityClaims(payload as Record<string, unknown>, cfg.claimsMapping);
        } catch (error) {
            if (error instanceof IdentityMappingError) {
                return null;
            }
            throw error;
        }
        // The caller is identified by the issuer whose own key signed the token: `iss` was
        // pinned in jwtVerify above, so it is proof of WHO signed. `sub` is a free-form claim
        // that the issuer chooses, so it never becomes the subject unless the issuer entry
        // maps a claim to the subject explicitly — and then a missing or non-string value
        // rejects the call instead of falling back to a different identity.
        let subject = claimedIssuer;
        if (hasMappedSubject(cfg.claimsMapping)) {
            if (!mapped.subject) {
                return null;
            }
            subject = mapped.subject;
        }

        const context: AuthContext = {
            subject,
            name: mapped.name,
            roles: mapped.roles ?? [],
            scopes: mapped.scopes ?? [],
            claims: payload as Record<string, unknown>,
            type,
            expiresAt: payload.exp ? new Date(payload.exp * 1000) : undefined,
        };
        return context;
    });
}

// ---------------------------------------------------------------------------
// Trust source (c): shared secret (DEV ONLY)
// ---------------------------------------------------------------------------

/**
 * Constant-time string comparison.
 *
 * `crypto.timingSafeEqual` throws on unequal-length buffers, which is itself a
 * length oracle. Comparing SHA-256 digests (always 32 bytes) removes that:
 * the digests are fixed-length and a mismatch is indistinguishable in time.
 */
function constantTimeEqual(a: string, b: string): boolean {
    const enc = new TextEncoder();
    // Hash to fixed length (32 bytes) so timingSafeEqual never sees unequal-length
    // inputs — comparing the raw strings would throw on a length mismatch, which
    // is itself a length oracle. SHA-256 digests are always equal length, so a
    // mismatch is indistinguishable in time.
    const da = createHash("sha256").update(enc.encode(a)).digest();
    const db = createHash("sha256").update(enc.encode(b)).digest();
    return timingSafeEqual(da, db);
}

/**
 * Trust source that constant-time compares a single shared secret (ADR-029
 * option (c)).
 *
 * **DEV-ONLY.** A single shared secret is NOT per-service: every legitimate
 * caller holds the same secret, so one compromise forges ALL internal
 * identities. Use {@link meshIdentityTrust} (mesh) or {@link signedTokenTrust}
 * (non-mesh per-service JWT) in production. This factory exists only for local
 * development and single-tenant low-trust-boundary setups, and is labeled as
 * such so it is never mistaken for a containment-providing mode.
 *
 * @param options - The shared secret, header name, and the granted identity.
 * @returns An {@link InternalTrustSource}.
 */
export function sharedSecretTrust(options: SharedSecretTrustOptions): InternalTrustSource {
    const { secret, header = "x-internal-secret", subject = "internal", roles, scopes, type = "internal" } = options;
    assertHeaderName("sharedSecretTrust header", header);

    if (!secret) {
        throw new Error("@connectum/auth: sharedSecretTrust requires a non-empty secret");
    }
    // The subject and type are fixed for every identity this trust source admits: refuse a value
    // that is no subject (or no type) when the trust source is created, naming the option.
    assertUsableIdentityText("sharedSecretTrust subject", subject, "subject");
    assertUsableIdentityText("sharedSecretTrust type", type, "type");

    return withTrustHeader(header, (req) => {
        const value = req.header.get(header);
        // Strip the secret header regardless of outcome (anti-spoofing).
        req.header.delete(header);

        if (!value || !constantTimeEqual(value, secret)) {
            return null;
        }

        const context: AuthContext = {
            subject,
            roles: roles ? [...roles] : [],
            scopes: scopes ? [...scopes] : [],
            claims: {},
            type,
        };
        return context;
    });
}
