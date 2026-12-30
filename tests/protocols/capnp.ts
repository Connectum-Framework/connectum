import type { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import { Conn, Interface, Message, type Transport, utils } from "capnp-es";
import { Message as RpcMessage } from "capnp-es/capnp/rpc";
import { calculator } from "./calculator.ts";
import { Calculator } from "./gen/calculator.js";

// Local experiment bounds, including the unpacked stream header.
export const maxSegments = 64;
export const maxBytes = 1024 * 1024;

export async function* frames(input: AsyncIterable<Buffer>) {
    let buffer: Buffer = Buffer.alloc(0);
    for await (const chunk of input) {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        while (buffer.length >= 4) {
            const segments = buffer.readUInt32LE(0) + 1;
            if (segments > maxSegments) throw new RangeError("Too many segments");
            const header = Math.ceil((segments + 1) / 2) * 8;
            if (buffer.length < header) break;
            let size = header;
            for (let i = 1; i <= segments; i++) size += buffer.readUInt32LE(i * 4) * 8;
            if (size > maxBytes || size === header) throw new RangeError("Invalid frame size");
            if (buffer.length < size) break;
            yield buffer.subarray(0, size);
            buffer = buffer.subarray(size);
        }
    }
    if (buffer.length) throw new Error("Truncated frame");
}

// capnp-es 0.0.17 registers the capability but leaves the bootstrap pointer null.
class CalculatorConnection extends Conn {
    override handleBootstrapMessage(message: RpcMessage) {
        const id = message.bootstrap.questionId;
        if (!this.main) return super.handleBootstrapMessage(message);
        const answer = this.insertAnswer(id);
        if (!answer) return this.sendReturnException(id, new Error("Duplicate bootstrap question"));
        const root = new Message();
        const pointer = new Interface(root.getSegment(0), 0);
        utils.setInterfacePointer(root.addCap(this.main), pointer);
        answer.fulfill(pointer);
    }
}

export function serveCalculator(socket: Socket, onError: (error: unknown) => void) {
    const input = frames(socket);
    const transport: Transport = {
        async recvMessage() {
            // Give pending local results a turn between coalesced RPC messages.
            await setImmediate();
            const next = await input.next();
            if (next.done) throw new Error("End of stream");
            return new Message(Uint8Array.from(next.value).buffer, false).getRoot(RpcMessage);
        },
        sendMessage(msg) {
            const output = new Message();
            output.setRoot(msg);
            // Lazy expressions can call client-owned functions after evaluate returns.
            // Retain parameter capabilities for this short-lived connection.
            if (msg.which() === RpcMessage.RETURN) output.getRoot(RpcMessage).return.releaseParamCaps = false;
            const bytes = Buffer.from(output.toArrayBuffer());
            if (bytes.length + socket.writableLength > maxBytes) {
                socket.destroy(new RangeError("Write queue limit exceeded"));
                return;
            }
            socket.write(bytes);
        },
        close() {
            socket.destroy();
        },
    };
    const conn = new CalculatorConnection(transport);
    conn.onError = (error) => {
        if (!socket.destroyed && !socket.readableEnded) onError(error);
        socket.destroy();
    };
    conn.initMain(Calculator, calculator());
}
