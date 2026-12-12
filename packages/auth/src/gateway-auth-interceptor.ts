/**
 * Gateway authentication interceptor
 *
 * For services behind an API gateway that has already performed authentication.
 * Extracts auth context from gateway-injected headers after verifying trust.
 *
 * Trust is established via a header (e.g., x-gateway-secret) rather than
 * peerAddress, since ConnectRPC interceptors don't have access to peer info.
 *
 * @module gateway-auth-interceptor
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { Interceptor, StreamRequest, UnaryRequest } from "@connectrpc/connect";
import { Code, ConnectError } from "@connectrpc/connect";
import { assertListHeader, listHeaderFormat, listHeaderName, readHeaderList } from "./header-list-format.ts";
import {
    declaresTextEncoding,
    HEADER_BREAKING_CHARS,
    isUsableSubject,
    MAX_HEADER_BYTES,
    MAX_NAME_LENGTH,
    MAX_SUBJECT_LENGTH,
    MAX_TYPE_LENGTH,
    propagateAuthHeaders,
    readHeaderText,
    readSubjectText,
} from "./headers.ts";
import { assertNoCatchAllSkip, matchesMethodPattern } from "./method-match.ts";
import { assertHeaderName, assertWritable } from "./option-checks.ts";
import { assertGatewayOptions } from "./option-validation.ts";
import { runWithAuthContext } from "./run-with-auth-context.ts";
import type { AuthContext, GatewayAuthInterceptorOptions } from "./types.ts";
import { AUTH_HEADERS } from "./types.ts";

/** One decimal octet: `0` or 1-3 digits without a leading zero, so `010` and `1e1` are not octets. */
const OCTET = /^(?:0|[1-9]\d{0,2})$/;
/** A CIDR prefix length: one or two plain digits (the range is checked separately). */
const PREFIX = /^\d{1,2}$/;

/**
 * Parse a dotted-quad IPv4 address into an unsigned 32-bit integer, or `null`
 * when the text is anything else. Parsing is strict on purpose: `Number()` and
 * `parseInt()` accept empty parts, hex, exponents, signs and trailing junk, and
 * such a value must never be read as an address inside a trusted range.
 */
function parseIPv4(text: string): number | null {
    const parts = text.split(".");
    if (parts.length !== 4) return null;
    let value = 0;
    for (const part of parts) {
        if (!OCTET.test(part)) return null;
        const octet = Number(part);
        if (octet > 255) return null;
        // Plain arithmetic (a double holds 32 bits exactly), so no signed
        // bit-shift can flip the high bit.
        value = value * 256 + octet;
    }
    return value;
}

/** The network and prefix length of a well-formed `a.b.c.d/prefix` block, or `null` for any other text. */
function parseCidrBlock(pattern: string): { network: number; prefix: number } | null {
    const slash = pattern.indexOf("/");
    if (slash === -1) return null;
    const prefixText = pattern.slice(slash + 1);
    if (!PREFIX.test(prefixText)) return null;
    const prefix = Number(prefixText);
    if (prefix > 32) return null;
    const network = parseIPv4(pattern.slice(0, slash));
    return network === null ? null : { network, prefix };
}

/**
 * Match an IPv4 address against a `a.b.c.d/prefix` block.
 *
 * A pattern that is not a well-formed CIDR block (for example `10.0.0.0/33`,
 * `10.0.0.0/abc`) matches nothing here and is left to the exact comparison in
 * {@link isTrusted}: `expectedValues` also carries shared secrets, which may
 * legitimately contain `/`, so a malformed block cannot be told apart from a
 * secret and must not widen trust.
 */
function matchesIp(address: string, pattern: string): boolean {
    const block = parseCidrBlock(pattern);
    const peer = parseIPv4(address);
    if (block === null || peer === null) return false;
    const { network, prefix } = block;
    // Two addresses share the first `prefix` bits exactly when they fall into
    // the same aligned block of 2^(32 - prefix) addresses.
    const blockSize = 2 ** (32 - prefix);
    return Math.floor(peer / blockSize) === Math.floor(network / blockSize);
}

/** Lower-case names of the standard `x-auth-*` headers, the only ones whose texts a reader decodes. */
const STANDARD_AUTH_HEADERS: ReadonlySet<string> = new Set(Object.values(AUTH_HEADERS));

/**
 * Refuse a roles or scopes header that is longer than the Connectum header format allows, when the
 * mapping names a standard `x-auth-*` header. A custom header is taken as sent.
 */
function assertStandardHeaderFits(headerName: string, raw: string): void {
    if (STANDARD_AUTH_HEADERS.has(headerName.toLowerCase()) && raw.length > MAX_HEADER_BYTES) {
        throw new ConnectError("Authentication failed", Code.Unauthenticated);
    }
}

/**
 * Read a text value of the identity from the header the mapping names. The standard `x-auth-*`
 * names carry text written by another Connectum service, which writes characters above U+00FF as
 * `utf-8''` plus percent-encoded UTF-8 and declares it in `x-auth-encoding`, so those values are decoded
 * when it is present. A text read from a standard name is held to the rules of the writer: NUL, CR and
 * LF are refused, `strip` removes the other C0 controls and DEL (subject, type, name; a scope is read
 * as granted), and a text longer than `limit` is refused instead of reaching the handler. A custom header
 * comes from the gateway and is taken as it is.
 */
function readIdentityText(headerName: string, raw: string, decode: boolean, strip: boolean, limit: number): string {
    return STANDARD_AUTH_HEADERS.has(headerName.toLowerCase()) ? readHeaderText(raw, limit, decode, strip) : raw;
}

/**
 * Read the subject the gateway sent. A standard `x-auth-*` name is read exactly as
 * {@link parseAuthHeaders} reads it (see {@link readSubjectText}): a value that is empty after the
 * control characters are removed is no subject, never an identity without one. A custom header
 * comes from the gateway and its text is taken as sent; the caller decides with
 * {@link isUsableSubject} whether it holds a subject, without rewriting it.
 */
function readGatewaySubject(headerName: string, raw: string, decode: boolean): string | undefined {
    return STANDARD_AUTH_HEADERS.has(headerName.toLowerCase()) ? readSubjectText(raw, MAX_SUBJECT_LENGTH, decode) : raw;
}

/** SHA-256 of `text`; both sides of a secret comparison become 32 bytes whatever their length. */
function digest(text: string): Buffer {
    // utf16le keeps every code unit distinct; utf8 would map any lone surrogate to U+FFFD and make unequal texts equal.
    return createHash("sha256").update(text, "utf16le").digest();
}

/**
 * Check if a trust header value matches any of the expected values.
 *
 * For each expected value, tries exact match first, then CIDR match.
 *
 * The exact match is constant time: a shared secret is compared through fixed-size digests with
 * `timingSafeEqual`, so neither the position of the first differing byte nor the length of the
 * guess shows in the response time.
 */
function isTrusted(headerValue: string, expectedValues: readonly string[], allowCidr: boolean): boolean {
    const headerDigest = digest(headerValue);
    for (const expected of expectedValues) {
        if (timingSafeEqual(headerDigest, digest(expected))) return true;
        if (allowCidr && expected.includes("/") && matchesIp(headerValue, expected)) return true;
    }
    return false;
}

/**
 * Create a gateway authentication interceptor.
 *
 * Reads pre-authenticated identity from gateway-injected headers.
 * Trust is established by checking a designated header value against
 * a list of expected values: shared secrets, compared exactly, and, only with
 * `trustSource.allowCallerControlledCidr`, IPv4 CIDR blocks applied to the header value.
 * A trusted gateway must overwrite this header; it is not the connection's peer address.
 *
 * Once the identity is read, the interceptor deletes every standard `x-auth-*` identity header
 * together with the mapped headers, the trust header and `stripHeaders` (also on `skipMethods`).
 * With `propagateHeaders` the verified identity is then written back, so an `x-auth-*` header seen
 * downstream comes from the verified identity, not from the client.
 *
 * A subject is read exactly as {@link parseAuthHeaders} reads it when it comes from a standard
 * `x-auth-*` name: a subject that is empty after removing control characters is treated as
 * missing, and the call ends with `Unauthenticated`. A custom subject name is taken as sent, but
 * the same rule decides whether it holds a subject. A type header that is empty, or empty after
 * the control characters are removed, is treated as absent, so `defaultType` applies; standard
 * and custom type names alike.
 *
 * The roles and scopes headers are read in the format `headerMapping` declares for them
 * (`auto` by default; `list`, `json` or `base64-json` for a gateway that always sends one shape).
 * A value that does not fit its format, including a JSON object under `auto`, ends the call with
 * `Unauthenticated: Invalid identity header: <header>: ...`; the value is never in the message.
 *
 * @param options - Gateway auth configuration
 * @returns ConnectRPC interceptor
 * @throws {TypeError} When `headerMapping` or `trustSource` is not an object, or `trustSource.expectedValues`
 *   is not an array of non-empty strings (`[undefined]` from an unset environment variable included)
 * @throws {Error} When `headerMapping.subject` or `trustSource.expectedValues` is missing, `skipMethods`
 *   contains `"*"`, `defaultType` contains NUL, CR or LF (with `propagateHeaders`: or is empty, longer than 128
 *   characters or holds a lone surrogate), or `trustSource.expectedValues` contains a CIDR block
 *   while `trustSource.allowCallerControlledCidr` is not `true`
 * @throws {TypeError} When a header name in `headerMapping`, `trustSource.header` or `stripHeaders` is not a valid HTTP header name
 * @throws {TypeError} When `headerMapping.roles` or `headerMapping.scopes` is a function, an object with an unknown key or format, or has no valid `header`
 *
 * @example Kong/Envoy gateway with shared secret
 * ```typescript
 * const gatewayAuth = createGatewayAuthInterceptor({
 *   headerMapping: {
 *     subject: 'x-user-id',
 *     name: 'x-user-name',
 *     roles: 'x-user-roles',
 *   },
 *   trustSource: {
 *     header: 'x-gateway-secret',
 *     expectedValues: [process.env.GATEWAY_SECRET],
 *   },
 * });
 * ```
 */
export function createGatewayAuthInterceptor(options: GatewayAuthInterceptorOptions): Interceptor {
    assertGatewayOptions(options);
    const { headerMapping, trustSource, stripHeaders = [], skipMethods = [], propagateHeaders = false, defaultType = "gateway" } = options;

    // Fail-closed: require subject mapping and non-empty expectedValues
    if (!headerMapping.subject) {
        throw new Error("@connectum/auth: Gateway auth requires headerMapping.subject");
    }
    if (trustSource.expectedValues.length === 0) {
        throw new Error("@connectum/auth: Gateway auth requires non-empty trustSource.expectedValues");
    }
    assertNoCatchAllSkip(skipMethods);
    // A CIDR block is matched against a header the caller itself chooses, so it proves nothing
    // about who the caller is. Refuse it unless the deployment asked for it by name.
    const allowCidr = trustSource.allowCallerControlledCidr === true;
    if (!allowCidr) {
        const block = trustSource.expectedValues.find((value) => parseCidrBlock(value) !== null);
        if (block !== undefined) {
            throw new Error(
                `@connectum/auth: Gateway auth trustSource.expectedValues contains the CIDR block "${block}". A block is matched against the value of the "${trustSource.header}" header, which a caller that reaches the service directly chooses itself, so it does not prove the request came through the gateway. Use a shared secret, or set trustSource.allowCallerControlledCidr: true only when a trusted upstream overwrites that header on every request and no client can reach the service without passing through it.`,
            );
        }
    }
    // defaultType becomes AuthContext.type of every request that sends no type header, and
    // is propagated as a header; a value that cannot be a header would fail every such request.
    if (HEADER_BREAKING_CHARS.test(defaultType)) {
        throw new Error("@connectum/auth: Gateway auth defaultType must not contain NUL, CR or LF characters");
    }
    // With propagation the type is written into x-auth-type for every request that falls back to
    // it, so a value the writer would refuse (empty, over the header limit, a lone surrogate) is
    // refused here instead of failing each request. Without propagation it is only the context's
    // type and any text is kept as before.
    if (propagateHeaders) {
        assertWritable("Gateway auth defaultType", { type: defaultType });
    }
    // Header names are used on every request: an invalid one fails inside Headers as an internal error.
    assertHeaderName("Gateway auth headerMapping.subject", headerMapping.subject);
    for (const field of ["name", "type", "claims"] as const) {
        const mapped = headerMapping[field];
        if (mapped) assertHeaderName(`Gateway auth headerMapping.${field}`, mapped);
    }
    // The roles and scopes headers may declare a format; their names are checked as the others are.
    assertListHeader("headerMapping.roles", headerMapping.roles);
    assertListHeader("headerMapping.scopes", headerMapping.scopes);
    const rolesHeader = listHeaderName(headerMapping.roles);
    const scopesHeader = listHeaderName(headerMapping.scopes);
    const rolesFormat = listHeaderFormat(headerMapping.roles);
    const scopesFormat = listHeaderFormat(headerMapping.scopes);
    assertHeaderName("Gateway auth trustSource.header", trustSource.header);
    for (const header of stripHeaders) assertHeaderName("Gateway auth stripHeaders entry", header);

    // Pre-compute headers to strip (prevents downstream spoofing on all routes).
    // The standard identity headers are always included, whatever the mapping says: with
    // propagateHeaders only the fields the verified identity has are written back, so a
    // client-supplied value for an absent field (roles, scopes, name, claims) would
    // otherwise reach the next hop as if it were verified. Stripping happens after the
    // mapped input is read, because a gateway behind another gateway maps these very names.
    const headersToStrip = [
        ...Object.values(AUTH_HEADERS),
        headerMapping.subject,
        headerMapping.name,
        rolesHeader,
        scopesHeader,
        headerMapping.type,
        headerMapping.claims,
        trustSource.header,
        ...stripHeaders,
    ];

    /** Delete the headers the gateway contributes, so none of them can be forwarded or forged downstream. */
    function stripGatewayHeaders(headers: Headers): void {
        for (const header of headersToStrip) {
            if (header) headers.delete(header);
        }
    }

    return (next) => async (req: UnaryRequest | StreamRequest) => {
        const serviceName: string = req.service.typeName;
        const methodName: string = req.method.name;

        if (matchesMethodPattern(serviceName, methodName, skipMethods)) {
            // Strip gateway headers even for skipped methods to prevent spoofing
            stripGatewayHeaders(req.header);
            return await next(req);
        }

        // Verify trust
        const trustHeaderValue = req.header.get(trustSource.header);
        if (!trustHeaderValue || !isTrusted(trustHeaderValue, trustSource.expectedValues, allowCidr)) {
            throw new ConnectError("Untrusted request source", Code.Unauthenticated);
        }

        // The standard x-auth-* texts are decoded only when the sender declared the encoding;
        // otherwise a literal `utf-8''admin` subject from an older service stays that literal text.
        const decode = declaresTextEncoding(req.header);

        // Extract subject (required). A standard `x-auth-*` name is read as the reader reads it, so a
        // value that is empty after removing control characters is no subject here either; a header
        // under a custom name is taken as sent, and the same rule decides whether it holds a subject.
        const subjectRaw = req.header.get(headerMapping.subject);
        const subject = subjectRaw ? readGatewaySubject(headerMapping.subject, subjectRaw, decode) : subjectRaw;
        if (!subject || !isUsableSubject(subject)) {
            throw new ConnectError("Missing subject header from gateway", Code.Unauthenticated);
        }

        // Extract optional fields
        const nameRaw = headerMapping.name ? req.header.get(headerMapping.name) : null;
        const name = nameRaw !== null && headerMapping.name ? readIdentityText(headerMapping.name, nameRaw, decode, true, MAX_NAME_LENGTH) : undefined;
        const typeRaw = headerMapping.type ? req.header.get(headerMapping.type) : null;
        const typeText = typeRaw !== null && headerMapping.type ? readIdentityText(headerMapping.type, typeRaw, decode, true, MAX_TYPE_LENGTH) : "";
        // A type header that holds no text after the cleaning is no type, as an absent header is, so
        // the configured default applies. The subject rule is the one place this emptiness is
        // written, and a type is held to it too.
        const type = isUsableSubject(typeText) ? typeText : defaultType;

        // Parse roles in the declared format (default: JSON array or comma-separated)
        let roles: string[] = [];
        if (rolesHeader) {
            const rolesRaw = req.header.get(rolesHeader);
            if (rolesRaw !== null) {
                assertStandardHeaderFits(rolesHeader, rolesRaw);
                roles = readHeaderList(rolesRaw, rolesHeader, "roles", rolesFormat);
            }
        }

        // Parse scopes in the declared format (default: JSON array or whitespace-separated)
        let scopes: string[] = [];
        if (scopesHeader) {
            const scopesRaw = req.header.get(scopesHeader);
            if (scopesRaw !== null) {
                assertStandardHeaderFits(scopesHeader, scopesRaw);
                scopes = readHeaderList(scopesRaw, scopesHeader, "scopes", scopesFormat).map((scope) => readIdentityText(scopesHeader, scope, decode, false, MAX_HEADER_BYTES));
            }
        }

        // Parse claims: JSON object
        let claims: Record<string, unknown> = {};
        if (headerMapping.claims) {
            const claimsRaw = req.header.get(headerMapping.claims);
            // A claims header that does not fit is refused, not read as `{}`: a deny rule or an
            // authorize callback that looks at a claim would otherwise stop matching.
            if (claimsRaw && claimsRaw.length > MAX_HEADER_BYTES) {
                throw new ConnectError("Authentication failed", Code.Unauthenticated);
            }
            if (claimsRaw) {
                try {
                    const parsed: unknown = JSON.parse(claimsRaw);
                    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
                        claims = parsed as Record<string, unknown>;
                    }
                } catch {
                    // Invalid JSON — ignore
                }
            }
        }

        const authContext: AuthContext = { subject, name, roles, scopes, claims, type };

        // Strip mapped headers to prevent downstream spoofing
        stripGatewayHeaders(req.header);

        if (propagateHeaders) {
            propagateAuthHeaders(req.header, authContext);
        }

        return await runWithAuthContext(authContext, () => next(req));
    };
}
