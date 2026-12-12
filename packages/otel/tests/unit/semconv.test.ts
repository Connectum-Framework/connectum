/**
 * Semantic Conventions validation tests
 *
 * Validates that all RPC attribute names, metric names, event names,
 * and event attributes used in @connectum/otel match the OpenTelemetry
 * semantic conventions for RPC:
 *
 * @see https://opentelemetry.io/docs/specs/semconv/rpc/rpc-spans/
 * @see https://opentelemetry.io/docs/specs/semconv/rpc/rpc-metrics/
 * @see https://opentelemetry.io/docs/specs/semconv/rpc/connect-rpc/
 *
 * The expected names come from `@opentelemetry/semantic-conventions`, the
 * generated registry of the specification. The package under test never imports
 * its attribute, metric or event names from there (only the service-name keys
 * of the resource), so the registry is an independent source and a name
 * changed in `src` cannot drag the expectation along. Units ("s", "By") are
 * the ones the RPC metrics specification lists; the registry does not carry them.
 */

// Disable real exporters for tests (must be set before any OTel import)
process.env.OTEL_TRACES_EXPORTER = "none";
process.env.OTEL_METRICS_EXPORTER = "none";
process.env.OTEL_LOGS_EXPORTER = "none";

import assert from "node:assert";
import { describe, it } from "node:test";
import type { Histogram, Meter } from "@opentelemetry/api";
import * as semconv from "@opentelemetry/semantic-conventions/incubating";
import * as attributes from "../../src/attributes.ts";
import {
	ATTR_ERROR_TYPE,
	ATTR_NETWORK_PEER_ADDRESS,
	ATTR_NETWORK_PEER_PORT,
	ATTR_NETWORK_PROTOCOL_NAME,
	ATTR_NETWORK_TRANSPORT,
	ATTR_RPC_MESSAGE_ID,
	ATTR_RPC_MESSAGE_TYPE,
	ATTR_RPC_MESSAGE_UNCOMPRESSED_SIZE,
	ATTR_RPC_METHOD,
	ATTR_RPC_RESPONSE_STATUS_CODE,
	ATTR_RPC_SYSTEM_NAME,
	ATTR_SERVER_ADDRESS,
	ATTR_SERVER_PORT,
	RPC_MESSAGE_EVENT,
} from "../../src/attributes.ts";
import {
	createRpcClientMetrics,
	createRpcServerMetrics,
} from "../../src/metrics.ts";

// ---------------------------------------------------------------------------
// 1. RPC event names
// ---------------------------------------------------------------------------

describe("Semantic Conventions: RPC event names", () => {
	it("RPC_MESSAGE_EVENT should equal 'rpc.message' per OTel semconv", () => {
		assert.strictEqual(RPC_MESSAGE_EVENT, semconv.EVENT_RPC_MESSAGE);
	});
});

// ---------------------------------------------------------------------------
// 2. RPC event attributes
// ---------------------------------------------------------------------------

describe("Semantic Conventions: RPC event attributes", () => {
	it("ATTR_RPC_MESSAGE_TYPE should equal 'rpc.message.type'", () => {
		assert.strictEqual(ATTR_RPC_MESSAGE_TYPE, semconv.ATTR_RPC_MESSAGE_TYPE);
	});

	it("ATTR_RPC_MESSAGE_ID should equal 'rpc.message.id'", () => {
		assert.strictEqual(ATTR_RPC_MESSAGE_ID, semconv.ATTR_RPC_MESSAGE_ID);
	});

	it("ATTR_RPC_MESSAGE_UNCOMPRESSED_SIZE should equal 'rpc.message.uncompressed_size'", () => {
		assert.strictEqual(ATTR_RPC_MESSAGE_UNCOMPRESSED_SIZE, semconv.ATTR_RPC_MESSAGE_UNCOMPRESSED_SIZE);
	});
});

// ---------------------------------------------------------------------------
// 3. Metric names
// ---------------------------------------------------------------------------

describe("Semantic Conventions: metric names", () => {
	for (const [side, createMetrics, duration, request, response] of [
		["server", createRpcServerMetrics, semconv.METRIC_RPC_SERVER_CALL_DURATION, semconv.METRIC_RPC_SERVER_REQUEST_SIZE, semconv.METRIC_RPC_SERVER_RESPONSE_SIZE],
		["client", createRpcClientMetrics, semconv.METRIC_RPC_CLIENT_CALL_DURATION, semconv.METRIC_RPC_CLIENT_REQUEST_SIZE, semconv.METRIC_RPC_CLIENT_RESPONSE_SIZE],
	] as const) {
		it(`maps each ${side} field to its own histogram with the specified unit`, () => {
			const created = new Map<Histogram, [string, string | undefined]>();
			const meter: Pick<Meter, "createHistogram"> = {
				createHistogram(name, options) {
					const instrument = { record() {} };
					created.set(instrument, [name, options?.unit]);
					return instrument;
				},
			};
			const metrics = createMetrics(meter as Meter);

			// A list of names alone would miss a swap of the request and response instruments.
			assert.strictEqual(created.size, 3);
			assert.deepStrictEqual(Object.keys(metrics).sort(), ["callDuration", "requestSize", "responseSize"]);
			assert.deepStrictEqual(created.get(metrics.callDuration), [duration, "s"]);
			assert.deepStrictEqual(created.get(metrics.requestSize), [request, "By"]);
			assert.deepStrictEqual(created.get(metrics.responseSize), [response, "By"]);
		});
	}
});

// ---------------------------------------------------------------------------
// 4. Attribute names
// ---------------------------------------------------------------------------

describe("Semantic Conventions: attribute names", () => {
	describe("RPC attributes", () => {
		const rpcAttributes = [
			{ constant: ATTR_RPC_SYSTEM_NAME, expected: semconv.ATTR_RPC_SYSTEM_NAME, name: "ATTR_RPC_SYSTEM_NAME" },
			{ constant: ATTR_RPC_METHOD, expected: semconv.ATTR_RPC_METHOD, name: "ATTR_RPC_METHOD" },
			{
				constant: ATTR_RPC_RESPONSE_STATUS_CODE,
				expected: semconv.ATTR_RPC_RESPONSE_STATUS_CODE,
				name: "ATTR_RPC_RESPONSE_STATUS_CODE",
			},
		];

		for (const { constant, expected, name } of rpcAttributes) {
			it(`${name} should equal '${expected}'`, () => {
				assert.strictEqual(constant, expected);
			});
		}
	});

	describe("error attributes", () => {
		it("ATTR_ERROR_TYPE should equal 'error.type'", () => {
			assert.strictEqual(ATTR_ERROR_TYPE, semconv.ATTR_ERROR_TYPE);
		});
	});

	describe("server attributes", () => {
		const serverAttributes = [
			{ constant: ATTR_SERVER_ADDRESS, expected: semconv.ATTR_SERVER_ADDRESS, name: "ATTR_SERVER_ADDRESS" },
			{ constant: ATTR_SERVER_PORT, expected: semconv.ATTR_SERVER_PORT, name: "ATTR_SERVER_PORT" },
		];

		for (const { constant, expected, name } of serverAttributes) {
			it(`${name} should equal '${expected}'`, () => {
				assert.strictEqual(constant, expected);
			});
		}
	});

	describe("network attributes", () => {
		const networkAttributes = [
			{
				constant: ATTR_NETWORK_PROTOCOL_NAME,
				expected: semconv.ATTR_NETWORK_PROTOCOL_NAME,
				name: "ATTR_NETWORK_PROTOCOL_NAME",
			},
			{
				constant: ATTR_NETWORK_TRANSPORT,
				expected: semconv.ATTR_NETWORK_TRANSPORT,
				name: "ATTR_NETWORK_TRANSPORT",
			},
			{
				constant: ATTR_NETWORK_PEER_ADDRESS,
				expected: semconv.ATTR_NETWORK_PEER_ADDRESS,
				name: "ATTR_NETWORK_PEER_ADDRESS",
			},
			{
				constant: ATTR_NETWORK_PEER_PORT,
				expected: semconv.ATTR_NETWORK_PEER_PORT,
				name: "ATTR_NETWORK_PEER_PORT",
			},
		];

		for (const { constant, expected, name } of networkAttributes) {
			it(`${name} should equal '${expected}'`, () => {
				assert.strictEqual(constant, expected);
			});
		}
	});

	describe("attribute namespace compliance", () => {
		// Every key the package exports inside a standard namespace has to exist in the
		// registry of that namespace. A prefix check on the same constants cannot fail
		// for a key that merely stays under the prefix; membership in the registry can.
		const stringsOf = (module: object): string[] => Object.values(module).filter((value): value is string => typeof value === "string");
		const registryKeys = new Set<string>(stringsOf(semconv));
		const exportedKeys = stringsOf(attributes);

		const namespaces = [
			{ prefix: "rpc.", known: [ATTR_RPC_SYSTEM_NAME, ATTR_RPC_METHOD, ATTR_RPC_RESPONSE_STATUS_CODE, RPC_MESSAGE_EVENT, ATTR_RPC_MESSAGE_TYPE] },
			{ prefix: "server.", known: [ATTR_SERVER_ADDRESS, ATTR_SERVER_PORT] },
			{ prefix: "network.", known: [ATTR_NETWORK_PROTOCOL_NAME, ATTR_NETWORK_TRANSPORT, ATTR_NETWORK_PEER_ADDRESS, ATTR_NETWORK_PEER_PORT] },
			{ prefix: "error.", known: [ATTR_ERROR_TYPE] },
		];

		for (const { prefix, known } of namespaces) {
			it(`every exported '${prefix}*' key exists in the semantic-conventions registry`, () => {
				const inNamespace = exportedKeys.filter((key) => key.startsWith(prefix));

				// The filter must see the constants it is meant to police.
				for (const key of known) {
					assert.ok(inNamespace.includes(key), `'${key}' should be among the exported '${prefix}*' keys`);
				}
				for (const key of inNamespace) {
					assert.ok(registryKeys.has(key), `'${key}' is not a key of the semantic-conventions registry`);
				}
			});
		}
	});
});
