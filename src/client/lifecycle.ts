/** Starting, checking and stopping the container. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeAdapter } from "../providers/claude.js";
import { PRODUCT_NAME } from "../product.js";
import { local } from "../report.js";
import { STRINGS as s } from "../strings.js";
import { Api, Outdated } from "./api.js";
import { findDocker, runDocker } from "./docker.js";
import { Failure } from "./failure.js";
import { loadConfig, makeHome, paths, saveSettingsCopy, writePrivate, type Config } from "./home.js";
import { hookState, installHook, removeHook, settingsFile } from "./hook.js";
import { projectName } from "./project.js";
import type { Settings } from "../settings.js";

export const DEFAULT_PORT = 47811;
const APP_PORT = 4317;

/** The folder with the Dockerfile: two levels above dist/src/client. */
const packageRoot = () => resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type DockerProblem = { kind: "remote"; value: string } | { kind: "old"; value: string };

/** Why this Docker cannot keep the port to this computer only. null: it can. */
export function loopbackProblem(endpoint: string, platform: NodeJS.Platform, version: string): DockerProblem | null {
  if (!/^(unix|npipe):\/\//.test(endpoint)) return { kind: "remote", value: endpoint };
  if (platform === "linux" && !(Number.parseInt(version, 10) >= 28)) return { kind: "old", value: version };
  return null;
}

export const composeFile = (config: Config, keyHash: string, context: string) => ({
  name: config.project,
  services: {
    app: {
      build: { context },
      image: `${config.project}:local`,
      restart: "unless-stopped",
      read_only: true,
      user: "node",
      cap_drop: ["ALL"],
      security_opt: ["no-new-privileges:true"],
      tmpfs: ["/tmp"],
      ports: [`127.0.0.1:${config.port}:${APP_PORT}`],
      environment: { KVITTO_KEY_SHA256: keyHash, KVITTO_PUBLIC_PORT: String(config.port) },
      volumes: ["data:/data"],
    },
  },
  volumes: { data: { name: `${config.project}-data` } },
});

interface Engine {
  docker: string;
  endpoint: string;
  /** null: the engine does not answer. */
  version: string | null;
}

function engine(): Engine | null {
  const docker = findDocker();
  if (!docker) return null;
  const endpoint =
    process.env.DOCKER_HOST ||
    runDocker(docker, ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { timeout: 10_000 }).out;
  const version = runDocker(docker, ["version", "--format", "{{.Server.Version}}"], { timeout: 10_000 });
  return { docker, endpoint, version: version.ok ? version.out : null };
}

function requireEngine(): string {
  const found = engine();
  if (!found) throw new Failure(s.dockerMissing);
  // A remote endpoint is refused before anything is asked of it.
  const remote = loopbackProblem(found.endpoint, "darwin", "");
  if (remote) throw new Failure(s.dockerRemote(remote.value));
  if (found.version === null) throw new Failure(s.dockerNotAnswering);
  const old = loopbackProblem(found.endpoint, process.platform, found.version);
  if (old) throw new Failure(s.dockerOld(old.value));
  return found.docker;
}

const compose = (docker: string, project: string, args: string[], inherit = false) =>
  runDocker(docker, ["compose", "-p", project, "-f", paths().compose, ...args], { inherit });

/** The host addresses the container's ports are bound to, and whether it runs. */
function binding(docker: string, project: string): { running: boolean; loopback: boolean } {
  const id = compose(docker, project, ["ps", "-q", "app"]).out.split("\n")[0];
  if (!id) return { running: false, loopback: false };
  const inspected = runDocker(docker, ["inspect", "--format", "{{.State.Running}} {{json .NetworkSettings.Ports}}", id]);
  const space = inspected.out.indexOf(" ");
  if (!inspected.ok || space < 0) return { running: false, loopback: false };
  const ports = Object.values(JSON.parse(inspected.out.slice(space + 1)) ?? {}).flat() as { HostIp: string }[];
  return {
    running: inspected.out.startsWith("true"),
    loopback: ports.length > 0 && ports.every((p) => p?.HostIp === "127.0.0.1"),
  };
}

async function waitForApp(api: Api): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    try {
      await api.status(1000);
      return true;
    } catch {
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
  return false;
}

export async function install(port: number | undefined): Promise<number> {
  const docker = requireEngine();
  const at = paths();
  makeHome(at.home);
  const installed = loadConfig();
  const config: Config = {
    port: port ?? installed?.port ?? DEFAULT_PORT,
    project: installed?.project ?? projectName(at.home),
  };
  if (!existsSync(at.key)) writeFileSync(at.key, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
  writePrivate(at.config, JSON.stringify(config));
  const { key } = loadConfig()!;
  // Compose reads JSON as YAML.
  const file = composeFile(config, createHash("sha256").update(key).digest("hex"), packageRoot());
  writePrivate(at.compose, JSON.stringify(file, null, 2));

  if (!compose(docker, config.project, ["up", "-d", "--build"], true).ok) throw new Failure(s.buildFailed);
  if (!binding(docker, config.project).loopback) {
    compose(docker, config.project, ["stop"]);
    throw new Failure(s.notLoopback);
  }
  const api = new Api({ port: config.port, key });
  if (!(await waitForApp(api))) throw new Failure(s.appSilent);
  saveSettingsCopy(await api.json<Settings>("GET", "/v1/settings"));
  console.log(s.installed(config.port));
  await installHook();
  return 0;
}

/** Removes the hook, then stops and removes the container. The volume, and so the data, stays. */
export function uninstall(): number {
  // First: it needs no Docker.
  removeHook();
  const installed = loadConfig();
  if (!installed) throw new Failure(s.notInstalled(PRODUCT_NAME));
  const docker = requireEngine();
  if (!compose(docker, installed.project, ["down"], true).ok) throw new Failure(s.dockerNotAnswering);
  console.log(s.uninstalled);
  return 0;
}

export async function doctor(): Promise<number> {
  let failed = false;
  const check = (label: string, ok: boolean, detail = "") => {
    failed ||= !ok;
    console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `: ${detail}` : ""}`);
    return ok;
  };
  const found = engine();
  const installed = loadConfig();
  if (check(s.checkDocker, !!found, found?.docker)) {
    const problem = loopbackProblem(found!.endpoint, process.platform, found!.version ?? "28");
    check(s.checkLocal, !problem, found!.endpoint);
    check(s.checkEngine, found!.version !== null && problem?.kind !== "old", found!.version ?? "");
  }
  check(s.checkInstalled, !!installed, installed ? paths().home : "");
  if (found && found.version !== null && installed) {
    const bound = binding(found.docker, installed.project);
    check(s.checkContainer, bound.running);
    check(s.checkPort, bound.loopback);
  }
  if (installed) {
    try {
      const status = await new Api(installed).status(2000);
      check(s.checkApp, true, status.version);
      const last = status.lastCollectedMs;
      const date = last ? local(last) : s.never;
      const old = !last || Date.now() - last > 7 * 86_400_000;
      // A reminder, not a failure.
      console.log(`${old ? "!" : "✓"} ${s.checkCollected}: ${old && last ? s.stale(date) : date}`);
    } catch (error) {
      check(s.checkApp, false, error instanceof Outdated ? s.outdated(PRODUCT_NAME) : "");
    }
  }
  const hook = hookState();
  // A reminder, not a failure: the hook is the person's choice.
  console.log(`${hook === "added" ? "✓" : "!"} ${s.checkHook}: ${s.hookStates[hook]} (${settingsFile()})`);
  const root = claudeAdapter.defaultRoot();
  check(s.checkLogs, claudeAdapter.listSessions(root).length > 0, root);
  return failed ? 1 : 0;
}
