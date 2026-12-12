import assert from "node:assert/strict";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { defineService } from "@connectum/core";
import { createRetryInterceptor } from "@connectum/interceptors";
import { transportParityTest } from "../../src/transportParityTest.ts";
import { EchoService } from "../fixtures/echo/v1/echo_pb.ts";

for (const idempotentOnly of [undefined, true, false]) {
    let calls = 0;
    function fail(): never {
        calls++;
        throw new ConnectError("reply lost", Code.Unavailable);
    }
    const service = defineService(EchoService, { echo: fail, secureEcho: fail, rateLimitedEcho: fail });

    transportParityTest(`unmarked method with idempotentOnly=${idempotentOnly}`, {
        services: [service],
        clientInterceptors: [createRetryInterceptor({ ...(idempotentOnly === undefined ? {} : { idempotentOnly }), maxRetries: 1, initialDelay: 1 })],
        scenario: async ({ transport }) => {
            calls = 0;
            const client = createClient(EchoService, transport);
            try {
                await client.echo({ message: "write" });
            } catch (error) {
                assert.ok(error instanceof ConnectError);
                assert.equal(error.code, Code.Unavailable);
                assert.equal(error.rawMessage, "reply lost");
                assert.equal(calls, idempotentOnly === false ? 2 : 1);
                return { error: { code: error.code, message: error.rawMessage } };
            }
            assert.fail("Expected Unavailable");
        },
    });
}
