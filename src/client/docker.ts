/** Finds and runs the Docker command line, which is often not on the PATH. */
import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const usable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export function findDocker(env: NodeJS.ProcessEnv = process.env): string | null {
  // An explicit path is the only one tried.
  if (env.KVITTO_DOCKER) return usable(env.KVITTO_DOCKER) ? env.KVITTO_DOCKER : null;
  const name = process.platform === "win32" ? "docker.exe" : "docker";
  const places = [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    "/Applications/Docker.app/Contents/Resources/bin",
    join(homedir(), ".docker", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
  ];
  return places.map((dir) => join(dir, name)).find(usable) ?? null;
}

/** Docker's own helpers (plugins, credential store) sit beside it. */
export const dockerEnv = (docker: string): NodeJS.ProcessEnv => ({
  ...process.env,
  PATH: [process.env.PATH, dirname(docker)].filter(Boolean).join(delimiter),
});

export function runDocker(docker: string, args: string[], options: { inherit?: boolean; timeout?: number } = {}) {
  const result = spawnSync(docker, args, {
    env: dockerEnv(docker),
    encoding: "utf8",
    stdio: options.inherit ? "inherit" : "pipe",
    timeout: options.timeout ?? 600_000,
  });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? "").trim(),
    error: (result.stderr ?? "").trim() || result.error?.message || "",
  };
}
