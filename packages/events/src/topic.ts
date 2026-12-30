/**
 * Topic name resolution from proto method descriptors.
 *
 * Resolves the event topic for a method by checking the custom
 * `(event).topic` proto option, falling back to the input
 * message's typeName.
 *
 * @module topic
 */

import type { DescMethod } from "@bufbuild/protobuf";
import { getOption, hasOption } from "@bufbuild/protobuf";
import { event } from "#gen/connectum/events/v1/options_pb.js";

/**
 * Where a resolved topic comes from.
 *
 * `"option"` - the event option names the topic; `"message"` - the input message's
 * type name is used, because the option is absent or names no topic.
 */
export type TopicOrigin = "option" | "message";

/**
 * Resolved topic of an event handler method and where it comes from.
 *
 * Result of {@link explainTopicName}.
 */
export interface ExplainedTopicName {
    /** The topic the handler subscribes to, the same value {@link resolveTopicName} returns. */
    readonly topic: string;
    /** Whether the topic was named by the event option or taken from the input message name. */
    readonly origin: TopicOrigin;
}

/**
 * Resolve the topic name for an event handler method.
 *
 * Priority:
 * 1. Custom option: `option (connectum.events.v1.event).topic = "custom"`
 * 2. Default: `method.input.typeName` (e.g., "mypackage.UserCreated")
 *
 * @param method - The protobuf method descriptor
 * @returns The topic name
 */
export function resolveTopicName(method: DescMethod): string {
    return explainTopicName(method).topic;
}

/**
 * Resolve the topic name for an event handler method and report where it comes from.
 *
 * An event option whose `topic` is empty does not name a topic, so it counts as the
 * message name - the same rule the resolved value follows. The same computation backs
 * {@link resolveTopicName}, which returns its `topic` part.
 *
 * @param method - The protobuf method descriptor
 * @returns The topic name and whether the event option or the input message name supplied it
 */
export function explainTopicName(method: DescMethod): ExplainedTopicName {
    if (hasOption(method, event)) {
        const opts = getOption(method, event);
        if (opts.topic !== "") {
            return { topic: opts.topic, origin: "option" };
        }
    }
    return { topic: method.input.typeName, origin: "message" };
}
