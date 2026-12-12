/**
 * Identity mapping: how the claims of a verified credential become the subject, name, roles and
 * scopes of an {@link AuthContext}.
 *
 * Providers disagree on where a role lives and in what shape it is sent: Keycloak nests an array
 * under a dotted path, Auth0 uses a URL as the claim name, ZITADEL sends an object keyed by role
 * name, Entra ID sends scopes as one space-delimited string. One reader owns the rules so that the
 * JWT interceptor and the internal-token trust source give the same identity for the same claims.
 *
 * A claim that is present but cannot be read is an error, never an empty list: an authenticated
 * caller whose roles were silently dropped is a misconfiguration nobody sees. Messages name the
 * field and the claim path and never carry a claim value, because claims can be personal data.
 *
 * @module identity-mapping
 */

import { Code, ConnectError } from "@connectrpc/connect";
import { discardThenableRejection } from "./thenable.ts";

/**
 * Where a claim lives: a string, read as a path split on `.`, or a list of literal path segments
 * for a claim whose own name contains dots, colons or slashes (an Auth0 `https://example.com/roles`).
 */
export type ClaimPath = string | readonly string[];

/**
 * How one identity field is read from the verified claims: a {@link ClaimPath}, or a synchronous
 * function that receives the claims and returns the value (see {@link claimKeys} and
 * {@link claimList} for ready-made ones). A returned promise is not a value and is refused.
 */
export type ClaimMapper = ClaimPath | ((claims: Readonly<Record<string, unknown>>) => unknown);

/**
 * Mapping from verified claims to the fields of an identity. A field left out, or set to the empty
 * string, is not mapped.
 */
export interface ClaimsMapping {
    /** Claim that holds the subject. When set it is the only source of the subject: there is no fallback to `sub`. */
    readonly subject?: ClaimMapper | undefined;
    /** Claim that holds the display name. When set it is the only source of the name: an absent or non-string value gives no name, and the standard `name` claim is not read. */
    readonly name?: ClaimMapper | undefined;
    /** Claim that holds the roles: an array of strings, or a string split on whitespace. */
    readonly roles?: ClaimMapper | undefined;
    /** Claim that holds the scopes: an array of strings, or a string split on whitespace. */
    readonly scopes?: ClaimMapper | undefined;
}

/** The identity fields a claims mapping can fill; the field an {@link IdentityMappingError} names. */
export type MappedField = "subject" | "name" | "roles" | "scopes";

/** The fields of an identity as read from the claims; a field that is not mapped stays `undefined`. */
export interface MappedIdentity {
    /** Mapped subject; `undefined` when not mapped, or when the mapped value is missing or not a string. */
    subject?: string;
    /** Mapped name; `undefined` when not mapped or when the mapped value is not a string. */
    name?: string;
    /** Mapped roles; an empty list when mapped and the claim is absent. */
    roles?: string[];
    /** Mapped scopes; an empty list when mapped and the claim is absent. */
    scopes?: string[];
}

/**
 * A mapped claim that is present but unreadable, or a mapping function that failed.
 *
 * The message is safe to send to a caller: it names the field and the claim path and says what
 * shape was expected, never the value that was found.
 */
export class IdentityMappingError extends Error {
    /** The identity field being read; `undefined` while a bare value is being normalized. */
    readonly field: MappedField | undefined;
    /** The claim path as the operator wrote it; `undefined` for a mapping function. */
    readonly path: string | undefined;
    /** What was wrong, without the value. */
    readonly reason: string;

    constructor(reason: string, context: { field?: MappedField | undefined; path?: string | undefined; cause?: unknown } = {}) {
        const { field, path, cause } = context;
        super(field === undefined ? reason : `Invalid identity claim: ${field}${path === undefined ? "" : ` at ${path}`}: ${reason}`, cause === undefined ? undefined : { cause });
        this.name = "IdentityMappingError";
        this.field = field;
        this.path = path;
        this.reason = reason;
    }
}

/** The claim path as it appears in a message: the string as written, or the segments as JSON. */
function describePath(path: ClaimPath): string {
    return typeof path === "string" ? path : JSON.stringify(path);
}

/** Whether `value` is a usable claim path: a non-empty string, or a non-empty array of non-empty strings. */
function isClaimPath(value: unknown): value is ClaimPath {
    if (typeof value === "string") return value.length > 0;
    if (!Array.isArray(value) || value.length === 0) return false;
    for (let index = 0; index < value.length; index++) {
        if (typeof value[index] !== "string" || value[index] === "") return false;
    }
    return true;
}

/** Whether a mapper is set: `undefined` and the empty string both mean not mapped. */
function isMapped(mapper: ClaimMapper | undefined): mapper is ClaimMapper {
    return mapper !== undefined && mapper !== "";
}

/**
 * Read the value at `path` in `source`.
 *
 * A string is split on every `.`; an array holds literal segments and is never split. Only a
 * claim the object holds itself is read, so a path such as `constructor` does not find an
 * inherited member. Anything that is not an object on the way gives `undefined`.
 *
 * @example
 * resolvePath({ a: { b: [1] } }, "a.b") // [1]
 * resolvePath({ "https://example.com/roles": ["admin"] }, ["https://example.com/roles"]) // ["admin"]
 */
export function resolvePath(source: Readonly<Record<string, unknown>>, path: ClaimPath): unknown {
    let current: unknown = source;
    for (const key of typeof path === "string" ? path.split(".") : path) {
        if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) {
            return undefined;
        }
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

const WHITESPACE = /\s+/;

/**
 * Split `text` on `separator`.
 *
 * A regular expression a user writes may hold capture groups (`/(;)|(,)/`), and `String.split`
 * inserts what each group matched: an unmatched group becomes an empty slot, which has no
 * `trim`, and a matched one becomes a list entry of its own. The text is therefore split at the
 * match boundaries, so a group never reaches the result; a separator without groups gives the
 * same parts as `String.split` does.
 */
function splitOn(text: string, separator: string | RegExp): string[] {
    if (typeof separator === "string") {
        return text.split(separator);
    }
    // A copy for `matchAll`: the caller's regex is left alone, `lastIndex` included. The copy has
    // `g`, so every match is found, and no `y`: a sticky pattern matches only at `lastIndex`, so
    // `matchAll` on a copy starting at 0 would miss the first delimiter that does not begin the
    // text and stop there. The text is split at the match boundaries, so a capture group never
    // reaches the result.
    const flags = separator.flags.replace("y", "");
    const pattern = new RegExp(separator.source, flags.includes("g") ? flags : `${flags}g`);
    const parts: string[] = [];
    let start = 0;
    for (const match of text.matchAll(pattern)) {
        const index = match.index ?? 0;
        parts.push(text.slice(start, index));
        start = index + match[0].length;
    }
    parts.push(text.slice(start));
    return parts;
}

/**
 * Turn a claim value into a list of strings.
 *
 * An array whose entries are all strings is returned as it is (copied). A string is split on
 * `separator` (whitespace by default); each part is trimmed and empty parts are dropped, so
 * `"read  write"` and `"a, b"` with a comma separator give clean lists. `undefined` (an absent
 * claim) and `null` give an empty list.
 *
 * @param value - The claim value
 * @param separator - Where a string is split
 * @returns The list
 * @throws {IdentityMappingError} When the value is anything else: an object, a number, a boolean, or an array holding a non-string
 */
export function normalizeList(value: unknown, separator: string | RegExp = WHITESPACE): string[] {
    if (value === undefined || value === null) {
        return [];
    }
    if (typeof value === "string") {
        return splitOn(value, separator)
            .map((part) => part.trim())
            .filter((part) => part !== "");
    }
    if (Array.isArray(value)) {
        const list: string[] = [];
        for (let index = 0; index < value.length; index++) {
            const entry: unknown = value[index];
            if (typeof entry !== "string") {
                throw new IdentityMappingError("expected string list, got an array with a non-string entry");
            }
            list.push(entry);
        }
        return list;
    }
    throw new IdentityMappingError(`expected string list, got ${describeShape(value)}`);
}

/** Name the kind of a value with the right article, without printing it: "an object", "a number", "null". */
function nameKind(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (Array.isArray(value)) return "an array";
    if (typeof value === "string") return value.length === 0 ? "an empty string" : "a string";
    return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

/** Name the shape of a value that could not be read, without printing it. */
function describeShape(value: unknown): string {
    if (typeof (value as { then?: unknown } | null)?.then === "function") return "a promise";
    return nameKind(value);
}

// Only built-in extractors control both the diagnostic and the configured claim path.
// A caller can throw the public IdentityMappingError with arbitrary text in either field.
const extractors = new WeakSet<Exclude<ClaimMapper, ClaimPath>>();

/** Run `read` and attach `path` to a shape error it throws, so the message names the claim. */
function withPath<T>(path: ClaimPath, read: () => T): T {
    try {
        return read();
    } catch (error) {
        if (error instanceof IdentityMappingError && error.path === undefined) {
            throw new IdentityMappingError(error.reason, { path: describePath(path), cause: error });
        }
        throw error;
    }
}

function assertClaimPath(factory: string, value: unknown): asserts value is ClaimPath {
    if (!isClaimPath(value)) {
        throw new TypeError(`@connectum/auth: ${factory} path must be a non-empty string or a non-empty array of non-empty strings; got ${describeMapperValue(value)}`);
    }
}

/**
 * A mapping function that reads the keys of an object, or the union of the keys of an array of
 * objects, at `path`. Use it for a claim that is a map from role name to details, as ZITADEL sends
 * project roles (`{ "admin": { "<orgId>": "<domain>" } }`, or an array holding that object).
 *
 * Keys come in order of first appearance. An absent or `null` claim gives an empty list; a string, number,
 * boolean or an array holding a non-object fails authentication.
 *
 * @param path - Where the claim lives
 * @returns A mapping function for `roles` or `scopes`
 * @throws {TypeError} When `path` is not a non-empty string or a non-empty array of non-empty strings
 *
 * @example ZITADEL
 * ```typescript
 * // Read the roles of the protected project, not the generic claim: `urn:zitadel:iam:org:project:roles`
 * // can carry the roles of the project of the application that requested the token.
 * claimsMapping: { roles: claimKeys([`urn:zitadel:iam:org:project:${projectId}:roles`]) }
 * ```
 */
export function claimKeys(path: ClaimPath): (claims: Readonly<Record<string, unknown>>) => string[] {
    assertClaimPath("claimKeys", path);
    const extract = (claims: Readonly<Record<string, unknown>>) =>
        withPath(path, () => {
            const value = resolvePath(claims, path);
            if (value === undefined || value === null) {
                return [];
            }
            const keys = new Set<string>();
            for (const holder of Array.isArray(value) ? value : [value]) {
                if (typeof holder !== "object" || holder === null || Array.isArray(holder)) {
                    throw new IdentityMappingError(
                        `expected an object or an array of objects, got ${Array.isArray(value) ? "an array with an entry that is not an object" : describeShape(value)}`,
                    );
                }
                for (const key of Object.keys(holder)) keys.add(key);
            }
            return [...keys];
        });
    extractors.add(extract);
    return extract;
}

/**
 * A mapping function that reads a claim holding a delimited string or an array of strings, split on
 * `separator`. The default reading already splits on whitespace; use this for another delimiter,
 * such as a comma-separated `groups` claim. Parts are trimmed and empty parts are dropped.
 *
 * @param path - Where the claim lives
 * @param options - `separator`: a non-empty string or a regular expression
 * @returns A mapping function for `roles` or `scopes`
 * @throws {TypeError} When `path` is not usable, or `separator` is not a non-empty string or a regular expression
 *
 * @example
 * ```typescript
 * claimsMapping: { roles: claimList("groups", { separator: "," }) }
 * ```
 */
export function claimList(path: ClaimPath, options: { readonly separator: string | RegExp }): (claims: Readonly<Record<string, unknown>>) => string[] {
    assertClaimPath("claimList", path);
    const separator: unknown = options?.separator;
    if (!(separator instanceof RegExp) && !(typeof separator === "string" && separator.length > 0)) {
        throw new TypeError(`@connectum/auth: claimList separator must be a non-empty string or a regular expression; got ${describeMapperValue(separator)}`);
    }
    const extract = (claims: Readonly<Record<string, unknown>>) => withPath(path, () => normalizeList(resolvePath(claims, path), separator));
    extractors.add(extract);
    return extract;
}

/** Name the kind of a configured mapping value without printing it. */
function describeMapperValue(value: unknown): string {
    if (Array.isArray(value)) return value.length === 0 ? "an empty array" : "an array with an empty or non-string entry";
    return nameKind(value);
}

/**
 * Check one configured mapping field: absent, the empty string, a function, a non-empty string, or
 * a non-empty array of non-empty strings.
 *
 * @param factory - Name of the factory, for the message
 * @param option - The option path as the user wrote it, for example `claimsMapping.roles`
 * @param value - The configured value
 * @throws {TypeError} When the value is anything else
 */
export function assertClaimMapper(factory: string, option: string, value: unknown): void {
    if (value === undefined || value === "" || typeof value === "function" || isClaimPath(value)) {
        return;
    }
    throw new TypeError(
        `@connectum/auth: ${factory} ${option} must be a non-empty string, a non-empty array of non-empty strings, or a function; got ${describeMapperValue(value)}`,
    );
}

/**
 * Check a claims mapping: the container is an object, and every field is absent, the empty string,
 * a function, a non-empty string or a non-empty array of non-empty strings.
 *
 * `undefined` is the one way to say "no mapping". A container of another kind (a string, an array,
 * `null`) would read as an empty mapping, so the interceptor would silently use `sub`, the standard
 * `scope` claim and no roles instead of reporting the configuration error.
 *
 * @param factory - Name of the factory, for the message
 * @param option - The option path of the mapping, for example `claimsMapping`
 * @param mapping - The configured mapping
 * @throws {TypeError} When the container is not an object, or a field is not a usable mapper
 */
export function assertClaimsMapping(factory: string, option: string, mapping: unknown): void {
    if (mapping === undefined) {
        return;
    }
    if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping)) {
        throw new TypeError(`@connectum/auth: ${factory} ${option} must be an object whose fields name claims; got ${nameKind(mapping)}`);
    }
    for (const field of ["subject", "name", "roles", "scopes"] as const) {
        assertClaimMapper(factory, `${option}.${field}`, (mapping as Record<string, unknown>)[field]);
    }
}

/** Evaluate a mapper against the claims. A function that throws is a defect in the mapping, not a data shape. */
function evaluate(field: MappedField, mapper: ClaimMapper, claims: Readonly<Record<string, unknown>>): unknown {
    if (typeof mapper !== "function") {
        return resolvePath(claims, mapper);
    }
    try {
        const result = mapper(claims);
        // Optional fields ignore ordinary non-strings, so reject async mappers here.
        if (discardThenableRejection(result)) {
            throw new TypeError("Expected a synchronous claim mapper");
        }
        return result;
    } catch (error) {
        if (extractors.has(mapper) && error instanceof IdentityMappingError) {
            // A shape error raised by an extractor already names its claim; add the field.
            throw new IdentityMappingError(error.reason, { field, path: error.path, cause: error });
        }
        throw new IdentityMappingError("mapping function failed", { field, cause: error });
    }
}

/** Read a mapped list: an absent claim is empty, any shape other than a string list is an error. */
function readList(field: "roles" | "scopes", mapper: ClaimMapper, claims: Readonly<Record<string, unknown>>): string[] {
    const value = evaluate(field, mapper, claims);
    try {
        return normalizeList(value);
    } catch (error) {
        if (error instanceof IdentityMappingError) {
            throw new IdentityMappingError(error.reason, { field, path: typeof mapper === "function" ? undefined : describePath(mapper), cause: error });
        }
        throw error;
    }
}

/**
 * Read the scopes from the standard `scope` claim. The shape rule is the one a mapped claim has:
 * a string or an array of strings is read, any other present value is an error.
 *
 * @throws {IdentityMappingError} When the claim is present and is neither a string nor an array of strings
 */
export function readStandardScopes(claims: Readonly<Record<string, unknown>>): string[] {
    return readList("scopes", "scope", claims);
}

/**
 * Read the fields a mapping names from verified claims.
 *
 * Only a mapped field is read: the others stay `undefined`, so the caller decides what an unmapped
 * field means. A mapped `subject` or `name` that is not a string is `undefined` too; deciding that
 * a missing subject refuses the call is the caller's. `roles` and `scopes` are lists (empty when
 * the claim is absent) or an error.
 *
 * @param claims - Verified claims
 * @param mapping - Where each field lives
 * @returns The mapped fields
 * @throws {IdentityMappingError} When a mapped roles or scopes claim is present and unreadable, or a mapping function throws
 */
export function mapIdentityClaims(claims: Readonly<Record<string, unknown>>, mapping: ClaimsMapping | undefined): MappedIdentity {
    const result: MappedIdentity = {};
    if (!mapping) {
        return result;
    }
    if (isMapped(mapping.subject)) {
        const value = evaluate("subject", mapping.subject, claims);
        if (typeof value === "string") result.subject = value;
    }
    if (isMapped(mapping.name)) {
        const value = evaluate("name", mapping.name, claims);
        if (typeof value === "string") result.name = value;
    }
    if (isMapped(mapping.roles)) {
        result.roles = readList("roles", mapping.roles, claims);
    }
    if (isMapped(mapping.scopes)) {
        result.scopes = readList("scopes", mapping.scopes, claims);
    }
    return result;
}

/**
 * Whether a mapping names a subject. A named subject is the only source of the subject; an unnamed
 * one means the standard `sub` claim.
 */
export function hasMappedSubject(mapping: ClaimsMapping | undefined): boolean {
    return isMapped(mapping?.subject);
}

/**
 * Whether a mapping names a display name. A named name is the only source of the name: when the
 * mapped claim is absent or not a string the identity has no name, and the standard `name` claim
 * is not read instead. An unnamed one means the standard `name` claim.
 */
export function hasMappedName(mapping: ClaimsMapping | undefined): boolean {
    return isMapped(mapping?.name);
}

/** The refusal sent to a caller whose claims could not be mapped: `Unauthenticated`, with the original error as the cause. */
export function refuseUnreadableIdentity(error: IdentityMappingError): ConnectError {
    return new ConnectError(error.message, Code.Unauthenticated, undefined, undefined, error);
}
