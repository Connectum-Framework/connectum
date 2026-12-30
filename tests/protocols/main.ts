import { parseProtocols, protocols, startLab } from "./server.ts";

const enabled = process.env.PROTOCOLS === undefined ? protocols : parseProtocols(process.env.PROTOCOLS);
const lab = await startLab({ protocols: enabled, port: Number(process.env.PORT ?? 0) });
console.log(`Listening on 127.0.0.1:${lab.port} (${enabled.join(", ")})`);
process.once("SIGTERM", () => lab.stop());
process.once("SIGINT", () => lab.stop());
