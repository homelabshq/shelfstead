import { spawn, type ChildProcess } from "child_process";
import { randomBytes } from "crypto";
import { createServer, type AddressInfo } from "net";
import { getSetting } from "./settings.js";
import { TemporaryError } from "./temporary-error.js";

const ARGS = [
  "--no-conf",
  "--quiet",
  "--enable-rpc",
  "--rpc-max-request-size=64M", // Piece checksums of large files take megabytes
  "--rpc-save-upload-metadata=false",
  `--stop-with-process=${process.pid}`,
  "--max-concurrent-downloads=100", // The queue in downloader.ts sets the limit
  "--split=8",
  "--max-connection-per-server=2",
  "--min-split-size=4M",
  "--connect-timeout=15",
  "--timeout=60",
  "--max-tries=5",
  "--retry-wait=5",
  "--file-allocation=none",
  "--auto-file-renaming=false",
  "--auto-save-interval=10",
];

interface Daemon {
  child: ChildProcess;
  exited: Promise<void>;
  call: <T>(method: string, ...params: unknown[]) => Promise<T>;
}

let daemon: Promise<Daemon> | null = null;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** aria2's limit in bytes per second; 0 means unlimited */
function speedLimit(): string {
  return String(Math.round(Number(getSetting("speedLimit")) * 1024 * 1024));
}

async function launch(): Promise<Daemon> {
  const port = await getFreePort();
  const secret = randomBytes(16).toString("hex");
  const child = spawn(
    "aria2c",
    [
      ...ARGS,
      `--rpc-listen-port=${port}`,
      `--rpc-secret=${secret}`,
      `--max-overall-download-limit=${speedLimit()}`,
    ],
    { stdio: "ignore" }
  );

  let failure: string | null = null;
  const exited = new Promise<void>((resolve) => {
    child.on("error", (err) => {
      failure = `Could not run aria2: ${err.message}`;
      resolve();
    });
    child.on("exit", () => {
      failure ??= "aria2 stopped unexpectedly";
      resolve();
    });
  });
  void exited.then(() => {
    daemon = null; // The next download starts a new one
  });

  const call = async <T>(method: string, ...params: unknown[]): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${port}/jsonrpc`, {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        method: `aria2.${method}`,
        params: [`token:${secret}`, ...params],
      }),
      signal: AbortSignal.timeout(30_000),
    }).catch((err: Error) => {
      throw new TemporaryError(failure ?? `aria2 does not respond: ${err.message}`);
    });
    const { result, error } = (await response.json()) as {
      result: T;
      error?: { message: string };
    };
    if (error) throw new Error(error.message);
    return result;
  };

  for (let attempt = 0; ; attempt++) {
    try {
      await call("getVersion");
      return { child, exited, call };
    } catch (err) {
      if (failure || attempt >= 100) {
        child.kill();
        throw failure ? new Error(failure) : err;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function getDaemon(): Promise<Daemon> {
  daemon ??= launch().catch((err) => {
    daemon = null;
    throw err;
  });
  return daemon;
}

/** For everything about existing transfers, which end with their daemon */
async function getRunningDaemon(): Promise<Daemon> {
  if (!daemon) throw new TemporaryError("aria2 stopped unexpectedly");
  return daemon;
}

export interface TransferStatus {
  state: "active" | "waiting" | "paused" | "error" | "complete" | "removed";
  bytesDone: number;
  bytesPerSecond: number;
  /** Comparing the file with its checksum, bytesDone tells how far */
  isChecking: boolean;
  error: Error;
}

// Codes from the manual of aria2
const CHECKSUM_ERROR = 32;
/** The servers have another file, or something is wrong with the disk */
const LASTING_ERRORS = [8, 9, 13, 14, 15, 16, 17, 18, CHECKSUM_ERROR];

function describeError(code: number, message: string): Error {
  const text = /^(No URI available|Invalid checksum)/.test(message)
    ? "No server could provide an intact copy of the file. Try again later."
    : message || `aria2 error ${code}`;
  // Without checksums per piece, trying again would download everything again
  const isLasting =
    LASTING_ERRORS.includes(code) || message.startsWith("Invalid checksum");
  // The rest includes damaged pieces, as aria2 reports these like lost connections
  return isLasting ? new Error(text) : new TemporaryError(text);
}

/** Start the download a metalink document describes. Returns its aria2 id. */
export async function addTransfer(
  metalink: string,
  dir: string,
  checkExisting: boolean
): Promise<string> {
  const { call } = await getDaemon();
  const [gid] = await call<string[]>(
    "addMetalink",
    Buffer.from(metalink).toString("base64"),
    { dir, "check-integrity": String(checkExisting) }
  );
  return gid;
}

export async function getTransfer(gid: string): Promise<TransferStatus> {
  const { call } = await getRunningDaemon();
  const status = await call<Record<string, string>>("tellStatus", gid, [
    "status",
    "completedLength",
    "verifiedLength", // Only present while the file is being checked
    "downloadSpeed",
    "errorCode",
    "errorMessage",
  ]);
  return {
    state: status.status as TransferStatus["state"],
    bytesDone: Number(status.verifiedLength ?? status.completedLength),
    bytesPerSecond: Number(status.downloadSpeed),
    isChecking: status.verifiedLength !== undefined,
    error: describeError(Number(status.errorCode), status.errorMessage ?? ""),
  };
}

/** Bytes per second a running transfer gets from each address it uses */
export async function getMirrorSpeeds(gid: string): Promise<Map<string, number>> {
  const { call } = await getRunningDaemon();
  const files = await call<
    { servers: { uri: string; downloadSpeed: string }[] }[]
  >("getServers", gid);
  const speeds = new Map<string, number>();
  for (const { uri, downloadSpeed } of files.flatMap((file) => file.servers)) {
    speeds.set(uri, (speeds.get(uri) ?? 0) + Number(downloadSpeed));
  }
  return speeds;
}

/** Stop a transfer and wait until aria2 no longer touches its files */
export async function removeTransfer(gid: string): Promise<void> {
  if (!daemon) return; // Nothing touches the files any more
  const { call } = await getRunningDaemon();
  await call("forceRemove", gid).catch(() => {}); // Fails if it just finished
  for (let i = 0; i < 100; i++) {
    const { state } = await getTransfer(gid);
    if (state !== "active" && state !== "waiting") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await forgetTransfer(gid);
}

export async function forgetTransfer(gid: string): Promise<void> {
  if (!daemon) return;
  const { call } = await getRunningDaemon();
  await call("removeDownloadResult", gid).catch(() => {});
}

/** Apply a changed speed limit to running downloads */
export async function applySpeedLimit(): Promise<void> {
  if (!daemon) return; // Set on the next launch
  const { call } = await daemon;
  await call("changeGlobalOption", {
    "max-overall-download-limit": speedLimit(),
  });
}

/** Let aria2 save the state of its downloads and exit */
export async function stopAria2(): Promise<void> {
  const running = await daemon?.catch(() => null);
  if (!running) return;
  running.child.kill("SIGTERM");
  const timeout = setTimeout(() => running.child.kill("SIGKILL"), 5000);
  await running.exited;
  clearTimeout(timeout);
}
