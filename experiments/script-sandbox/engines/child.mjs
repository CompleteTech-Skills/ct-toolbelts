// Runs a worker in a separate Node process and talks to it in JSON lines.
// worker: "quickjs" keeps QuickJS as the first wall.
// worker: "raw" gives the script all of Node, to test the outer wall alone.
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));

// The limits that a worker may name. "calls" and "cancelled" are the host's.
const WORKER_LIMITS = new Set(["time", "memory", "output", "stuck", "engine"]);

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// Returns the message if every field has the expected type, or null. A script
// that broke out of the engine can send any line it likes.
function readMessage(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  switch (message?.type) {
    case "call": {
      const { type, id, name, json } = message;
      const good =
        Number.isSafeInteger(id) &&
        typeof name === "string" &&
        typeof json === "string";
      return good ? { type, id, name, json } : null;
    }
    case "log": {
      const { type, text } = message;
      return typeof text === "string" ? { type, text } : null;
    }
    case "done": {
      const { type, ok, json, limit, error } = message;
      if (ok === true) {
        return typeof json === "string" ? { type, ok, json } : null;
      }
      const good =
        ok === false &&
        typeof error === "string" &&
        (limit === undefined || WORKER_LIMITS.has(limit));
      return good ? { type, ok, limit, error } : null;
    }
    default:
      return null;
  }
}

function nodeFlags(base, limits) {
  const megabytes = Math.ceil(limits.memoryBytes / 1024 / 1024);
  return [
    "--permission",
    `--allow-fs-read=${base}`,
    `--max-old-space-size=${megabytes}`,
    // A cap on every WebAssembly memory in the process, in 64 KiB pages.
    `--wasm-max-mem-pages=${megabytes * 32}`,
    "--no-warnings",
  ];
}

function bwrapCommand(worker, limits) {
  const memory = limits.memoryBytes * 4;
  const binds = ["/lib", "/lib64", "/usr/lib", "/usr/lib64"]
    .filter((path) => existsSync(path))
    .flatMap((path) => ["--ro-bind", path, path]);
  return [
    "systemd-run",
    [
      "--user",
      "--scope",
      "--quiet",
      "--slice-inherit",
      "-p",
      `MemoryMax=${memory}`,
      "-p",
      "MemorySwapMax=0",
      "-p",
      "TasksMax=64",
      "--",
      "bwrap",
      "--unshare-all",
      "--unshare-user",
      "--disable-userns",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
      "--cap-drop",
      "ALL",
      ...binds,
      "--ro-bind",
      process.execPath,
      "/node",
      "--ro-bind",
      root,
      "/app",
      "--chdir",
      "/app",
      "/node",
      ...nodeFlags("/app", limits),
      `/app/engines/${worker}-worker.mjs`,
    ],
  ];
}

export function childEngine({ worker, bwrap }) {
  return async function run({ code, call, log, limits, onStop }) {
    const [command, args] = bwrap
      ? bwrapCommand(worker, limits)
      : [
          process.execPath,
          [
            ...nodeFlags(root, limits),
            join(root, "engines", `${worker}-worker.mjs`),
          ],
        ];
    // systemd-run needs its bus address. bwrap clears the variables again.
    const env = {};
    for (const name of bwrap
      ? ["PATH", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]
      : ["SystemRoot"]) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const child = spawn(command, args, {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    return new Promise((resolve) => {
      let settled = false;
      let buffer = "";
      let timer;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // The worker is never reused, and it is never asked to stop politely.
        child.kill("SIGKILL");
        resolve(outcome);
      };
      const stop = (limit, error) => finish({ ok: false, limit, error });
      // The inner engine has the shorter limit, so it normally answers first.
      const killAfter = limits.timeMs + (limits.startMs ?? 1000);
      timer = setTimeout(
        () =>
          finish({
            ok: false,
            limit: "time",
            killed: true,
            error: "The script ran out of time.",
          }),
        killAfter,
      );
      onStop((error) => stop(error.limit, error.message));
      child.on("error", (error) => stop("start", error.message));
      child.on("close", (exit, signal) =>
        stop("engine", `The script process ended early (${signal ?? exit}).`),
      );
      child.stdin.on("error", () => {});
      const write = (message) => {
        if (!settled) child.stdin.write(`${JSON.stringify(message)}\n`);
      };
      const receive = (line) => {
        const message = readMessage(line);
        const bad = () => stop("engine", "The script process sent bad data.");
        if (!message) return bad();
        if (message.type === "call") {
          call(message.name, message.json).then((reply) =>
            write({ type: "reply", id: message.id, ...reply }),
          );
        } else if (message.type === "log") {
          log(message.text);
        } else if (!message.ok) {
          const { limit, error } = message;
          finish({ ok: false, limit, error: error.slice(0, 2000) });
        } else if (message.json.length > limits.outputChars) {
          // The engine checks this too, but the engine may be the broken part.
          stop("output", "The script returned too much.");
        } else if (!isJson(message.json)) {
          bad();
        } else {
          finish({ ok: true, json: message.json });
        }
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        let end;
        while (!settled && (end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          receive(line);
        }
        // JSON can escape one character as six, so allow for that.
        if (buffer.length > limits.outputChars * 7) {
          stop("output", "The script sent too much data.");
        }
      });
      write({ type: "run", code, limits });
    });
  };
}
