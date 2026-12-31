/** Opens an address in the default browser. */
import { spawn } from "node:child_process";

/** A browser started by the opener itself may keep it running: after this long it is taken to have worked. */
const WAIT_MS = 5_000;

/** false: nothing opened it. KVITTO_BROWSER names another program, which gets the address as its only argument. */
export function openBrowser(address: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const program = env.KVITTO_BROWSER || (process.platform === "darwin" ? "/usr/bin/open" : "xdg-open");
  return new Promise((done) => {
    // No shell: the address is one argument, whatever it holds. No output: it could repeat the address.
    const child = spawn(program, [address], { stdio: "ignore", detached: true });
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      child.unref();
      done(ok);
    };
    const timer = setTimeout(() => finish(true), WAIT_MS);
    child.on("error", () => finish(false));
    child.on("exit", (status) => finish(status === 0));
  });
}
