import { clearField, clone, createFileRegistry, type DescFile, fromBinary, isFieldSet, toBinary } from "@bufbuild/protobuf";
import { isReflectMessage, type ReflectMessage, reflect } from "@bufbuild/protobuf/reflect";
import {
    type DescriptorProto,
    type FieldDescriptorProto,
    FieldOptions_OptionRetention,
    FieldOptionsSchema,
    type FileDescriptorProto,
    FileDescriptorProtoSchema,
    FileDescriptorSetSchema,
} from "@bufbuild/protobuf/wkt";

/** Optional schema sources exposed to every reflection client. */
export interface ReflectionOptions {
    /** Extra files and their imports. Declared services are not mounted or listed. */
    readonly files?: readonly DescFile[];
    /** Binary FileDescriptorSet or Buf image including imports. Publishes source comments when present. */
    readonly fileDescriptorSet?: Uint8Array;
}

type SourceOnlyOptions = Map<string, Set<number>>;

function collectSourceOnlyOptions(files: Iterable<FileDescriptorProto>): SourceOnlyOptions {
    const sourceOnly: SourceOnlyOptions = new Map();
    function addExtension(extension: FieldDescriptorProto): void {
        if (extension.extendee === "") return;
        const options = extension.options;
        if (options === undefined || !isFieldSet(options, FieldOptionsSchema.field.retention)) return;
        if (options.retention !== FieldOptions_OptionRetention.RETENTION_SOURCE) return;
        const extendee = extension.extendee.startsWith(".") ? extension.extendee.slice(1) : extension.extendee;
        let numbers = sourceOnly.get(extendee);
        if (numbers === undefined) {
            numbers = new Set();
            sourceOnly.set(extendee, numbers);
        }
        numbers.add(extension.number);
    }
    function visitMessage(message: DescriptorProto): void {
        for (const extension of message.extension) addExtension(extension);
        for (const nested of message.nestedType) visitMessage(nested);
    }
    for (const file of files) {
        for (const extension of file.extension) addExtension(extension);
        for (const message of file.messageType) visitMessage(message);
    }
    return sourceOnly;
}

function stripSourceOnlyOptions(message: ReflectMessage, sourceOnly: SourceOnlyOptions): boolean {
    let stripped = false;
    const numbers = sourceOnly.get(message.desc.typeName);
    const unknown = message.getUnknown();
    if (numbers !== undefined && unknown !== undefined) {
        const kept = unknown.filter((field) => !numbers.has(field.no));
        if (kept.length !== unknown.length) {
            message.setUnknown(kept);
            stripped = true;
        }
    }
    for (const field of message.fields) {
        if (!message.isSet(field)) continue;
        if (field.fieldKind === "message") {
            const value = message.get(field);
            if (isReflectMessage(value)) {
                if (stripSourceOnlyOptions(value, sourceOnly)) stripped = true;
                if (isEmptyOptions(value, sourceOnly)) message.clear(field);
            }
        } else if (field.fieldKind === "list" && field.listKind === "message") {
            for (const value of message.get(field)) {
                if (isReflectMessage(value) && stripSourceOnlyOptions(value, sourceOnly)) stripped = true;
            }
        }
    }
    return stripped;
}

// A relevant options message with no runtime fields or unknowns left is
// equivalent to an absent one (protoc-gen-es omits source-only options).
function isEmptyOptions(message: ReflectMessage, sourceOnly: SourceOnlyOptions): boolean {
    return sourceOnly.has(message.desc.typeName) && (message.getUnknown()?.length ?? 0) === 0 && !message.fields.some((field) => message.isSet(field));
}

function runtimeDefinition(file: FileDescriptorProto, sourceOnly: SourceOnlyOptions): { bytes: Uint8Array; hasSourceOnlyOptions: boolean } {
    if (sourceOnly.size === 0) {
        return { bytes: toBinary(FileDescriptorProtoSchema, { ...file, sourceCodeInfo: undefined }), hasSourceOnlyOptions: false };
    }
    const normalized = clone(FileDescriptorProtoSchema, file);
    clearField(normalized, FileDescriptorProtoSchema.field.sourceCodeInfo);
    const hasSourceOnlyOptions = stripSourceOnlyOptions(reflect(FileDescriptorProtoSchema, normalized), sourceOnly);
    return { bytes: toBinary(FileDescriptorProtoSchema, normalized), hasSourceOnlyOptions };
}

function readSet(bytes: Uint8Array): FileDescriptorProto[] {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Reflection: fileDescriptorSet must be a Uint8Array");
    try {
        // Decoding may retain views into the input, including custom option bytes.
        const set = fromBinary(FileDescriptorSetSchema, Uint8Array.from(bytes));
        const byName = new Map<string, FileDescriptorProto>();
        for (const file of set.file) {
            if (!file.name) throw new Error("a file has no name");
            if (byName.has(file.name)) throw new Error(`duplicate file "${file.name}"`);
            // Buf adds image metadata here. Nested unknown fields carry custom options.
            delete file.$unknown;
            byName.set(file.name, file);
        }

        // FileRegistry requires dependencies before importers. A binary set can arrive in any order.
        const ordered = new Map<string, FileDescriptorProto>();
        const visiting = new Set<string>();
        function visit(file: FileDescriptorProto): void {
            if (ordered.has(file.name)) return;
            if (visiting.has(file.name)) throw new Error(`import cycle at "${file.name}"`);
            visiting.add(file.name);
            for (const name of file.dependency) {
                const dependency = byName.get(name);
                if (!dependency) throw new Error(`missing import "${name}" in "${file.name}"`);
                visit(dependency);
            }
            visiting.delete(file.name);
            ordered.set(file.name, file);
        }
        set.file.forEach(visit);
        set.file = [...ordered.values()];
        return Array.from(createFileRegistry(set).files, (file) => file.proto);
    } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new TypeError(`Reflection: invalid fileDescriptorSet: ${reason}`, { cause });
    }
}

// Protobuf equality normally ignores unknown fields, including method options.
// Compare serialized runtime definitions so a changed option cannot masquerade
// as documentation, while options declared RETENTION_SOURCE are absent from
// protoc-gen-es descriptors and must not conflict with a Buf image.
function addFile(files: Map<string, FileDescriptorProto>, file: FileDescriptorProto, sourceOnly: SourceOnlyOptions): void {
    const existing = files.get(file.name);
    if (!existing) {
        files.set(file.name, file);
        return;
    }
    // Protobuf-ES bootstraps descriptor.proto without some options and reserved ranges.
    if (file.name === "google/protobuf/descriptor.proto") return;
    const left = runtimeDefinition(existing, sourceOnly).bytes;
    const right = runtimeDefinition(file, sourceOnly);
    if (left.length !== right.bytes.length || !left.every((byte, index) => byte === right.bytes[index])) {
        throw new Error(`Reflection: conflicting definitions of "${file.name}"`);
    }
    if (!right.hasSourceOnlyOptions && file.sourceCodeInfo === undefined) return;
    const base = right.hasSourceOnlyOptions ? file : existing;
    const sourceCodeInfo = file.sourceCodeInfo ?? existing.sourceCodeInfo;
    files.set(file.name, sourceCodeInfo === undefined ? base : { ...base, sourceCodeInfo });
}

export function snapshotSources(options: ReflectionOptions): FileDescriptorProto[] {
    const incoming: FileDescriptorProto[] = [];
    // Visit by identity so different definitions with the same filename are checked.
    const seen = new Set<DescFile>();
    function visit(file: DescFile): void {
        if (seen.has(file)) return;
        seen.add(file);
        file.dependencies.forEach(visit);
        // A protobuf clone shares the raw bytes of unknown fields (including custom options).
        incoming.push(fromBinary(FileDescriptorProtoSchema, toBinary(FileDescriptorProtoSchema, file.proto)));
    }
    options.files?.forEach(visit);
    if (options.fileDescriptorSet !== undefined) {
        incoming.push(...readSet(options.fileDescriptorSet));
    }
    const sourceOnly = collectSourceOnlyOptions(incoming);
    const files = new Map<string, FileDescriptorProto>();
    for (const file of incoming) addFile(files, file, sourceOnly);
    return [...files.values()];
}

export function mergeSources(mounted: FileDescriptorProto[], extra: readonly FileDescriptorProto[]): FileDescriptorProto[] {
    if (!extra.length) return mounted;
    const sourceOnly = collectSourceOnlyOptions([...mounted, ...extra]);
    const files = new Map(mounted.map((file) => [file.name, file]));
    for (const file of extra) addFile(files, file, sourceOnly);
    return [...files.values()];
}
