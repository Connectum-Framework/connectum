import { createFileRegistry, type DescFile, fromBinary, toBinary } from "@bufbuild/protobuf";
import { type FileDescriptorProto, FileDescriptorProtoSchema, FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";

/** Optional schema sources exposed to every reflection client. */
export interface ReflectionOptions {
    /** Extra files and their imports. Declared services are not mounted or listed. */
    readonly files?: readonly DescFile[];
    /** Binary FileDescriptorSet or Buf image including imports. Publishes source comments when present. */
    readonly fileDescriptorSet?: Uint8Array;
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
// Compare serialized definitions so a changed option cannot masquerade as documentation.
function definition(file: FileDescriptorProto): Uint8Array {
    return toBinary(FileDescriptorProtoSchema, { ...file, sourceCodeInfo: undefined });
}

function addFile(files: Map<string, FileDescriptorProto>, file: FileDescriptorProto): void {
    const existing = files.get(file.name);
    if (!existing) {
        files.set(file.name, file);
        return;
    }
    // Protobuf-ES bootstraps descriptor.proto without some options and reserved ranges.
    if (file.name === "google/protobuf/descriptor.proto") return;
    const left = definition(existing);
    const right = definition(file);
    if (left.length !== right.length || !left.every((byte, index) => byte === right[index])) {
        throw new Error(`Reflection: conflicting definitions of "${file.name}"`);
    }
    if (file.sourceCodeInfo) files.set(file.name, { ...existing, sourceCodeInfo: file.sourceCodeInfo });
}

export function snapshotSources(options: ReflectionOptions): FileDescriptorProto[] {
    const files = new Map<string, FileDescriptorProto>();
    // Visit by identity so different definitions with the same filename are checked.
    const seen = new Set<DescFile>();
    function visit(file: DescFile): void {
        if (seen.has(file)) return;
        seen.add(file);
        file.dependencies.forEach(visit);
        // A protobuf clone shares the raw bytes of unknown fields (including custom options).
        addFile(files, fromBinary(FileDescriptorProtoSchema, toBinary(FileDescriptorProtoSchema, file.proto)));
    }
    options.files?.forEach(visit);
    if (options.fileDescriptorSet !== undefined) {
        for (const file of readSet(options.fileDescriptorSet)) addFile(files, file);
    }
    return [...files.values()];
}

export function mergeSources(mounted: FileDescriptorProto[], extra: readonly FileDescriptorProto[]): FileDescriptorProto[] {
    if (!extra.length) return mounted;
    const files = new Map(mounted.map((file) => [file.name, file]));
    for (const file of extra) addFile(files, file);
    return [...files.values()];
}
