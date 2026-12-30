import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { type ClientHttp2Session, connect as http2 } from "node:http2";
import { connect } from "node:net";
import { test } from "node:test";
import { promisify } from "node:util";
import { createClient } from "@connectrpc/connect";
import { createConnectTransport, createGrpcTransport, createGrpcWebTransport } from "@connectrpc/connect-node";
import { EchoService } from "../../packages/core/tests/fixtures/echo/v1/echo_pb.ts";
import { frames, maxBytes, maxSegments } from "./capnp.ts";
import { protocols, startLab } from "./server.ts";

const host = "127.0.0.1";
const url = (port: number) => `http://${host}:${port}`;
async function calculator(port: number) {
    const { stdout, stderr } = await promisify(execFile)("./gen/client", [`${host}:${port}`], { timeout: 10000 });
    assert.equal(stderr, "");
    assert.equal(
        stdout,
        `Evaluating a literal... PASS
Using add and subtract... PASS
Pipelining eval() calls... PASS
Defining functions... PASS
Using a callback... PASS
`,
    );
}

async function echo(port: number, mode: string) {
    const baseUrl = url(port);
    const transport =
        mode === "grpc"
            ? createGrpcTransport({ baseUrl })
            : mode === "grpc-web"
              ? createGrpcWebTransport({ baseUrl, httpVersion: "1.1" })
              : createConnectTransport({ baseUrl, httpVersion: mode === "h2" ? "2" : "1.1" });
    const result = await createClient(EchoService, transport).echo({ message: mode }, { timeoutMs: 5000 });
    assert.equal(result.message, mode);
    assert.equal(result.$typeName, "echo.v1.EchoResponse");
    assert.ok(result.timestamp > 0n);
}
test("one port serves concurrent RPC clients", async (t) => {
    const errors: unknown[] = [];
    const lab = await startLab({ protocols, onError: (e) => errors.push(e) });
    t.after(() => lab.stop());
    await Promise.all([calculator(lab.port), ...["connect", "h2", "grpc", "grpc-web"].map((mode) => echo(lab.port, mode))]);
    assert.equal(lab.calls, 4);
    assert.deepEqual(errors, []);
});

async function request(session: ClientHttp2Session, type: string) {
    const req = session.request({ ":method": "POST", ":path": "/echo.v1.EchoService/Echo", "content-type": type });
    const response = once(req, "response");
    req.end('{"message":"hello"}');
    let body = "";
    for await (const part of req) body += part;
    return { status: (await response)[0][":status"], body };
}
test("each stream on a shared h2c session checks the allowed protocols", async (t) => {
    const lab = await startLab({ protocols: ["connect"] });
    t.after(() => lab.stop());
    const session = http2(url(lab.port));
    try {
        for (const type of ["application/grpc", "application/grpc-web+proto"]) {
            assert.deepEqual(await request(session, type), { status: 415, body: "RPC protocol disabled" });
        }
        const { status, body } = await request(session, "application/json");
        assert.equal(status, 200);
        const value = JSON.parse(body);
        assert.match(value.timestamp, /^[1-9]\d*$/);
        assert.deepEqual(value, { message: "hello", timestamp: value.timestamp });
        assert.equal(lab.calls, 1);
    } finally {
        session.destroy();
    }
});

async function closed(port: number, data: Buffer) {
    const socket = connect({ host, port });
    socket.setTimeout(3000, () => socket.destroy(new Error("Expected peer to close")));
    const close = once(socket, "close");
    socket.write(data);
    socket.resume();
    await close;
}
test("different instances isolate native and HTTP protocols", async (t) => {
    const native = await startLab({ protocols: ["capnp"] });
    t.after(() => native.stop());
    const rpc = await startLab({ protocols: ["grpc"] });
    t.after(() => rpc.stop());
    await closed(native.port, Buffer.from("POST"));
    await closed(native.port, Buffer.from("PRI "));
    await closed(rpc.port, Buffer.alloc(4));
    await closed(rpc.port, Buffer.from("JUNK"));
    const session = http2(url(rpc.port));
    try {
        assert.deepEqual(await request(session, "application/json"), { status: 415, body: "RPC protocol disabled" });
    } finally {
        session.destroy();
    }
    await Promise.all([calculator(native.port), echo(rpc.port, "grpc")]);
    assert.equal(rpc.calls, 1);
    assert.equal(native.calls, 0);
});
test("reject invalid settings and recover from a port conflict", async (t) => {
    for (const list of [[], [""], ["unknown"], ["grpc", "grpc"], ["grpc,connect"]]) {
        await assert.rejects(startLab({ protocols: list }), /Invalid protocol|Duplicate protocol/);
    }
    const lab = await startLab({ protocols });
    t.after(() => lab.stop());
    const port = lab.port;
    await assert.rejects(startLab({ protocols, port }), { code: "EADDRINUSE" });
    const socket = connect({ port, host });
    await once(socket, "connect");
    socket.write("P");
    // Closing a socket with unread data can send RST instead of FIN.
    const close = new Promise<void>((resolve, reject) => {
        socket.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "ECONNRESET") reject(error);
        });
        socket.once("close", () => resolve());
    });
    await Promise.all([lab.stop(), lab.stop(), close]);
    const next = await startLab({ protocols: ["connect"], port });
    t.after(() => next.stop());
    await echo(port, "connect");
});

async function decode(...chunks: Buffer[]) {
    return Array.fromAsync(
        frames(
            (async function* () {
                yield* chunks;
            })(),
        ),
    );
}
test("unpacked segment tables survive fragmentation and coalescing", async () => {
    const frame = Buffer.alloc(32);
    frame.writeUInt32LE(1);
    frame.writeUInt32LE(1, 4);
    frame.writeUInt32LE(1, 8);
    for (let i = 1; i < frame.length; i++) {
        assert.deepEqual(await decode(frame.subarray(0, i), Buffer.concat([frame.subarray(i), frame])), [frame, frame]);
    }
    await assert.rejects(decode(frame.subarray(0, 31)), /Truncated/);
    await assert.rejects(decode(Buffer.alloc(8)), /Invalid frame/);
    frame.writeUInt32LE(maxSegments);
    await assert.rejects(decode(frame), /Too many/);
    const limit = Buffer.alloc(maxBytes);
    limit.writeUInt32LE(maxBytes / 8 - 1, 4);
    assert.deepEqual(await decode(limit), [limit]);
    limit.writeUInt32LE(maxBytes / 8, 4);
    await assert.rejects(decode(limit), /Invalid frame/);
});
