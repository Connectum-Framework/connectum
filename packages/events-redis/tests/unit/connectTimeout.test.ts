import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { describe, it, mock } from "node:test";
import { setImmediate } from "node:timers/promises";
import { RedisAdapter } from "../../src/RedisAdapter.ts";

/** A TCP server that accepts connections and never answers, like a firewall that swallows the handshake or a wedged proxy. */
async function startSilentServer() {
    const sockets = new Set<net.Socket>();
    let accepted = 0;
    const server = net.createServer((socket) => {
        accepted += 1;
        sockets.add(socket);
        socket.on("error", () => undefined);
        socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        port: (server.address() as net.AddressInfo).port,
        accepted: () => accepted,
        nextConnection: () => once(server, "connection", { signal: AbortSignal.timeout(10000) }),
        close: async () => {
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

// Bun's TCP implementation needs native timer handles with unref(). Only the
// ready deadline is scheduled synchronously, before ioredis gets its socket.
function connectWithControlledDeadline(adapter: ReturnType<typeof RedisAdapter>) {
    const { setTimeout, clearTimeout } = globalThis;
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        return adapter.connect();
    } finally {
        globalThis.setTimeout = setTimeout;
        globalThis.clearTimeout = clearTimeout;
    }
}

describe("RedisAdapter connect timeout", () => {
    it("waits until the ready deadline on each fresh TCP connection", async () => {
        const silent = await startSilentServer();
        const timeout = 300;
        const adapter = RedisAdapter({ url: `redis://127.0.0.1:${silent.port}`, redisOptions: { connectTimeout: timeout } });
        try {
            for (let attempt = 1; attempt <= 2; attempt += 1) {
                const accepted = silent.nextConnection();
                let settled = false;
                const result = connectWithControlledDeadline(adapter).finally(() => {
                    settled = true;
                });
                await Promise.race([accepted, result]);
                assert.equal(silent.accepted(), attempt);
                mock.timers.tick(timeout - 1);
                await setImmediate();
                assert.equal(settled, false);
                mock.timers.tick(1);
                await setImmediate();
                assert.equal(settled, true);
                await assert.rejects(result, { message: "RedisAdapter: connection not ready within 300 ms (redisOptions.connectTimeout)" });
                mock.timers.reset();
            }
        } finally {
            mock.timers.reset();
            try {
                await adapter.disconnect();
            } finally {
                await silent.close();
            }
        }
    });
});
