import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { create, createFileRegistry, fromBinary, setExtension } from "@bufbuild/protobuf";
import { FieldDescriptorProto_Type as FieldType, FileDescriptorSetSchema, MethodOptions_IdempotencyLevel as Level, MethodOptionsSchema } from "@bufbuild/protobuf/wkt";
import { MethodAuthSchema, method_auth } from "@connectum/auth/proto";
import { buildContractFileDescriptorSet as authContract } from "../../../auth/tests/helpers/file-descriptor-set.ts";
import { buildContractFileDescriptorSet as eventsContract } from "../../../events/tests/helpers/file-descriptor-set.ts";
import { describeContract } from "../../src/contract/describe.ts";
import { CliError } from "../../src/utils/cliError.ts";

function fixture(bytes: Uint8Array) {
    const set = fromBinary(FileDescriptorSetSchema, bytes);
    const registry = createFileRegistry(set);
    const services = [...registry.files].flatMap((file) => file.services.map((service) => service.typeName));
    return { registry, services };
}

describe("contract describe", () => {
    it("preserves service and method order, including mixed origins and empty requirements", () => {
        const source = fixture(authContract());
        const output = describeContract(source);
        assert.equal(describeContract(fixture(authContract())), output);
        const lines = output.split("\n");
        assert.deepEqual(lines.filter((line) => line.startsWith("service ")), [
            "service contract.v1.DefaultsService",
            "service contract.v1.OpenService",
            "service contract.v1.PlainService",
        ]);
        assert.deepEqual(lines.slice(1, 7).map((line) => line.trim().split(" ")[0]), ["Inherited", "Overridden", "Mixed", "Internal", "EmptyRequires", "EmptyPolicy"]);
        assert.equal(lines[1], '  Inherited (unary) | idempotency=none | public=false (none) | internal=false (none) | requires=roles=["service-role"] scopes=["service:read"] (service) | policy=deny (service) | topic if handled as event="contract.v1.Request" (message)');
        assert.ok(lines[2]?.includes('roles=["method-role"] scopes=["method:write"] (method) | policy=allow (method)'));
        assert.ok(lines[3]?.includes('roles=[] scopes=["mixed:read"] (method) | policy=deny (service)'));
        assert.ok(lines[4]?.includes("internal=true (method)"));
        assert.ok(lines[5]?.includes("roles=[] scopes=[] (method)"));
        assert.ok(lines[6]?.includes("policy=deny (service)"));
        assert.ok(output.includes('roles=["admin","ops"] scopes=[] (method)'));
        assert.ok(output.includes("requires=none (none) | policy=default (none)"));
    });

    it("restricts the output to the named service and preserves an explicit false override", () => {
        const source = fixture(authContract());
        assert.equal(describeContract(source, "contract.v1.OpenService"), [
            "service contract.v1.OpenService",
            '  Inherited (unary) | idempotency=none | public=true (service) | internal=false (none) | requires=none (none) | policy=default (none) | topic if handled as event="contract.v1.Request" (message)',
            '  Closed (unary) | idempotency=none | public=false (method) | internal=false (none) | requires=none (none) | policy=default (none) | topic if handled as event="contract.v1.Request" (message)',
        ].join("\n"));
    });

    it("lists only advertised services when a reflected file also contains an unmounted service", () => {
        const { registry } = fixture(authContract());
        const services = ["contract.v1.PlainService", "contract.v1.DefaultsService"];
        assert.throws(() => describeContract({ registry, services }, "contract.v1.OpenService"), {
            name: "CliError",
            message: 'Unknown service "contract.v1.OpenService". Available services: contract.v1.PlainService, contract.v1.DefaultsService.',
        });
        assert.throws(() => describeContract({ registry, services: ["missing.Service"] }), { name: "CliError", message: 'Missing descriptor for service "missing.Service".' });
    });

    it("shows the option topic or the default input message for missing and empty topics", () => {
        const output = describeContract(fixture(eventsContract()));
        assert.deepEqual(output.split("\n").slice(1).map((line) => line.split(" | ").at(-1)), [
            'topic if handled as event="orders.placed" (option)',
            'topic if handled as event="contract.events.v1.OrderCancelled" (message)',
            'topic if handled as event="contract.events.v1.PaymentProcessed" (message)',
            'topic if handled as event="contract.events.v1.RefundIssued" (message)',
        ]);
    });

    it("distinguishes streaming kinds, declared idempotency levels and both resource selectors", () => {
        const options = create(MethodOptionsSchema, { idempotencyLevel: Level.IDEMPOTENT });
        setExtension(options, method_auth, create(MethodAuthSchema, { resources: [
            { action: "read", idField: "id", type: "order" },
            { action: "inspect", idField: "id", typeField: "kind", types: ["order", "refund"] },
        ] }));
        const request = { inputType: ".test.Request", outputType: ".test.Response" };
        const set = create(FileDescriptorSetSchema, { file: [{
            name: "test.proto", package: "test", syntax: "proto3",
            messageType: [
                { name: "Request", field: [{ name: "id", number: 1, type: FieldType.STRING }, { name: "kind", number: 2, type: FieldType.STRING }] },
                { name: "Response" },
            ],
            service: [{ name: "Orders", method: [
                { ...request, name: "Watch", serverStreaming: true, options },
                { ...request, name: "Upload", clientStreaming: true, options: { idempotencyLevel: Level.NO_SIDE_EFFECTS } },
                { ...request, name: "Sync", clientStreaming: true, serverStreaming: true, options: { idempotencyLevel: Level.IDEMPOTENCY_UNKNOWN } },
            ] }],
        }] });
        const services = ["test.Orders"];
        const output = describeContract({ registry: createFileRegistry(set), services });
        assert.ok(output.includes("Watch (server_streaming) | idempotency=IDEMPOTENT"));
        assert.ok(output.includes('resource action="read" id_field=id type="order" (method) | resource action="inspect" id_field=id type_field=kind types=["order","refund"] (method)'));
        assert.ok(output.includes("Upload (client_streaming) | idempotency=NO_SIDE_EFFECTS"));
        assert.ok(output.includes("Sync (bidi_streaming) | idempotency=IDEMPOTENCY_UNKNOWN"));

        setExtension(options, method_auth, create(MethodAuthSchema, { resources: [{ action: "read", idField: "absent", type: "order" }] }));
        assert.throws(() => describeContract({ registry: createFileRegistry(set), services }), CliError);
    });
});
