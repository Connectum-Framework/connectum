/**
 * Unit tests for explainTopicName().
 *
 * The resolved topic of an event handler and whether the event option or the input
 * message name supplied it. Built with the same fake descriptors as the resolution tests.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DescMethod } from "@bufbuild/protobuf";
import { create, setExtension } from "@bufbuild/protobuf";
import { MethodOptionsSchema } from "@bufbuild/protobuf/wkt";
import { EventOptionsSchema, event } from "#gen/connectum/events/v1/options_pb.js";
import { explainTopicName, resolveTopicName } from "../../src/topic.ts";

/** A method without the event option. */
function methodWithoutOption(inputTypeName: string): DescMethod {
    return {
        kind: "rpc",
        name: "HandleEvent",
        localName: "handleEvent",
        input: { typeName: inputTypeName },
        output: { typeName: "google.protobuf.Empty" },
        proto: { options: undefined },
    } as unknown as DescMethod;
}

/** A method with the event option, whose topic is `topic`. */
function methodWithOption(inputTypeName: string, topic: string): DescMethod {
    const options = create(MethodOptionsSchema);
    setExtension(options, event, create(EventOptionsSchema, { topic }));

    return {
        kind: "rpc",
        name: "HandleEvent",
        localName: "handleEvent",
        input: { typeName: inputTypeName },
        output: { typeName: "google.protobuf.Empty" },
        proto: { options },
    } as unknown as DescMethod;
}

/** A method with the event option present and no topic field. */
function methodWithEmptyOption(inputTypeName: string): DescMethod {
    const options = create(MethodOptionsSchema);
    setExtension(options, event, create(EventOptionsSchema));

    return {
        kind: "rpc",
        name: "HandleEvent",
        localName: "handleEvent",
        input: { typeName: inputTypeName },
        output: { typeName: "google.protobuf.Empty" },
        proto: { options },
    } as unknown as DescMethod;
}

describe("explainTopicName()", () => {
    it("should report the topic as coming from the option when the option names one", () => {
        const explained = explainTopicName(methodWithOption("order.v1.OrderCreated", "orders.placed"));

        assert.deepStrictEqual(explained, { topic: "orders.placed", origin: "option" });
    });

    it("should report the topic as coming from the message name when there is no option", () => {
        const explained = explainTopicName(methodWithoutOption("order.v1.OrderCreated"));

        assert.deepStrictEqual(explained, { topic: "order.v1.OrderCreated", origin: "message" });
    });

    it("should report the message name when the option is present without a topic", () => {
        const explained = explainTopicName(methodWithEmptyOption("payment.v1.PaymentProcessed"));

        assert.deepStrictEqual(explained, { topic: "payment.v1.PaymentProcessed", origin: "message" });
    });

    // An empty string is a set value in proto2, but it does not name a topic: the resolved
    // value falls back to the message name, and the origin follows the value.
    it("should report the message name when the option sets an empty topic", () => {
        const explained = explainTopicName(methodWithOption("payment.v1.PaymentProcessed", ""));

        assert.deepStrictEqual(explained, { topic: "payment.v1.PaymentProcessed", origin: "message" });
    });

    it("should return the same topic as resolveTopicName", () => {
        for (const method of [
            methodWithOption("order.v1.OrderCreated", "orders.placed"),
            methodWithoutOption("order.v1.OrderCreated"),
            methodWithEmptyOption("payment.v1.PaymentProcessed"),
            methodWithOption("payment.v1.PaymentProcessed", ""),
        ]) {
            assert.strictEqual(explainTopicName(method).topic, resolveTopicName(method));
        }
    });
});
