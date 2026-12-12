/**
 * Identity mapping on a real server and a real client: what the caller is told when a claim or a
 * gateway header cannot be read, and that what a mapping function or an `acceptToken` check threw
 * never leaves the server.
 *
 * Each scenario sends the request through the shipped chain (`createErrorHandlerInterceptor`, then
 * the real interceptor) over both transports and compares the code and the exact text the client
 * receives. A check on the error object alone would miss a message that is rewritten or leaked on
 * the way out.
 */

import assert from "node:assert";
import { Code } from "@connectrpc/connect";
// biome-ignore lint/correctness/useImportExtensions: bare package specifier
import { createErrorHandlerInterceptor } from "@connectum/interceptors";
// biome-ignore lint/correctness/useImportExtensions: bare package specifier
import { defaultCompare, type ParityScenarioResult, transportParityTest } from "@connectum/testing/parity";
import { createGatewayAuthInterceptor, createJwtAuthInterceptor } from "../../src/index.ts";
import { createTestJwt, TEST_JWT_SECRET } from "../../src/testing/index.ts";
import type { GatewayListHeader, JwtAuthInterceptorOptions } from "../../src/types.ts";
import { callEcho, echoRoutes, makeEchoService } from "../helpers/echo-service.ts";

const Echo = makeEchoService([{ name: "Unary" }]);
const errorHandler = () => createErrorHandlerInterceptor({ logErrors: false });
const jwt = (options: Partial<JwtAuthInterceptorOptions> = {}) => createJwtAuthInterceptor({ secret: TEST_JWT_SECRET, algorithms: ["HS256"], ...options });
const bearer = async (payload: Record<string, unknown>) => ({ authorization: `Bearer ${await createTestJwt(payload)}` });
const GATEWAY_SECRET = "edge-secret";

function sees(expected: unknown) {
    return (http: ParityScenarioResult, local: ParityScenarioResult): void => {
        defaultCompare(http, local);
        assert.deepStrictEqual(http.response ?? http.error, expected, "HTTP");
        assert.deepStrictEqual(local.response ?? local.error, expected, "local");
    };
}

const unauthenticated = (message: string) => ({ code: Code.Unauthenticated, message });

transportParityTest("parity: a roles claim that is an object is refused with the field and the claim named, and the value is not sent", {
    services: [echoRoutes(Echo)],
    interceptors: [errorHandler(), jwt({ claimsMapping: { roles: "roles" } })],
    scenario: async ({ transport }) => ({ ...(await callEcho(Echo, transport, { headers: await bearer({ sub: "alice", roles: { admin: "super-secret" } }) })) }),
    compare: sees(unauthenticated("Invalid identity claim: roles at roles: expected string list, got an object")),
});

transportParityTest("parity: a claim named like a URL is addressed by a segment list, and a mapped subject comes from a function", {
    services: [echoRoutes(Echo)],
    interceptors: [errorHandler(), jwt({ claimsMapping: { roles: ["https://example.com/roles"], subject: (claims) => `tenant-1/${String(claims.uid)}` } })],
    scenario: async ({ transport }) => ({ ...(await callEcho(Echo, transport, { headers: await bearer({ uid: "u7", "https://example.com/roles": ["admin"] }) })) }),
    compare: sees({ text: 'handler ran as "tenant-1/u7"' }),
});

transportParityTest("parity: a mapping function that throws ends the call without sending what it said", {
    services: [echoRoutes(Echo)],
    interceptors: [
        errorHandler(),
        jwt({
            claimsMapping: {
                roles: () => {
                    throw new Error("secret detail");
                },
            },
        }),
    ],
    scenario: async ({ transport }) => ({ ...(await callEcho(Echo, transport, { headers: await bearer({ sub: "alice" }) })) }),
    compare: (http, local) => {
        sees(unauthenticated("Invalid identity claim: roles: mapping function failed"))(http, local);
        assert.ok(!JSON.stringify([http, local]).includes("secret detail"));
    },
});

transportParityTest("parity: a mapped subject that is missing is refused and sub is not used", {
    services: [echoRoutes(Echo)],
    interceptors: [errorHandler(), jwt({ claimsMapping: { subject: "uid" } })],
    scenario: async ({ transport }) => ({ ...(await callEcho(Echo, transport, { headers: await bearer({ sub: "fallback" }) })) }),
    compare: sees(unauthenticated("JWT missing subject claim")),
});

const refuseIdToken = (claims: Readonly<Record<string, unknown>>): boolean => typeof claims.jti === "string" && claims.auth_time === undefined;

transportParityTest("parity: acceptToken refuses an ID token and lets an access token through", {
    services: [echoRoutes(Echo)],
    interceptors: [errorHandler(), jwt({ acceptToken: refuseIdToken })],
    scenario: async ({ transport }) => ({
        response: {
            idToken: await callEcho(Echo, transport, { headers: await bearer({ sub: "alice", auth_time: 1, amr: ["pwd"] }) }),
            accessToken: await callEcho(Echo, transport, { headers: await bearer({ sub: "alice", jti: "at_1" }) }),
        },
    }),
    compare: sees({ idToken: { error: unauthenticated("Authentication failed") }, accessToken: { response: { text: 'handler ran as "alice"' } } }),
});

transportParityTest("parity: an acceptToken that throws, or returns a truthy non-boolean, refuses with a fixed message", {
    services: [echoRoutes(Echo)],
    interceptors: [
        errorHandler(),
        jwt({
            acceptToken: (claims) => {
                if (claims.sub === "thrower") throw new Error("secret detail");
                return 1 as never;
            },
        }),
    ],
    scenario: async ({ transport }) => ({
        response: {
            thrown: await callEcho(Echo, transport, { headers: await bearer({ sub: "thrower" }) }),
            truthy: await callEcho(Echo, transport, { headers: await bearer({ sub: "alice" }) }),
        },
    }),
    compare: (http, local) => {
        sees({ thrown: { error: unauthenticated("Authentication failed") }, truthy: { error: unauthenticated("Authentication failed") } })(http, local);
        assert.ok(!JSON.stringify([http, local]).includes("secret detail"));
    },
});

/** The gateway chain of the scenarios below, with the roles header declared as `roles`. */
function gateway(roles: GatewayListHeader) {
    return [
        errorHandler(),
        createGatewayAuthInterceptor({ headerMapping: { subject: "x-user-id", roles }, trustSource: { header: "x-edge-secret", expectedValues: [GATEWAY_SECRET] } }),
    ];
}

const edgeHeaders = (rolesValue: string) => ({ "x-edge-secret": GATEWAY_SECRET, "x-user-id": "erin", "x-user-roles": rolesValue });

transportParityTest("parity: a JSON object in a roles header is refused, naming the header and not echoing the value", {
    services: [echoRoutes(Echo)],
    interceptors: gateway("x-user-roles"),
    scenario: async ({ transport }) => ({ ...(await callEcho(Echo, transport, { headers: edgeHeaders('{"admin":"super-secret"}') })) }),
    compare: sees(unauthenticated("Invalid identity header: x-user-roles: expected a JSON array or a delimited list, got a JSON object")),
});

transportParityTest("parity: a roles header declared base64-json reads the Envoy form and refuses plain JSON", {
    services: [echoRoutes(Echo)],
    interceptors: gateway({ header: "x-user-roles", format: "base64-json" }),
    scenario: async ({ transport }) => ({
        response: {
            envoy: await callEcho(Echo, transport, { headers: edgeHeaders(Buffer.from('["admin","viewer"]').toString("base64")) }),
            plain: await callEcho(Echo, transport, { headers: edgeHeaders('["admin"]') }),
        },
    }),
    compare: sees({
        envoy: { response: { text: 'handler ran as "erin"' } },
        plain: { error: unauthenticated("Invalid identity header: x-user-roles: expected base64 of a JSON array of strings (format base64-json)") },
    }),
});
