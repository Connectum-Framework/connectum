import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearExtension, clearField, clone, create, createFileRegistry, getExtension, type MessageInitShape, setExtension, toBinary } from "@bufbuild/protobuf";
import {
    ExtensionRangeOptions_VerificationState,
    ExtensionRangeOptionsSchema,
    FeatureSet_FieldPresence,
    FeatureSetSchema,
    FieldOptions_OptionRetention,
    FieldOptionsSchema,
    type FileDescriptorProto,
    FileDescriptorProtoSchema,
    FileDescriptorSetSchema,
    FileOptionsSchema,
    file_google_protobuf_descriptor,
    MethodDescriptorProtoSchema,
    MethodOptionsSchema,
    SourceCodeInfoSchema,
} from "@bufbuild/protobuf/wkt";
import { mergeSources, snapshotSources } from "../../src/descriptorSources.ts";
import { Reflection } from "../../src/index.ts";
import { collectFileProtos } from "../../src/utils.ts";
import { file_fixture_v1_legacy } from "../fixtures/fixture/v1/legacy_pb.ts";
import { audit, file_fixture_v1_options } from "../fixtures/fixture/v1/options_pb.ts";
import { FixtureService } from "../fixtures/fixture/v1/service_pb.ts";

type File = MessageInitShape<typeof FileDescriptorProtoSchema>;

function binary(...file: File[]) {
    return toBinary(FileDescriptorSetSchema, create(FileDescriptorSetSchema, { file }));
}

const mounted = { registry: [FixtureService.file], services: [FixtureService] };

function fixtureFiles(service: FileDescriptorProto, options: FileDescriptorProto): FileDescriptorProto[] {
    return collectFileProtos([FixtureService.file]).map((proto) => {
        if (proto.name === service.name) return service;
        if (proto.name === options.name) return options;
        return proto;
    });
}

function sourceOnlyOptions(): FileDescriptorProto {
    const options = clone(FileDescriptorProtoSchema, file_fixture_v1_options.proto);
    const auditExtension = options.extension[0];
    assert.ok(auditExtension);
    auditExtension.options = create(FieldOptionsSchema, { retention: FieldOptions_OptionRetention.RETENTION_SOURCE });
    return options;
}

function serviceWithAudit(values: ReadonlyArray<string | undefined>): FileDescriptorProto {
    const service = clone(FileDescriptorProtoSchema, FixtureService.file.proto);
    service.service[0]?.method.forEach((method, index) => {
        const methodOptions = method.options;
        if (methodOptions) clearExtension(methodOptions, audit);
        const value = values[index];
        if (value === undefined) {
            clearField(method, MethodDescriptorProtoSchema.field.options);
        } else {
            const options = method.options ?? create(MethodOptionsSchema);
            setExtension(options, audit, value);
            method.options = options;
        }
    });
    return service;
}

function sourceOnlyFixture(optionsShape: "absent" | "empty") {
    const options = sourceOnlyOptions();

    const generated = clone(FileDescriptorProtoSchema, FixtureService.file.proto);
    const generatedMethod = generated.service[0]?.method[0];
    assert.ok(generatedMethod);
    if (optionsShape === "absent") {
        clearField(generatedMethod, MethodDescriptorProtoSchema.field.options);
    } else {
        const generatedMethodOptions = generatedMethod.options;
        assert.ok(generatedMethodOptions);
        clearExtension(generatedMethodOptions, audit);
    }

    const supplied = clone(FileDescriptorProtoSchema, FixtureService.file.proto);
    const suppliedMethodOptions = supplied.service[0]?.method[0]?.options;
    assert.ok(suppliedMethodOptions);
    setExtension(suppliedMethodOptions, audit, "source note");
    supplied.sourceCodeInfo = create(SourceCodeInfoSchema, {
        location: [{ path: [6, 0, 2, 0], leadingComments: "supplied comment\n" }],
    });
    return { options, generated, supplied };
}

function legacyWithDeclarations(declarations: ReadonlyArray<{ number: number; fullName: string }>): FileDescriptorProto {
    const file = clone(FileDescriptorProtoSchema, file_fixture_v1_legacy.proto);
    const range = file.messageType.find((message) => message.name === "Extendable")?.extensionRange[0];
    assert.ok(range);
    range.options = create(ExtensionRangeOptionsSchema, {
        declaration: [...declarations],
        verification: ExtensionRangeOptions_VerificationState.DECLARATION,
    });
    return file;
}

function generatedServiceFile(generated: FileDescriptorProto, options: FileDescriptorProto) {
    const registry = createFileRegistry(create(FileDescriptorSetSchema, { file: fixtureFiles(generated, options) }));
    const file = [...registry.files].find((entry) => entry.proto.name === generated.name);
    assert.ok(file);
    return file;
}

function sourcePaths(generated: FileDescriptorProto, options: FileDescriptorProto, suppliedSet: Uint8Array): Array<[string, () => FileDescriptorProto[]]> {
    const generatedFile = generatedServiceFile(generated, options);
    return [
        ["snapshotSources", () => snapshotSources({ files: [generatedFile], fileDescriptorSet: suppliedSet })],
        [
            "mergeSources",
            () =>
                mergeSources(
                    snapshotSources({ files: [generatedFile] }),
                    snapshotSources({ fileDescriptorSet: suppliedSet }),
                ),
        ],
    ];
}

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

    it("keeps supplied source-only method options and comments when generated options are absent or empty", () => {
        for (const optionsShape of ["absent", "empty"] as const) {
            const { options, generated, supplied } = sourceOnlyFixture(optionsShape);
            const suppliedSet = binary(...fixtureFiles(supplied, options));
            for (const [path, collect] of sourcePaths(generated, options, suppliedSet)) {
                const file = collect().find((source) => source.name === supplied.name);
                assert.ok(file, `${path} (${optionsShape}) must include the service`);
                const methodOptions = file.service[0]?.method[0]?.options;
                assert.ok(methodOptions, `${path} (${optionsShape}) must retain method options`);
                assert.equal(getExtension(methodOptions, audit), "source note");
                assert.ok(methodOptions.$unknown?.length, "source-only option is retained in unknown fields");
                assert.equal(file.sourceCodeInfo?.location[0]?.leadingComments, "supplied comment\n");
            }
        }
    });

    it("rejects a runtime option change alongside a source-only option", () => {
        const { options, generated, supplied } = sourceOnlyFixture("absent");
        const suppliedMethodOptions = supplied.service[0]?.method[0]?.options;
        assert.ok(suppliedMethodOptions);
        suppliedMethodOptions.deprecated = true;
        const suppliedSet = binary(...fixtureFiles(supplied, options));
        for (const [, collect] of sourcePaths(generated, options, suppliedSet)) {
            assert.throws(collect, /conflicting definitions of "fixture\/v1\/service.proto"/);
        }
    });

    it("preserves distinct source-only method options from both descriptor copies", () => {
        const options = sourceOnlyOptions();
        const left = serviceWithAudit(["left only", "left ping"]);
        const right = serviceWithAudit([undefined, "right ping"]);
        const rightSet = binary(...fixtureFiles(right, options));
        for (const [, collect] of sourcePaths(left, options, rightSet)) {
            const file = collect().find((source) => source.name === right.name);
            assert.ok(file);
            const methods = file.service[0]?.method;
            assert.ok(methods);
            const firstOptions = methods[0]?.options;
            const secondOptions = methods[1]?.options;
            assert.ok(firstOptions);
            assert.ok(secondOptions);
            assert.equal(getExtension(firstOptions, audit), "left only");
            assert.equal(getExtension(secondOptions, audit), "right ping");
        }
    });

    it("strips built-in source-retained extension range fields and keeps runtime fields", () => {
        const supplied = clone(FileDescriptorProtoSchema, file_fixture_v1_legacy.proto);
        const extendable = supplied.messageType.find((message) => message.name === "Extendable");
        assert.ok(extendable);
        const range = extendable.extensionRange[0];
        assert.ok(range);
        range.options = create(ExtensionRangeOptionsSchema, {
            declaration: [{ number: 100, fullName: ".fixture.v1.top_ext" }],
            verification: ExtensionRangeOptions_VerificationState.DECLARATION,
        });

        const sources = snapshotSources({ files: [file_fixture_v1_legacy], fileDescriptorSet: binary(supplied) });
        const file = sources.find((source) => source.name === supplied.name);
        assert.ok(file);
        const mergedOptions = file.messageType.find((message) => message.name === "Extendable")?.extensionRange[0]?.options;
        assert.ok(mergedOptions);
        assert.equal(mergedOptions.declaration[0]?.number, 100);
        assert.equal(mergedOptions.verification, ExtensionRangeOptions_VerificationState.DECLARATION);

        const runtimeChanged = clone(FileDescriptorProtoSchema, supplied);
        const runtimeOptions = runtimeChanged.messageType.find((message) => message.name === "Extendable")?.extensionRange[0]?.options;
        assert.ok(runtimeOptions);
        runtimeOptions.features = create(FeatureSetSchema, { fieldPresence: FeatureSet_FieldPresence.EXPLICIT });
        assert.throws(
            () => snapshotSources({ files: [file_fixture_v1_legacy], fileDescriptorSet: binary(runtimeChanged) }),
            /conflicting definitions of "fixture\/v1\/legacy.proto"/,
        );
    });

    it("compares descriptor.proto to the Protobuf-ES bootstrap and rejects conflicts", () => {
        const bootstrap = file_google_protobuf_descriptor.proto;
        const supplied = clone(FileDescriptorProtoSchema, bootstrap);
        supplied.options = create(FileOptionsSchema, { javaPackage: "com.google.protobuf" });
        supplied.sourceCodeInfo = create(SourceCodeInfoSchema, {
            location: [{ path: [4, 0], leadingComments: "supplied descriptor comment\n" }],
        });
        const annotatedBootstrap = clone(FileDescriptorProtoSchema, bootstrap);
        annotatedBootstrap.sourceCodeInfo = create(SourceCodeInfoSchema, {
            location: [{ path: [4, 0], leadingComments: "bootstrap comment\n" }],
        });
        for (const existing of [bootstrap, annotatedBootstrap]) {
            for (const merged of [mergeSources([existing], [supplied])[0], mergeSources([supplied], [existing])[0]]) {
                assert.ok(merged);
                assert.equal(merged.options?.javaPackage, "com.google.protobuf");
                assert.equal(merged.sourceCodeInfo?.location[0]?.leadingComments, "supplied descriptor comment\n");
            }
        }
        const plainSupplied = clone(FileDescriptorProtoSchema, bootstrap);
        plainSupplied.options = create(FileOptionsSchema, { javaPackage: "com.google.protobuf" });
        const [emptySupplied] = snapshotSources({ fileDescriptorSet: binary({ ...plainSupplied, sourceCodeInfo: create(SourceCodeInfoSchema) }) });
        assert.ok(emptySupplied);
        for (const complete of [plainSupplied, emptySupplied]) {
            for (const merged of [mergeSources([annotatedBootstrap], [complete])[0], mergeSources([complete], [annotatedBootstrap])[0]]) {
                assert.ok(merged);
                assert.equal(merged.options?.javaPackage, "com.google.protobuf");
                assert.equal(merged.sourceCodeInfo?.location[0]?.leadingComments, "bootstrap comment\n");
                assert.notStrictEqual(merged, complete);
            }
        }
        assert.equal(plainSupplied.sourceCodeInfo, undefined);
        assert.deepEqual(emptySupplied.sourceCodeInfo?.location, []);

        const changedNumber = clone(FileDescriptorProtoSchema, bootstrap);
        const packageField = changedNumber.messageType.find((entry) => entry.name === "FileDescriptorProto")?.field.find((entry) => entry.name === "package");
        assert.ok(packageField);
        packageField.number = 3;
        assert.throws(() => mergeSources([bootstrap], [changedNumber]), /conflicting definitions of "google\/protobuf\/descriptor\.proto"/);

        const changedOption = clone(FileDescriptorProtoSchema, bootstrap);
        const optionField = changedOption.messageType.find((entry) => entry.name === "FileDescriptorProto")?.field[0];
        assert.ok(optionField);
        optionField.options = create(FieldOptionsSchema, { deprecated: true });
        assert.throws(() => mergeSources([bootstrap], [changedOption]), /conflicting definitions of "google\/protobuf\/descriptor\.proto"/);

        const externalA = clone(FileDescriptorProtoSchema, bootstrap);
        externalA.options = create(FileOptionsSchema, { javaPackage: "a" });
        const externalB = clone(FileDescriptorProtoSchema, bootstrap);
        externalB.options = create(FileOptionsSchema, { javaPackage: "b" });
        assert.throws(() => mergeSources([externalA], [externalB]), /conflicting definitions of "google\/protobuf\/descriptor\.proto"/);
    });

    it("merges extension range declarations by number and preserves metadata order", () => {
        const left = legacyWithDeclarations([
            { number: 100, fullName: ".fixture.v1.left" },
            { number: 101, fullName: ".fixture.v1.shared" },
        ]);
        const right = legacyWithDeclarations([
            { number: 101, fullName: ".fixture.v1.shared" },
            { number: 102, fullName: ".fixture.v1.right" },
        ]);
        const merged = mergeSources([left], [right])[0];
        assert.ok(merged);
        const declarations = merged.messageType.find((message) => message.name === "Extendable")?.extensionRange[0]?.options?.declaration;
        assert.ok(declarations);
        assert.deepEqual(declarations.map((declaration) => declaration.number), [101, 102, 100]);

        const withComments = legacyWithDeclarations([
            { number: 100, fullName: ".fixture.v1.left" },
            { number: 101, fullName: ".fixture.v1.shared" },
        ]);
        withComments.sourceCodeInfo = create(SourceCodeInfoSchema, {
            location: [{ path: [4, 0, 5, 0, 3, 2, 0], leadingComments: "left comment\n" }],
        });
        const [emptyRight] = snapshotSources({ fileDescriptorSet: binary({ ...right, sourceCodeInfo: create(SourceCodeInfoSchema) }) });
        assert.ok(emptyRight);
        assert.deepEqual(emptyRight.sourceCodeInfo?.location, []);
        for (const incoming of [right, emptyRight]) {
            const preferred = mergeSources([withComments], [incoming])[0];
            assert.ok(preferred);
            const preferredDeclarations = preferred.messageType.find((message) => message.name === "Extendable")?.extensionRange[0]?.options?.declaration;
            assert.ok(preferredDeclarations);
            assert.deepEqual(preferredDeclarations.map((declaration) => declaration.number), [100, 101, 102]);
            assert.equal(preferred.sourceCodeInfo?.location[0]?.leadingComments, "left comment\n");
        }
    });

    it("rejects conflicting extension range declarations with the same number", () => {
        const left = legacyWithDeclarations([{ number: 100, fullName: ".fixture.v1.left" }]);
        const right = legacyWithDeclarations([{ number: 100, fullName: ".fixture.v1.right" }]);
        assert.throws(() => mergeSources([left], [right]), /conflicting declaration 100 in "fixture\/v1\/legacy\.proto"/);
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
