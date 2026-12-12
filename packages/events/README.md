# @connectum/events

This README documents `@connectum/events` 1.3 and later.

Proto-first event publishing and subscription with middleware, a memory adapter,
and pluggable broker adapters.

## Install

```bash
pnpm add @connectum/events
```

The package requires Node.js `>=22.13.0`. Peer dependencies are
`@connectum/core`, `@bufbuild/protobuf` `^2.16.0`, and
`@connectrpc/connect` `^2.2.0`. Use a broker adapter for persistent delivery;
the memory adapter is for tests and local development. See
[peer dependency guidance](https://connectum.dev/en/migration/peer-dependencies)
and [adapter selection](https://connectum.dev/en/guide/events/adapters).

## Shutdown

`stop()` stops intake and starts native unsubscribe while handlers drain.
`drainTimeout` signals cancellation. Without `drainAbortGrace` the bus waits
until those handlers settle. With it, the bus skips the subscription wait
if handlers remain at expiry. Publishes and native disconnect can extend
shutdown. Measure the complete shutdown under load before setting a process limit.

Requires @connectum/events 1.4.0

Pass `onStopped` to `createEventBus` or `createBroadcastSubscribers` to receive
`{ durationMs, abandonedHandlers, abandonedPublishes }` per successful bus shutdown.
The duration includes disconnect. Ordinary publishes count only with a positive
`drainPublishTimeout`. Handle a failed disconnect through the rejection of `stop()`.

## Start here

Prerequisite: start from the public
[`examples/with-events-dlq`](https://github.com/Connectum-Framework/examples/tree/main/with-events-dlq)
project. Run `pnpm install` and `pnpm buf:generate` to generate its
`InventoryReservedSchema`. Save the snippet as `src/publish-example.ts` and run
`node src/publish-example.ts` on Node.js `>=25.2.0`. This snippet uses memory
delivery, so it does not require the example's NATS broker. See the
[events getting started guide](https://connectum.dev/en/guide/events/getting-started)
to register handlers and choose a persistent adapter.

```typescript
import { createEventBus, MemoryAdapter } from '@connectum/events';
import { InventoryReservedSchema, OrderEventHandlers } from '#gen/orders/v1/orders_pb.ts';

const bus = createEventBus({
  adapter: MemoryAdapter(),
  routes: [(events) => events.service(OrderEventHandlers, {
    async onInventoryReserved(event) {
      console.log(`Reserved ${event.quantity} ${event.product} for ${event.orderId}`);
    },
  })],
});

await bus.start();
await bus.publish(InventoryReservedSchema, {
  orderId: 'order-1', product: 'book', quantity: 1,
});
await bus.stop();
```

## Constraints

- `MemoryAdapter` does not persist messages and does not provide consumer groups.
- Broker adapters can redeliver messages when a handler does not settle them;
  actual retention and redelivery depend on the broker configuration. Handlers
  should be idempotent and complete side effects before settlement. EventBus
  automatically acknowledges successful handlers; use `ack()` only when manual
  settlement is needed.
- A delivery whose event type matches no route is acknowledged and dropped:
  no handler or middleware runs, and it is neither nacked, requeued nor copied
  to the DLQ. This happens, for example, on an AMQP fanout exchange, or on a
  headers exchange whose queue has no operator-declared bindings: such a queue
  receives every message whatever the subscription pattern. A headers queue with
  declared `x-match` bindings receives only messages whose headers match them.
- Install the adapter for your broker separately: `@connectum/events-nats`,
  `@connectum/events-kafka`, `@connectum/events-redis`, or
  `@connectum/events-amqp`.

## Dependency injection and testing

**Primary pattern: inject an `EventAdapter` instance.** Construct the adapter at
your composition root and pass it in; a test swaps it for a double without
touching the wiring:

```typescript
// Composition root (production):
const adapter = NatsAdapter({ servers: process.env.NATS_URL! });
const bus = createEventBus({ adapter, routes: [eventRoutes] });
```

```typescript
// Test: the same wiring, a different instance.
const bus = createEventBus({ adapter: MemoryAdapter(), routes: [eventRoutes] });
```

**Secondary pattern: `EventAdapterFactory`** (`() => EventAdapter`, exported
since 1.3.0): a zero-argument factory for the places where each consumer needs
its own broker connection; `createBroadcastSubscribers` invokes it once per
reactor. Prefer the instance elsewhere: a test double with its own configuration
does not fit a zero-argument factory signature without a wrapper closure.

**Test doubles:**

- `MemoryAdapter` (exported here) is in-process pub/sub for the generic happy
  path: routing, handlers, middleware, DLQ flows.
- Broker-specific failure semantics (the typed AMQP error taxonomy, recovery and
  lifecycle behavior) cannot be modeled generically. Use the programmable
  `FakeAmqpAdapter` from the `@connectum/events-amqp/testing` subpath (since
  1.3.0; see its
  [API reference](https://connectum.dev/en/api/@connectum/events-amqp/testing/)).
- For real-broker integration semantics, see each adapter package's testing
  notes.

## Learn and reference

- [Package overview](https://connectum.dev/en/packages/events)
- [Events guide](https://connectum.dev/en/guide/events)
- [Middleware guide](https://connectum.dev/en/guide/events/middleware)
- [API reference](https://connectum.dev/en/api/@connectum/events/)

## License

Apache-2.0
