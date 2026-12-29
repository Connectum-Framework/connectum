import { clearField, clone, createFileRegistry, type DescField, type DescFile, fromBinary, isFieldSet, toBinary } from "@bufbuild/protobuf";
import { isReflectMessage, type ReflectMessage, reflect } from "@bufbuild/protobuf/reflect";
import {
    type DescriptorProto,
    type EnumDescriptorProto,
    type ExtensionRangeOptions,
    ExtensionRangeOptions_DeclarationSchema,
    type FieldDescriptorProto,
    FieldOptions_OptionRetention,
    FieldOptionsSchema,
    type FileDescriptorProto,
    FileDescriptorProtoSchema,
    FileDescriptorSetSchema,
    FileOptionsSchema,
    file_google_protobuf_descriptor,
    type SourceCodeInfo,
    SourceCodeInfoSchema,
} from "@bufbuild/protobuf/wkt";

/** Optional schema sources exposed to every reflection client. */
export interface ReflectionOptions {
    /** Extra files and their imports. Declared services are not mounted or listed. */
    readonly files?: readonly DescFile[];
    /** Binary FileDescriptorSet or Buf image including imports. Publishes source comments when present. */
    readonly fileDescriptorSet?: Uint8Array;
}

type SourceOnlyOptions = Map<string, Set<number>>;

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
    return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

const STANDARD_FILE_CODEGEN_OPTIONS = [
    FileOptionsSchema.field.javaPackage,
    FileOptionsSchema.field.javaOuterClassname,
    FileOptionsSchema.field.optimizeFor,
    FileOptionsSchema.field.goPackage,
    FileOptionsSchema.field.ccEnableArenas,
    FileOptionsSchema.field.objcClassPrefix,
    FileOptionsSchema.field.csharpNamespace,
];

function hasSourceLocations(info: SourceCodeInfo | undefined): info is SourceCodeInfo {
    return info !== undefined && info.location.length > 0;
}

function isBootstrapDescriptor(file: FileDescriptorProto, bootstrapBytes: Uint8Array): boolean {
    return sameBytes(toBinary(FileDescriptorProtoSchema, { ...file, sourceCodeInfo: undefined }), bootstrapBytes);
}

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

function isSourceOnlyField(field: DescField): boolean {
    return field.proto.options?.retention === FieldOptions_OptionRetention.RETENTION_SOURCE;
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
        if (isSourceOnlyField(field)) {
            message.clear(field);
            stripped = true;
        } else if (field.fieldKind === "message") {
            const value = message.get(field);
            if (isReflectMessage(value)) {
                if (stripSourceOnlyOptions(value, sourceOnly)) stripped = true;
                if (field.name === "options" && isEmptyOptions(value, sourceOnly)) message.clear(field);
            }
        } else if (field.fieldKind === "list" && field.listKind === "message") {
            for (const value of message.get(field)) {
                if (isReflectMessage(value) && stripSourceOnlyOptions(value, sourceOnly)) stripped = true;
            }
        }
    }
    return stripped;
}

// An options message with only source-retained fields left is equivalent to an
// absent one (protoc-gen-es omits them, while Buf images retain them).
function isEmptyOptions(message: ReflectMessage, sourceOnly: SourceOnlyOptions): boolean {
    return (
        (sourceOnly.has(message.desc.typeName) || message.fields.some(isSourceOnlyField)) &&
        (message.getUnknown()?.length ?? 0) === 0 &&
        !message.fields.some((field) => message.isSet(field))
    );
}

function normalizedDefinition(file: FileDescriptorProto, sourceOnly: SourceOnlyOptions): { file: FileDescriptorProto; hasSourceOnlyOptions: boolean } {
    const normalized = clone(FileDescriptorProtoSchema, file);
    clearField(normalized, FileDescriptorProtoSchema.field.sourceCodeInfo);
    const hasSourceOnlyOptions = stripSourceOnlyOptions(reflect(FileDescriptorProtoSchema, normalized), sourceOnly);
    return { file: normalized, hasSourceOnlyOptions };
}

function runtimeDefinition(file: FileDescriptorProto, sourceOnly: SourceOnlyOptions): { bytes: Uint8Array; hasSourceOnlyOptions: boolean } {
    const normalized = normalizedDefinition(file, sourceOnly);
    return { bytes: toBinary(FileDescriptorProtoSchema, normalized.file), hasSourceOnlyOptions: normalized.hasSourceOnlyOptions };
}

function normalizeDescriptorField(field: FieldDescriptorProto): void {
    const options = field.options;
    if (options !== undefined) clearField(options, FieldOptionsSchema.field.featureSupport);
}

function normalizeDescriptorEnum(enumType: EnumDescriptorProto): void {
    enumType.reservedRange = [];
    enumType.reservedName = [];
}

function normalizeDescriptorMessage(message: DescriptorProto): void {
    message.reservedRange = [];
    message.reservedName = [];
    for (const field of message.field) normalizeDescriptorField(field);
    for (const extension of message.extension) normalizeDescriptorField(extension);
    for (const nested of message.nestedType) normalizeDescriptorMessage(nested);
    for (const enumType of message.enumType) normalizeDescriptorEnum(enumType);
}

function normalizeDescriptorFile(file: FileDescriptorProto): void {
    const options = file.options;
    if (options !== undefined) {
        for (const field of STANDARD_FILE_CODEGEN_OPTIONS) clearField(options, field);
        const reflected = reflect(FileOptionsSchema, options);
        if ((reflected.getUnknown()?.length ?? 0) === 0 && !reflected.fields.some((field) => reflected.isSet(field))) {
            clearField(file, FileDescriptorProtoSchema.field.options);
        }
    }
    for (const field of file.extension) normalizeDescriptorField(field);
    for (const message of file.messageType) normalizeDescriptorMessage(message);
    for (const enumType of file.enumType) normalizeDescriptorEnum(enumType);
}

function mergeExtensionRangeDeclarations(left: ExtensionRangeOptions, right: ExtensionRangeOptions, fileName: string, preferLeftOrder: boolean): void {
    const primary = preferLeftOrder ? left.declaration : right.declaration;
    const secondary = preferLeftOrder ? right.declaration : left.declaration;
    const byNumber = new Map<number, ExtensionRangeOptions["declaration"][number]>();
    for (const declaration of [...primary, ...secondary]) {
        const prior = byNumber.get(declaration.number);
        if (prior === undefined) {
            byNumber.set(declaration.number, declaration);
            continue;
        }
        const priorBytes = toBinary(ExtensionRangeOptions_DeclarationSchema, prior);
        const currentBytes = toBinary(ExtensionRangeOptions_DeclarationSchema, declaration);
        if (!sameBytes(priorBytes, currentBytes)) {
            throw new Error(`Reflection: conflicting declaration ${declaration.number} in "${fileName}"`);
        }
    }
    right.declaration = [...byNumber.values()];
}

function mergeSourceMetadata(left: ReflectMessage, right: ReflectMessage, sourceOnly: SourceOnlyOptions, fileName: string, preferLeftOrder: boolean): void {
    const numbers = sourceOnly.get(left.desc.typeName);
    if (numbers !== undefined) {
        const leftUnknown = (left.getUnknown() ?? []).filter((field) => numbers.has(field.no));
        if (leftUnknown.length > 0) {
            const rightUnknown = right.getUnknown() ?? [];
            const present = new Set(rightUnknown.map((field) => field.no));
            const missing = leftUnknown.filter((field) => !present.has(field.no));
            if (missing.length > 0) right.setUnknown([...rightUnknown, ...missing]);
        }
    }

    const isRangeOptions = left.desc.typeName === "google.protobuf.ExtensionRangeOptions";
    for (const field of left.fields) {
        if (field.name === "source_code_info" || !left.isSet(field)) continue;
        if (isRangeOptions && field.name === "declaration") {
            mergeExtensionRangeDeclarations(left.message as ExtensionRangeOptions, right.message as ExtensionRangeOptions, fileName, preferLeftOrder);
        } else if (isSourceOnlyField(field)) {
            if (!right.isSet(field)) right.set(field, left.get(field));
        } else if (field.fieldKind === "message") {
            if (!right.isSet(field)) {
                right.set(field, left.get(field));
            } else {
                const leftValue = left.get(field);
                const rightValue = right.get(field);
                if (isReflectMessage(leftValue) && isReflectMessage(rightValue)) {
                    mergeSourceMetadata(leftValue, rightValue, sourceOnly, fileName, preferLeftOrder);
                }
            }
        } else if (field.fieldKind === "list" && field.listKind === "message") {
            const rightList = right.get(field);
            let index = 0;
            for (const leftValue of left.get(field)) {
                const rightValue = rightList.get(index++);
                if (isReflectMessage(leftValue) && isReflectMessage(rightValue)) {
                    mergeSourceMetadata(leftValue, rightValue, sourceOnly, fileName, preferLeftOrder);
                }
            }
        }
    }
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
    if (file.name === "google/protobuf/descriptor.proto") {
        // Protobuf-ES bootstraps descriptor.proto without file codegen options,
        // reserved ranges/names, and source-only fields. Normalize only against
        // the actual bootstrap copy; unrelated external copies stay strict.
        const bootstrapBytes = toBinary(FileDescriptorProtoSchema, file_google_protobuf_descriptor.proto);
        const existingBootstrap = isBootstrapDescriptor(existing, bootstrapBytes);
        const incomingBootstrap = isBootstrapDescriptor(file, bootstrapBytes);
        if (existingBootstrap !== incomingBootstrap) {
            const leftNormalized = normalizedDefinition(existing, sourceOnly).file;
            const rightNormalized = normalizedDefinition(file, sourceOnly).file;
            normalizeDescriptorFile(leftNormalized);
            normalizeDescriptorFile(rightNormalized);
            if (!sameBytes(toBinary(FileDescriptorProtoSchema, leftNormalized), toBinary(FileDescriptorProtoSchema, rightNormalized))) {
                throw new Error(`Reflection: conflicting definitions of "${file.name}"`);
            }
            const complete = existingBootstrap ? file : existing;
            const bootstrap = existingBootstrap ? existing : file;
            if (!hasSourceLocations(complete.sourceCodeInfo) && hasSourceLocations(bootstrap.sourceCodeInfo)) {
                const merged = clone(FileDescriptorProtoSchema, complete);
                merged.sourceCodeInfo = clone(SourceCodeInfoSchema, bootstrap.sourceCodeInfo);
                files.set(file.name, merged);
            } else {
                files.set(file.name, complete);
            }
            return;
        }
    }
    const left = runtimeDefinition(existing, sourceOnly);
    const right = runtimeDefinition(file, sourceOnly);
    if (!sameBytes(left.bytes, right.bytes)) {
        throw new Error(`Reflection: conflicting definitions of "${file.name}"`);
    }
    const hasExistingLocations = hasSourceLocations(existing.sourceCodeInfo);
    if (!left.hasSourceOnlyOptions && !hasExistingLocations) {
        files.set(file.name, file);
        return;
    }
    const preferLeftOrder = hasExistingLocations && !hasSourceLocations(file.sourceCodeInfo);
    const merged = clone(FileDescriptorProtoSchema, file);
    if (left.hasSourceOnlyOptions) {
        const metadata = clone(FileDescriptorProtoSchema, existing);
        mergeSourceMetadata(reflect(FileDescriptorProtoSchema, metadata), reflect(FileDescriptorProtoSchema, merged), sourceOnly, file.name, preferLeftOrder);
    }
    if (preferLeftOrder) merged.sourceCodeInfo = existing.sourceCodeInfo;
    files.set(file.name, merged);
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
