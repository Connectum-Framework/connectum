/**
 * Reading a roles or scopes list from a header a gateway sets.
 *
 * Gateways send a list claim in different shapes: a JSON array, a delimited list, or base64 of a
 * JSON array (Envoy `claim_to_headers`). A deployment declares which one its gateway sends,
 * so a value in any other shape is refused instead of being guessed at; `auto` keeps the lenient
 * reading that existed before a format could be declared.
 *
 * @module header-list-format
 */

import { Code, ConnectError } from "@connectrpc/connect";
import { assertHeaderName } from "./option-checks.ts";
import { describeKind } from "./option-validation.ts";
import type { GatewayHeaderFormat, GatewayListHeader } from "./types.ts";
import { AUTH_HEADERS } from "./types.ts";

/** The formats a gateway list header can declare, in the order the documentation lists them. */
export const GATEWAY_HEADER_FORMATS: readonly GatewayHeaderFormat[] = ["auto", "list", "json", "base64-json"];

/** The two list headers a gateway mapping has; each one has its own delimiter. */
export type GatewayListField = "roles" | "scopes";

/** The header name of a roles or scopes mapping, whether it is a bare name or `{ header, format }`. */
export function listHeaderName(mapping: GatewayListHeader | undefined): string | undefined {
    return typeof mapping === "string" ? mapping : mapping?.header;
}

/** The declared format of a roles or scopes mapping; a bare name and a missing `format` both mean `auto`. */
export function listHeaderFormat(mapping: GatewayListHeader | undefined): GatewayHeaderFormat {
    return typeof mapping === "object" && mapping !== null ? (mapping.format ?? "auto") : "auto";
}

/** The refusal for a header whose value does not fit its format. It names the header and the format, never the value. */
function misfit(headerName: string, expected: string): ConnectError {
    return new ConnectError(`Invalid identity header: ${headerName}: expected ${expected}`, Code.Unauthenticated);
}

/**
 * Roles are a comma-separated list. Scopes are separated by whitespace, as in a JWT scope claim,
 * with one exception: only the standard `x-auth-scopes` name splits on a single space, because the
 * writer of that header joins scopes with one space and allows a tab or form feed inside a scope.
 * Every other name, a standard `x-auth-*` name a claim is mapped onto included, splits on any
 * whitespace.
 */
function readDelimited(raw: string, field: GatewayListField, headerName: string): string[] {
    if (field === "roles") {
        return raw
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
    }
    return raw.split(headerName.toLowerCase() === AUTH_HEADERS.SCOPES ? " " : /\s+/).filter(Boolean);
}

/** Parse `text` as JSON, or report that it is not JSON at all. */
function parseJson(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch {
        return { ok: false };
    }
}

/** The strict reading of a JSON value: an array whose entries are all strings; JSON `null` carries no value and is an empty list. */
function stringArray(value: unknown): string[] | undefined {
    if (value === null) return [];
    if (!Array.isArray(value)) return undefined;
    for (let index = 0; index < value.length; index++) {
        if (typeof value[index] !== "string") return undefined;
    }
    return [...(value as string[])];
}

/** Decode base64 or base64url as UTF-8, or `undefined` when the text is not valid base64 of UTF-8. */
function decodeBase64Text(raw: string): string | undefined {
    try {
        // Buffer silently skips invalid characters and incomplete groups. Compare with
        // the canonical encoding in the supplied alphabet, preserving optional padding.
        const bytes = Buffer.from(raw, "base64");
        const padded = bytes.toString("base64");
        const encoded = /[-_]/.test(raw) ? padded.replaceAll("+", "-").replaceAll("/", "_") : padded;
        if (raw !== encoded && raw !== encoded.replace(/=+$/, "")) return undefined;
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return undefined;
    }
}

/**
 * Read the list a roles or scopes header carries, in the format the deployment declared.
 *
 * - `auto`: a value that parses as a JSON array yields its string entries as sent (non-strings are
 *   dropped, nothing is trimmed or split); a JSON object is refused; every other value, JSON
 *   scalars such as `123` or `true` included, is a delimited list, so a role named like a JSON
 *   literal stays a role. The standard `x-auth-scopes` header is the exception: Connectum writes
 *   it, so it keeps its single-space reading and a scope that looks like JSON stays one scope;
 * - `list`: the delimited list only; JSON is not looked at;
 * - `json`: a JSON array whose entries are all strings, nothing else;
 * - `base64-json`: base64 or base64url of such an array.
 *
 * @param raw - The header value
 * @param headerName - The header name, for the message
 * @param field - Whether this is the roles or the scopes list; each has its own delimiter
 * @param format - The declared format
 * @returns The list
 * @throws {ConnectError} `Code.Unauthenticated` when the value does not fit the format
 */
export function readHeaderList(raw: string, headerName: string, field: GatewayListField, format: GatewayHeaderFormat): string[] {
    switch (format) {
        case "list":
            return readDelimited(raw, field, headerName);
        case "json": {
            const parsed = parseJson(raw);
            const list = parsed.ok ? stringArray(parsed.value) : undefined;
            if (!list) throw misfit(headerName, "a JSON array of strings (format json)");
            return list;
        }
        case "base64-json": {
            const text = decodeBase64Text(raw);
            const parsed = text === undefined ? undefined : parseJson(text);
            const list = parsed?.ok ? stringArray(parsed.value) : undefined;
            if (!list) throw misfit(headerName, "base64 of a JSON array of strings (format base64-json)");
            return list;
        }
        default: {
            // A standard x-auth-scopes header is written by setAuthHeaders: scopes joined by one
            // space, and a scope may be any text without a space, including text that happens to
            // parse as a JSON array or object. Reading it as JSON would turn one granted scope
            // into a different list, or refuse the header, and the write/read round trip would
            // break. Custom headers come from a gateway and keep the JSON detection.
            if (field === "scopes" && headerName.toLowerCase() === AUTH_HEADERS.SCOPES) {
                return readDelimited(raw, field, headerName);
            }
            const parsed = parseJson(raw);
            if (parsed.ok && Array.isArray(parsed.value)) {
                return parsed.value.filter((entry): entry is string => typeof entry === "string");
            }
            if (parsed.ok && typeof parsed.value === "object" && parsed.value !== null) {
                throw misfit(headerName, "a JSON array or a delimited list, got a JSON object");
            }
            return readDelimited(raw, field, headerName);
        }
    }
}

/**
 * Check a configured roles or scopes header: absent (any falsy value, as before), a valid header name, or `{ header, format }`
 * with a valid name and a known format.
 *
 * A function is refused by name: it would read headers the interceptor neither strips nor
 * size-checks, so it could carry a forged list past both. An unknown key is a typo (`formt`) that
 * would otherwise leave the declared format silently off.
 *
 * @param option - The option path as the user wrote it, for the message (for example `headerMapping.roles`)
 * @param value - The configured value
 * @throws {TypeError} When the value is none of the accepted forms
 */
export function assertListHeader(option: string, value: unknown): void {
    if (!value) {
        return;
    }
    if (typeof value === "string") {
        assertHeaderName(`Gateway auth ${option}`, value);
        return;
    }
    if (typeof value !== "object" || Array.isArray(value)) {
        throw new TypeError(
            `@connectum/auth: Gateway auth ${option} must be a header name or { header, format }${typeof value === "function" ? " (a function is not accepted: it would read headers that are not stripped or size-checked)" : ""}; got ${describeKind(value)}`,
        );
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (key !== "header" && key !== "format") {
            throw new TypeError(`@connectum/auth: Gateway auth ${option}.${key} is not a known option; use header and format`);
        }
    }
    assertHeaderName(`Gateway auth ${option}.header`, record.header);
    if (record.format !== undefined && !GATEWAY_HEADER_FORMATS.includes(record.format as GatewayHeaderFormat)) {
        throw new TypeError(`@connectum/auth: Gateway auth ${option}.format must be one of ${GATEWAY_HEADER_FORMATS.join(", ")}; got ${describeKind(record.format)}`);
    }
}
