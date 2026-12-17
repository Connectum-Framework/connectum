/**
 * Topic resolution on a contract loaded from a FileDescriptorSet.
 *
 * A contract reaches a tool as a FileDescriptorSet (a file, or bytes from gRPC reflection),
 * and its descriptors then come from a registry built by `createFileRegistry`, not from
 * generated code. The event option in such a set is an unknown field of `MethodOptions`, so
 * the two ways of loading the same contract could in principle disagree. These tests hold one
 * contract, loaded both ways, against the topic readers: the same topic and the same origin
 * for every handler.
 *
 * The expected values are read from the fixture at
 * `tests/fixtures/contract/proto/contract/v1/events.proto`, not from what the reader returns.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFileRegistry, type FileRegistry, fromBinary } from "@bufbuild/protobuf";
import { FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { explainTopicName, resolveTopicName, type TopicOrigin } from "../../src/topic.ts";
import { OrderEvents } from "../fixtures/contract/pb/contract/v1/events_pb.ts";
import { buildContractFileDescriptorSet } from "../helpers/file-descriptor-set.ts";

let cachedRegistry: FileRegistry | undefined;

/** The contract from a registry built out of its FileDescriptorSet. */
function loadedService() {
    const registry = (cachedRegistry ??= createFileRegistry(fromBinary(FileDescriptorSetSchema, buildContractFileDescriptorSet())));
    const service = registry.getService(OrderEvents.typeName);
    assert.ok(service !== undefined, `${OrderEvents.typeName} is missing from the descriptor set`);
    return service;
}

/** Every handler of the fixture, on the generated and on the loaded side. */
function handlerPairs() {
    const loaded = loadedService();
    return OrderEvents.methods.map((method) => {
        const loadedMethod = loaded.method[method.localName];
        assert.ok(loadedMethod !== undefined, `${method.name} is missing from the descriptor set`);
        return { key: method.name, generated: method, loaded: loadedMethod };
    });
}

/**
 * Where the topic of every handler comes from, read from the fixture:
 * `OnOrderPlaced` names one, the others do not.
 */
const expectedOrigins: Record<string, TopicOrigin> = {
    OnOrderPlaced: "option",
    OnOrderCancelled: "message",
    OnPaymentProcessed: "message",
    OnRefundIssued: "message",
};

describe("resolveTopicName() on a contract loaded from a FileDescriptorSet", () => {
    it("should return the same topic for every handler as the generated descriptors", () => {
        for (const { key, generated, loaded } of handlerPairs()) {
            assert.strictEqual(loaded.name, generated.name);
            assert.strictEqual(resolveTopicName(loaded), resolveTopicName(generated), `${key} resolves a different topic when loaded from a FileDescriptorSet`);
        }
    });

    it("should explain the same topic and the same origin for every handler", () => {
        for (const { key, generated, loaded } of handlerPairs()) {
            assert.deepStrictEqual(explainTopicName(loaded), explainTopicName(generated), `${key} is explained differently when loaded from a FileDescriptorSet`);
        }
    });

    // The comparison can only show that the two ways agree. This holds the fixture to what
    // it is for: a topic from the option, from the message name, and from the message name
    // when the option is present without a topic.
    it("should have a case for every way a topic can be resolved", () => {
        const expected: Record<string, string> = {
            OnOrderPlaced: "orders.placed",
            OnOrderCancelled: "contract.events.v1.OrderCancelled",
            OnPaymentProcessed: "contract.events.v1.PaymentProcessed",
            OnRefundIssued: "contract.events.v1.RefundIssued",
        };
        const pairs = handlerPairs();

        for (const [key, topic] of Object.entries(expected)) {
            const pair = pairs.find((candidate) => candidate.key === key);
            assert.ok(pair !== undefined, `${key} is missing from the fixture`);
            assert.strictEqual(resolveTopicName(pair.generated), topic, `${key} (generated)`);
            assert.strictEqual(resolveTopicName(pair.loaded), topic, `${key} (loaded)`);
        }

        for (const pair of pairs) {
            assert.ok(pair.key in expected, `${pair.key} has no expected topic; extend the fixture table`);
        }
    });

    it("should report the origin of every handler from the fixture on both sides", () => {
        for (const { key, generated, loaded } of handlerPairs()) {
            assert.ok(key in expectedOrigins, `${key} has no expected origin; extend the fixture table`);
            assert.deepStrictEqual(explainTopicName(generated).origin, expectedOrigins[key], `${key} (generated)`);
            assert.deepStrictEqual(explainTopicName(loaded).origin, expectedOrigins[key], `${key} (loaded)`);
        }
    });
});
