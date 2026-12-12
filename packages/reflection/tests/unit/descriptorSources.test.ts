import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clone, create, createFileRegistry, type MessageInitShape, setExtension, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema, FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { snapshotSources } from "../../src/descriptorSources.ts";
import { Reflection } from "../../src/index.ts";
import { file_fixture_v1_legacy } from "../fixtures/fixture/v1/legacy_pb.ts";
import { audit } from "../fixtures/fixture/v1/options_pb.ts";
import { FixtureService } from "../fixtures/fixture/v1/service_pb.ts";

type File = MessageInitShape<typeof FileDescriptorProtoSchema>;

function binary(...file: File[]) {
    return toBinary(FileDescriptorSetSchema, create(FileDescriptorSetSchema, { file }));
}

const mounted = { registry: [FixtureService.file], services: [FixtureService] };

describe("reflection descriptor inputs", () => {
    it("accepts an empty set and resolves imports independent of input order", () => {
        assert.deepEqual(snapshotSources({ fileDescriptorSet: new Uint8Array() }), []);
        const files = snapshotSources({ fileDescriptorSet: binary({ name: "a.proto", dependency: ["b.proto"] }, { name: "b.proto" }) });
        assert.deepEqual(files.map(file => file.name), ["b.proto", "a.proto"]);
    });

    it("rejects malformed or incomplete sets at construction", () => {
        // @ts-expect-error A JavaScript caller can pass a path instead of reading the file.
        assert.throws(() => Reflection({ fileDescriptorSet: "api.binpb" }), /must be a Uint8Array/);
        const a = { name: "a.proto", dependency: ["b.proto"] };
        assert.throws(() => Reflection({ fileDescriptorSet: Uint8Array.of(0xff) }), /invalid fileDescriptorSet/);
        assert.throws(() => Reflection({ fileDescriptorSet: binary({}) }), /no name/);
        assert.throws(() => Reflection({ fileDescriptorSet: binary(a, a) }), /duplicate file "a.proto"/);
        assert.throws(() => Reflection({ fileDescriptorSet: binary(a) }), /missing import "b.proto" in "a.proto"/);
        assert.throws(() => Reflection({ fileDescriptorSet: binary(a, { name: "b.proto", dependency: ["a.proto"] }) }), /import cycle at "a.proto"/);
    });

    it("takes a private snapshot including the bytes of custom options", () => {
        const original = FixtureService.file.proto;
        const copy = { ...original, service: structuredClone(original.service) };
        const option = copy.service[0]?.method[0]?.options?.$unknown?.[0];
        assert.ok(option);
        const files = [{ ...FixtureService.file, proto: copy }];
        const sources = snapshotSources({ files });
        option.data.fill(0);
        const snapshot = sources.find(file => file.name === original.name);
        assert.ok(snapshot);
        assert.deepEqual(toBinary(FileDescriptorProtoSchema, snapshot), toBinary(FileDescriptorProtoSchema, original));
    });

    it("distinguishes a changed custom option from a source comment and allows a clean retry", () => {
        const changed = clone(FileDescriptorProtoSchema, FixtureService.file.proto);
        const options = changed.service[0]?.method[0]?.options;
        assert.ok(options);
        setExtension(options, audit, "write");
        const protocol = Reflection({ files: [{ ...FixtureService.file, proto: changed }] });
        assert.throws(() => protocol.ready?.(mounted), /conflicting definitions of "fixture\/v1\/service.proto"/);
        const empty = { registry: [], services: [] };
        protocol.setup?.(empty);
        assert.doesNotThrow(() => protocol.ready?.(empty));
    });

    it("detects different definitions in separate DescFile objects with the same name", () => {
        const original = file_fixture_v1_legacy;
        const changed = { ...original, proto: { ...original.proto, package: "other" } };
        assert.throws(() => Reflection({ files: [original, changed] }), /conflicting definitions.*legacy.proto/);
    });

    it("rejects duplicate symbols and extension numbers across files", () => {
        const symbol = Reflection({ fileDescriptorSet: binary({ name: "extra.proto", package: "fixture.v1", messageType: [{ name: "GetRequest" }] }) });
        assert.throws(() => symbol.ready?.(mounted), /duplicate symbol "fixture.v1.GetRequest".*service.proto.*extra.proto/);

        const legacy = file_fixture_v1_legacy.proto;
        const field = legacy.extension[0];
        assert.ok(field);
        const set = create(FileDescriptorSetSchema, { file: [legacy, { name: "extra.proto", package: "other", dependency: [legacy.name], extension: [field] }] });
        const registry = createFileRegistry(set);
        const protocol = Reflection({ files: [...registry.files] });
        assert.throws(() => protocol.ready?.(mounted), /duplicate extension 100 of "fixture.v1.Extendable".*legacy.proto.*extra.proto/);
    });
});
