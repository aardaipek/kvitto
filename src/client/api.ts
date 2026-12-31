/** Requests to the app on this computer. */
import { request } from "node:http";
import { APP_VERSION, CONTRACT } from "../version.js";

/** The app could not be reached: not installed, stopped, or Docker is not running. */
export class Unreachable extends Error {}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class Outdated extends Error {}

export class Api {
  constructor(private readonly config: { port: number; key: string }) {}

  send(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<Buffer> {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const sent = request(
        {
          host: "127.0.0.1",
          port: this.config.port,
          method,
          path,
          timeout: timeoutMs,
          headers: {
            authorization: `Bearer ${this.config.key}`,
            ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
          },
        },
        (response) => {
          const parts: Buffer[] = [];
          response.on("data", (part) => parts.push(part));
          response.on("error", (error) => reject(new Unreachable(error.message)));
          response.on("end", () => {
            const all = Buffer.concat(parts);
            const status = response.statusCode ?? 0;
            if (status === 200) return resolve(all);
            let message = `HTTP ${status}`;
            try {
              message = JSON.parse(all.toString("utf8")).error ?? message;
            } catch {
              // Not the app's answer.
            }
            reject(new ApiError(status, message));
          });
        },
      );
      sent.on("timeout", () => sent.destroy(new Error("timed out")));
      sent.on("error", (error) => reject(new Unreachable(error.message)));
      sent.end(data);
    });
  }

  async json<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return JSON.parse((await this.send(method, path, body, timeoutMs)).toString("utf8")) as T;
  }

  /** Quick to fail: it decides whether anything else is tried. */
  async status(timeoutMs = 500) {
    const status = await this.json<{
      contract: number;
      version: string;
      receipts: number;
      lastCollectedMs: number | null;
    }>("GET", "/v1/status", undefined, timeoutMs);
    // The answers of another version may not have what this command reads.
    if (status.contract !== CONTRACT || status.version !== APP_VERSION) throw new Outdated();
    return status;
  }
}
