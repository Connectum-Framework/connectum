import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { constants, createServer as createH2Server } from "node:http2";
import { type Server, Socket } from "node:net";
import { it } from "node:test";
import { Code, ConnectError, createClient, createRouterTransport } from "@connectrpc/connect";
import { createConnectTransport, createGrpcWebTransport, Http2SessionManager, universalRequestFromNodeRequest } from "@connectrpc/connect-node";
import { StreamingService } from "../../../testing/tests/fixtures/streaming/v1/streaming_pb.ts";
import { createCircuitBreakerInterceptor } from "../../src/circuit-breaker.ts";
import { createErrorHandlerInterceptor } from "../../src/errorHandler.ts";
import { createLoggerInterceptor } from "../../src/logger.ts";
import { createRetryInterceptor } from "../../src/retry.ts";

async function listen(server: Server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return `http://127.0.0.1:${address.port}`;
}

function observeFailures() {
    const codes: number[] = [];
    const logs: string[] = [];
    return {
        interceptors: [
            createLoggerInterceptor({ logger: (line) => logs.push(line) }),
            createErrorHandlerInterceptor({ onError: ({ code }) => codes.push(code) }),
        ],
        assertSingleFailure(code: Code) {
            assert.deepEqual(codes, [code]);
            assert.deepEqual(logs.filter((line) => line.includes("failed with")), [`RPC /streaming.v1.StreamingService/Echo failed with ${Code[code]}`]);
        },
    };
}

for (const code of ["EPIPE", "ECANCELED"]) {
    it(`${code} cancels the server request but makes the peer unavailable to the client`, async () => {
        const request = new IncomingMessage(new Socket());
        request.headers.host = "localhost";
        const { signal } = universalRequestFromNodeRequest(request, new ServerResponse(request), undefined, undefined);
        request.emit("error", Object.assign(new Error(code), { code }));
        assert.ok(signal.aborted && signal.reason instanceof ConnectError);
        assert.equal(signal.reason.code, Code.Canceled);
        request.socket.destroy();

        const observer = observeFailures();
        const routerTransport = createRouterTransport(
            (router) => router.service(StreamingService, { echo() { throw signal.reason; } }),
            { router: { interceptors: observer.interceptors } },
        );
        await assert.rejects(createClient(StreamingService, routerTransport).echo({}), { code: Code.Canceled });
        observer.assertSingleFailure(Code.Canceled);

        const transport = createConnectTransport({
            baseUrl: "http://localhost",
            httpVersion: "1.1",
            nodeOptions: {
                createConnection() {
                    const socket = new Socket();
                    process.nextTick(() => socket.destroy(Object.assign(new Error(code), { code })));
                    return socket;
                },
            },
        });
        await assert.rejects(createClient(StreamingService, transport).echo({}), { code: Code.Unavailable, rawMessage: code });
    });
}

for (const emptyFrame of [false, true]) {
    it(`gRPC-Web preserves trailers-only status and metadata (empty frame: ${emptyFrame})`, async () => {
        await using server = createServer((req, res) => {
            req.resume();
            const unary = req.url?.endsWith("/Echo");
            res.writeHead(200, {
                "content-type": "application/grpc-web+proto",
                "grpc-status": unary ? "7" : "0",
                "grpc-message": unary ? "access%20denied" : "",
                "x-trace": "proxy",
            });
            res.end(emptyFrame ? Buffer.from([0x80, 0, 0, 0, 0]) : undefined);
        });
        const baseUrl = await listen(server);
        const client = createClient(StreamingService, createGrpcWebTransport({ baseUrl, httpVersion: "1.1" }));
        await assert.rejects(client.echo({}), (err: unknown) => {
            assert.ok(err instanceof ConnectError);
            assert.equal(err.code, Code.PermissionDenied);
            assert.equal(err.rawMessage, "access denied");
            assert.equal(err.metadata.get("x-trace"), "proxy");
            return true;
        });
        assert.deepEqual(await Array.fromAsync(client.server({})), []);
    });
}

it("gRPC-Web distinguishes a complete message from a truncated trailer", async () => {
    await using server = createServer((req, res) => {
        req.resume();
        res.writeHead(200, { "content-type": "application/grpc-web+proto" });
        if (req.url?.endsWith("/Server")) {
            res.end(Buffer.from([0x80, 0, 0, 0, 2, 103]));
            return;
        }
        // Item.value = "ok", followed by a gRPC-Web status trailer.
        res.write(Buffer.from([0, 0, 0, 0, 4, 10, 2, 111, 107]));
        const trailer = Buffer.from("grpc-status: 0\r\n");
        res.write(Buffer.from([0x80, 0, 0, 0, trailer.length]));
        res.end(trailer);
    });
    const baseUrl = await listen(server);
    const client = createClient(StreamingService, createGrpcWebTransport({ baseUrl, httpVersion: "1.1" }));
    assert.deepEqual(await client.echo({}), { $typeName: "streaming.v1.Item", value: "ok", sequence: 0 });
    await assert.rejects(Array.fromAsync(client.server({})), { code: Code.Internal, rawMessage: "protocol error: incomplete envelope" });
});

it("preserves an application conflict without retrying the operation", async () => {
    let attempts = 0;
    await using server = createServer((req, res) => {
        req.resume();
        attempts++;
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "aborted", message: "write conflict" }));
    });
    const baseUrl = await listen(server);
    const client = createClient(StreamingService, createConnectTransport({ baseUrl, httpVersion: "1.1", interceptors: [createRetryInterceptor()] }));
    await assert.rejects(client.echo({}), { code: Code.Aborted, rawMessage: "write conflict" });
    assert.equal(attempts, 1);
});

it("does not replay the first message after an HTTP/1.1 stream disconnects", async () => {
    let calls = 0;
    const firstRead = Promise.withResolvers<void>();
    await using server = createServer((req, res) => {
        calls++;
        req.resume();
        res.writeHead(200, { "content-type": "application/connect+proto" });
        res.write(Buffer.alloc(5));
        void firstRead.promise.then(() => res.destroy());
    });
    const baseUrl = await listen(server);
    const transport = createConnectTransport({ baseUrl, httpVersion: "1.1", interceptors: [createRetryInterceptor()] });
    const stream = createClient(StreamingService, transport).server({}, { timeoutMs: 10000 })[Symbol.asyncIterator]();
    try {
        assert.equal((await stream.next()).done, false);
    } finally {
        firstRead.resolve();
    }
    await assert.rejects(stream.next(), { code: Code.Unavailable });
    assert.equal(calls, 1);
});

it("concurrent HTTP/2 cancellations do not retry an opened stream", async () => {
    let calls = 0;
    await using server = createH2Server((req, res) => {
        calls++;
        req.resume();
        if (req.url.endsWith("/Echo")) {
            req.once("end", () => res.stream.close(constants.NGHTTP2_CANCEL));
            return;
        }
        res.writeHead(200, { "content-type": "application/connect+proto" });
        // One complete empty protobuf message before the peer cancels the stream.
        res.write(Buffer.alloc(5), () => res.stream.close(constants.NGHTTP2_CANCEL));
    });
    const baseUrl = await listen(server);
    const sessionManager = new Http2SessionManager(baseUrl);
    try {
        const client = createClient(StreamingService, createConnectTransport({
            baseUrl, httpVersion: "2", sessionManager, interceptors: [createRetryInterceptor({ maxRetries: 1 })],
        }));
        const stream = client.server({})[Symbol.asyncIterator]();
        await Promise.all([
            assert.rejects(client.echo({}), { code: Code.Canceled }),
            (async () => {
                const first = await stream.next();
                assert.equal(first.done, false);
                assert.equal(first.value.value, "");
                await assert.rejects(stream.next(), { code: Code.Canceled });
            })(),
        ]);
        assert.equal(calls, 2);
    } finally {
        sessionManager.abort();
    }
});

for (const [retry, expected] of [["off", 1], ["legacy", 2], ["idempotentOnly", 1]] as const) {
    it(`lost response after processing a unary request (retry: ${retry})`, async (t) => {
        let processed = 0;
        await using server = createServer((req) => {
            req.on("end", () => {
                processed++;
                req.socket.destroy();
            });
            req.resume();
        });
        const baseUrl = await listen(server);
        const observer = observeFailures();
        const { interceptors } = observer;
        if (retry !== "off") {
            interceptors.push(createCircuitBreakerInterceptor({ threshold: 1 }), createRetryInterceptor({
                maxRetries: 1,
                initialDelay: 1,
                ...(retry === "idempotentOnly" ? { idempotentOnly: true } : {}),
            }));
        }
        const client = createClient(StreamingService, createConnectTransport({ baseUrl, httpVersion: "1.1", interceptors }));
        await assert.rejects(client.echo({ value: "write" }), (err: unknown) => {
            assert.ok(err instanceof ConnectError);
            t.diagnostic(`code=${Code[err.code]}, processed=${processed}`);
            assert.equal(err.code, Code.Unavailable);
            return true;
        });
        observer.assertSingleFailure(Code.Unavailable);
        if (retry !== "off") await assert.rejects(client.echo({}), /Circuit breaker is open/);
        assert.equal(processed, expected);
    });
}
