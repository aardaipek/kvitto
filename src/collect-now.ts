/** What the hook runs. Silent whatever happens: what was missed comes with the next run. */
import { setPriority } from "node:os";
import { collect } from "./collector/background.js";

try {
  setPriority(10);
} catch {
  // Not allowed here: it runs at the usual priority.
}
await collect().catch(() => {});
