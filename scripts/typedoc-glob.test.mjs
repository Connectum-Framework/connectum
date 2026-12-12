import assert from "node:assert/strict";
import { relative } from "node:path";
import { test } from "node:test";
import { Application, TSConfigReader } from "typedoc";

test("TypeDoc descends into matching packages and excludes other entry points", async () => {
    // Explicit entry points can hide an incompatible minimatch traversal API.
    const app = await Application.bootstrap(
        {
            entryPoints: ["packages/auth/src/**/index.ts", "packages/core/src/**/index.ts"],
            exclude: ["**/src/*/**"],
            tsconfig: "tsconfig.typedoc.json",
        },
        [new TSConfigReader()],
    );
    const files = app.getEntryPoints()?.map(({ sourceFile }) => relative(process.cwd(), sourceFile.fileName).replaceAll("\\", "/"));
    assert.deepEqual(files?.sort(), ["packages/auth/src/index.ts", "packages/core/src/index.ts"]);
    assert.equal(app.logger.hasWarnings(), false);
    assert.equal(app.logger.hasErrors(), false);
});
