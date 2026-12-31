#!/usr/bin/env node
import { parseArgs } from "node:util";
import { ApiError, Outdated, Unreachable } from "./client/api.js";
import { backup, config, list, open, restore, scanCommand, share, show, stats, type Flags } from "./client/commands.js";
import { Failure } from "./client/failure.js";
import { hookState, startCollector } from "./client/hook.js";
import { doctor, install, uninstall } from "./client/lifecycle.js";
import { PRODUCT_NAME } from "./product.js";
import { parseSetting } from "./settings.js";
import { STRINGS as s } from "./strings.js";

/** How many words may follow each command. */
const ARGUMENTS: Record<string, [number, number]> = {
  show: [0, 1],
  share: [0, 1],
  open: [0, 0],
  scan: [0, 0],
  list: [0, 0],
  stats: [0, 1],
  config: [0, 3],
  backup: [1, 1],
  restore: [1, 1],
  install: [0, 0],
  uninstall: [0, 0],
  doctor: [0, 0],
};

function readArguments(argv: string[], usage: string) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "idle-hours": { type: "string" },
        all: { type: "boolean" },
        port: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch {
    throw new Failure(usage);
  }
}

async function run(command: string, args: string[], flags: Flags, port: number | undefined) {
  switch (command) {
    case "show":
      return show(args[0], flags);
    case "share":
      return share(args[0], flags);
    case "open":
      return open();
    case "scan":
      return scanCommand();
    case "list":
      return list(flags);
    case "stats":
      return stats(args, flags);
    case "config":
      return config(args);
    case "backup":
      return backup(args[0]!);
    case "restore":
      return restore(args[0]!);
    case "install":
      return install(port);
    case "uninstall":
      return uninstall();
    default:
      return doctor();
  }
}

async function main(argv: string[]): Promise<number> {
  try {
    const usage = () => s.usage(PRODUCT_NAME);
    const { values, positionals } = readArguments(argv, usage());
    if (values.help) {
      console.log(usage());
      return 0;
    }
    let idleHours: number | undefined;
    if (values["idle-hours"] !== undefined) {
      const parsed = parseSetting("idleHours", values["idle-hours"]);
      if (parsed === null) throw new Failure(s.idleRange);
      idleHours = parsed;
    }
    const port = values.port === undefined ? undefined : Number(values.port);
    if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw new Failure(usage());
    const [command, ...args] = positionals;
    if (command === undefined || !Object.hasOwn(ARGUMENTS, command)) throw new Failure(usage());
    const [least, most] = ARGUMENTS[command]!;
    if (args.length < least || args.length > most) throw new Failure(usage());
    const flags: Flags = { idleHours, all: !!values.all };
    const status = await run(command, args, flags, port);
    // With the hook added, reading also picks up what was missed while Docker was closed.
    if (["show", "share", "list", "stats"].includes(command) && hookState() === "added") startCollector();
    return status;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof Unreachable) console.error(s.unreachable(PRODUCT_NAME));
    else if (error instanceof Outdated) console.error(s.outdated(PRODUCT_NAME));
    else if (error instanceof ApiError) console.error(s.appError(reason));
    else console.error(error instanceof Failure ? reason : s.readFailed(reason));
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
