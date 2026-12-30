import { once } from "node:events";
import { connect, type Socket, createServer as tcpServer } from "node:net";
import { create } from "@bufbuild/protobuf";
import { contentTypeRegExp as grpc } from "@connectrpc/connect/protocol-grpc";
import { contentTypeRegExp as grpcWeb } from "@connectrpc/connect/protocol-grpc-web";
import { createServer, defineService, type NodeRequest, type NodeResponse, type Server } from "@connectum/core";
import { EchoResponseSchema, EchoService } from "../../packages/core/tests/fixtures/echo/v1/echo_pb.ts";
import { maxBytes, maxSegments, serveCalculator } from "./capnp.ts";

const host = "127.0.0.1";
export const protocols = ["connect", "grpc", "grpc-web", "capnp"] as const;
type Protocol = (typeof protocols)[number];

export function parseProtocols(input: string): Protocol[] {
    const names = input.split(",").map((name) => name.trim());
    if (new Set(names).size !== names.length) throw new Error("Duplicate protocol");
    return names.map((name) => {
        const match = protocols.find((p) => p === name);
        if (!match) throw new Error(`Invalid protocol: ${name}`);
        return match;
    });
}

// One HTTP/2 session can carry multiple RPC protocols. Check each request
// before Connect-ES chooses the handler, including its unknown-method fallback.
function restrict(server: Server, enabled: Set<Protocol>) {
    const http = server.transport;
    if (!http) throw new Error("HTTP server did not start");
    const handlers = http.listeners("request");
    const handler = handlers[0];
    if (handlers.length !== 1 || !handler) throw new Error("Expected one HTTP request listener");
    http.removeListener("request", handler);
    http.on("request", (req: NodeRequest, res: NodeResponse) => {
        const type = req.headers["content-type"] ?? "";
        const name = req.method === "GET" ? "connect" : grpc.test(type) ? "grpc" : grpcWeb.test(type) ? "grpc-web" : "connect";
        if (!enabled.has(name) || (name === "grpc" && req.httpVersionMajor !== 2)) {
            res.statusCode = 415;
            res.end("RPC protocol disabled");
            req.resume();
            return;
        }
        handler.call(http, req, res);
    });
}

export async function startLab(options: { protocols: readonly string[]; port?: number; onError?: (error: unknown) => void }) {
    if (options.protocols.some((item) => item.includes(","))) throw new Error("Invalid protocol");
    const enabled = new Set(parseProtocols(options.protocols.join(",")));
    const workers: Server[] = [];
    const sockets = new Set<Socket>();
    let calls = 0;
    const echo = (input: { message: string }) => {
        calls++;
        return create(EchoResponseSchema, { message: input.message, timestamp: BigInt(Date.now()) });
    };
    const service = defineService(EchoService, { echo, secureEcho: echo, rateLimitedEcho: echo }, { readMaxBytes: maxBytes });
    async function httpPort(allowHTTP1: boolean) {
        const server = createServer({ host, port: 0, allowHTTP1, services: [service], readMaxBytes: maxBytes, shutdown: { autoShutdown: false } });
        await server.start();
        workers.push(server);
        restrict(server, enabled);
        return server.address?.port;
    }
    const report = options.onError ?? console.error;
    function track(socket: Socket) {
        sockets.add(socket);
        socket.on("error", report);
        socket.once("close", () => sockets.delete(socket));
        socket.setTimeout(30000, () => socket.destroy());
    }
    let h1: number | undefined;
    let h2: number | undefined;
    const listener = tcpServer((socket) => {
        track(socket);
        const timer = setTimeout(() => socket.destroy(), 2000);
        socket.once("close", () => clearTimeout(timer));
        function classify() {
            const prefix: Buffer | null = socket.read(4);
            if (!prefix) return;
            if (prefix.length !== 4) {
                socket.destroy();
                return;
            }
            clearTimeout(timer);
            socket.off("readable", classify);
            socket.unshift(prefix);
            if (prefix.readUInt32LE() < maxSegments && enabled.has("capnp")) {
                serveCalculator(socket, report);
                return;
            }
            const tag = prefix.toString("latin1");
            const port = tag === "PRI " ? h2 : tag === "POST" || tag === "GET " ? h1 : undefined;
            if (!port) {
                socket.destroy();
                return;
            }
            const upstream = connect({ host, port });
            track(upstream);
            socket.once("close", () => upstream.destroy());
            upstream.once("close", () => socket.destroy());
            socket.pipe(upstream).pipe(socket);
        }
        socket.on("readable", classify);
    });
    let stopping: Promise<void> | undefined;
    async function shutdown() {
        const closed = listener.listening ? new Promise<void>((resolve) => listener.close(() => resolve())) : Promise.resolve();
        for (const socket of sockets) socket.destroy();
        await Promise.all([closed, ...workers.map((server) => server.stop())]);
    }
    try {
        if (enabled.has("connect") || enabled.has("grpc-web")) h1 = await httpPort(true);
        if (h1 || enabled.has("grpc")) h2 = await httpPort(false);
        listener.listen({ host, port: options.port ?? 0 });
        await once(listener, "listening");
        const address = listener.address();
        if (!address || typeof address === "string") throw new Error("Expected TCP address");
        return {
            port: address.port,
            get calls() {
                return calls;
            },
            stop: () => {
                stopping ??= shutdown();
                return stopping;
            },
        };
    } catch (error) {
        await shutdown();
        throw error;
    }
}
