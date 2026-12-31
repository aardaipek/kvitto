import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./server.js";
import { Store } from "./store.js";

const env = process.env;
const data = env.KVITTO_DATA_DIR || "/data";
const keyHash = env.KVITTO_KEY_SHA256 || "";
const publicPort = Number(env.KVITTO_PUBLIC_PORT);
if (!/^[0-9a-f]{64}$/.test(keyHash) || !publicPort) throw new Error("KVITTO_KEY_SHA256 and KVITTO_PUBLIC_PORT are required");

const workDir = join(data, "tmp");
rmSync(workDir, { recursive: true, force: true });
const store = await Store.open(join(data, "receipts.db"));
// Beside dist in the image and in the repository.
const webDir = fileURLToPath(new URL("../../../web", import.meta.url));
const server = createApp({ store, keyHash, publicPort, workDir, webDir });
// Inside the container; Docker publishes the port on this computer's loopback address only.
server.listen(4317, "0.0.0.0");
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    server.close();
    server.closeAllConnections();
    store.close();
    process.exit(0);
  });
