import { writeSync } from "node:fs";
import { register } from "node:module";
import { isMainThread } from "node:worker_threads";

// The preload runs on the main thread. Node loads it again on the hooks
// thread, where it observes actual module loads without tracing file contents.
if (isMainThread) register(import.meta.url);

export async function load(url, context, nextLoad) {
    if (url.includes("/node_modules/jose/") || url.includes("/node_modules/citty/")) {
        writeSync(2, `${url}\n`);
    }
    return nextLoad(url, context);
}
