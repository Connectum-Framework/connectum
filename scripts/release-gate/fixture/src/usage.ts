// Consumer USAGE type-check fixture (cast-free). Compiled against the PACKED
// .d.ts under the realistic consumer tsconfig (verbatimModuleSyntax:true,
// strict). Exercises documented public signatures so a signature regression in
// a published package — wrong arg count, narrowed parameter, dropped overload,
// or a value mis-declared type-only — fails this fixture even when the .d.ts
// graph is well-formed (which oracle.mjs already checks). NOT executed; type-
// checked only. Mirrors the documented patterns in examples/getting-started.
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { createServer, defineCatalog, defineService, type NodeRequest, type NodeResponse, type ProtocolRegistration, type ServiceCatalog } from "@connectum/core";
import { createEventBus, MemoryAdapter } from "@connectum/events";
import { createDefaultInterceptors, defaultFailurePredicate } from "@connectum/interceptors";
import { Reflection, type ReflectionOptions } from "@connectum/reflection";
import { createMockDescField, type MockScalarType } from "@connectum/testing";
import { serviceCatalog } from "../gen/catalog.gen.ts";
import { GreeterService, HelloReplySchema, HelloRequestSchema } from "../gen/greeter/v1/greeter_pb.ts";

// defineService — handlers for all four RPC cardinalities, as a consumer writes them.
const greeterService = defineService(GreeterService, {
    sayHello: (req) => create(HelloReplySchema, { message: `Hello, ${req.name}` }),
    sayHelloStream: async function* (req) {
        yield create(HelloReplySchema, { message: req.name });
    },
    sayHelloCollect: async (reqs) => {
        let last = "";
        for await (const r of reqs) last = r.name;
        return create(HelloReplySchema, { message: last });
    },
    sayHelloChat: async function* (reqs) {
        for await (const r of reqs) yield create(HelloReplySchema, { message: r.name });
    },
});

const reflectionOptions: ReflectionOptions = { files: [GreeterService.file] as const, fileDescriptorSet: new Uint8Array() };
export const reflection: ProtocolRegistration = Reflection(reflectionOptions);
export const defaultReflection: ProtocolRegistration = Reflection();

// createServer — the documented options shape.
export const server = createServer({
    services: [greeterService],
    port: 0,
    interceptors: createDefaultInterceptors({ timeout: { duration: 5_000 } }),
});

// catalog + event bus + classification — documented construction signatures.
export const catalog = defineCatalog({ "greeter.v1.GreeterService": GreeterService });
export const bus = createEventBus({ adapter: MemoryAdapter() });
export const failureIsInfra: boolean = defaultFailurePredicate(new ConnectError("x", Code.Unavailable));

// message constructors round-trip with their generated schemas.
const req = create(HelloRequestSchema, { name: "x" });
export const reqName: string = req.name;

// The catalog the published buf plugin generated (gen/catalog.gen.ts): its runtime
// export must type as a ServiceCatalog, and its module augmentation of
// ConnectumCallMap must type a plain-object `ctx.call` against the packed core. If
// the generated file did not compile against the published packages, the key below
// would not be assignable and this fixture would fail.
export const generatedCatalog: ServiceCatalog = serviceCatalog;
export const catalogBackedService = defineService(GreeterService, {
    sayHello: async (reqMessage, ctx) => {
        const reply = await ctx.call("greeter.v1.GreeterService/SayHello", { name: reqMessage.name });
        return create(HelloReplySchema, { message: reply.message });
    },
    sayHelloStream: async function* (reqMessage) {
        yield create(HelloReplySchema, { message: reqMessage.name });
    },
    sayHelloCollect: async (reqs) => {
        let last = "";
        for await (const r of reqs) last = r.name;
        return create(HelloReplySchema, { message: last });
    },
    sayHelloChat: async function* (reqs) {
        for await (const r of reqs) yield create(HelloReplySchema, { message: r.name });
    },
});

// @connectum/testing re-exports the scalar-type union of the descriptor fixtures at its root.
const scalarType: MockScalarType = "int32";
createMockDescField("count", { type: scalarType });

// Raw HTTP endpoints as the protocol guide writes them. `NodeResponse` is HTTP/1.1 or
// HTTP/2, and `writeHead` is not callable on that union (the two overload sets are
// incompatible), so the documented handlers set `statusCode` and the headers and
// call `end` — the members both response classes share.
export const customHealth: ProtocolRegistration = {
    name: "custom-health",
    register(): void {},
    httpHandler(req: NodeRequest, res: NodeResponse): boolean {
        if (req.url === "/healthz" && req.method === "GET") {
            res.statusCode = 200;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ status: "ok", timestamp: Date.now() }));
            return true;
        }
        return false;
    },
};
