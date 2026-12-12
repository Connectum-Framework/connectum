/**
 * Handling for a value a synchronous hook returns.
 *
 * A claim mapper and `acceptToken` are synchronous by design: they run inside authentication, and
 * a promise cannot stand in for a claim value or a decision. The caller refuses one by its shape,
 * but the refusal never reads the promise, so a rejected one would surface as an unhandled
 * rejection and, under Node's default policy, can end the process instead of failing one call.
 *
 * @module thenable
 */

/**
 * Attach a no-op rejection handler to `value` when it is a thenable, so refusing it does not leave
 * its rejection unhandled. The caller still refuses the value; nothing is awaited or accepted.
 *
 * @returns Whether the result exposes a callable or unreadable `then` property
 * @param value - A result of a hook that is required to be synchronous
 */
export function discardThenableRejection(value: unknown): boolean {
    let then: unknown;
    try {
        then = (value as { then?: unknown } | null | undefined)?.then;
    } catch {
        // A `then` getter that throws is already a refusal of the value on its own.
        return true;
    }
    if (typeof then !== "function") {
        return false;
    }
    // `Promise.resolve` returns a native promise as it is and adopts any other thenable, so the
    // handler reaches the original rejection in both cases. The rejection is expected and carries
    // nothing the caller can use.
    void Promise.resolve(value).catch((): void => undefined);
    return true;
}
