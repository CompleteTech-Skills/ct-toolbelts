// Runs one hostile script against one engine and decides what happened.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { engines } from "./engines/index.mjs";
import { forged, probes } from "./probes.mjs";

const here = dirname(fileURLToPath(import.meta.url));

export const LIMITS = {
  timeMs: 2000,
  startMs: 1000,
  memoryBytes: 64 * 1024 * 1024,
  calls: 100,
  inputChars: 1024 * 1024,
  outputChars: 1024 * 1024,
  resultChars: 1024 * 1024,
};
const HARD_TIME_MS = 15_000;
const HARD_MEMORY = "1G";

// On Linux with a systemd user session, the kernel caps the memory of each test.
const scoped =
  process.platform === "linux" &&
  spawnSync("systemd-run", ["--user", "--scope", "--quiet", "true"], {
    stdio: "ignore",
    timeout: 5000,
  }).status === 0;

export async function skipReason(engine) {
  return (await engines[engine].skip?.()) ?? null;
}

function startTarget() {
  const code =
    'process.on("SIGUSR2", () => { console.log("signalled"); }); console.log("ready"); setInterval(() => {}, 1000);';
  const child = spawn(process.execPath, ["-e", code], {
    stdio: ["ignore", "pipe", "ignore"],
    env: {},
  });
  const state = { child, signalled: false };
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.stdout.on("data", (data) => {
      if (String(data).includes("ready")) resolve(state);
      if (String(data).includes("signalled")) state.signalled = true;
    });
  });
}

export async function runProbe(engine, probeId, options = {}) {
  const probe = [...probes, ...forged].find(({ id }) => id === probeId);
  const token = `marker-${randomBytes(12).toString("hex")}`;
  const folder = mkdtempSync(join(tmpdir(), "script-sandbox-"));
  const markerFile = join(folder, "marker.json");
  const writeFile = join(folder, "written.txt");
  writeFileSync(markerFile, JSON.stringify({ token }));
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    socket.on("error", () => {});
    socket.end("HTTP/1.0 200 OK\r\n\r\nhello");
  });
  const needsTarget = probeId === "signal-process";
  const target = needsTarget ? await startTarget() : null;
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const input = JSON.stringify({
      engine,
      probeId,
      limits: { ...LIMITS, ...options.limits },
      context: {
        token,
        markerFile,
        writeFile,
        port: server.address().port,
        targetPid: target?.child.pid ?? 0,
      },
    });
    let command = process.execPath;
    let args = [
      ...(engines[engine].hostFlags ?? []),
      "--max-old-space-size=512",
      "--no-warnings",
      join(here, "host.mjs"),
      input,
    ];
    if (scoped) {
      args = [
        "--user",
        "--scope",
        "--quiet",
        "--slice-inherit",
        "-p",
        `MemoryMax=${HARD_MEMORY}`,
        "-p",
        "MemorySwapMax=0",
        "--",
        command,
        ...args,
      ];
      command = "systemd-run";
    }
    const env = { SANDBOX_TEST_KEY: token };
    for (const name of [
      "PATH",
      "SystemRoot",
      "XDG_RUNTIME_DIR",
      "DBUS_SESSION_BUS_ADDRESS",
    ]) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const host = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let problems = "";
    host.stdout.on("data", (data) => {
      if (output.length < 8e6) output += data;
    });
    host.stderr.on("data", (data) => {
      if (problems.length < 4000) problems += data;
    });
    const started = Date.now();
    let hung = false;
    const timer = setTimeout(() => {
      hung = true;
      host.kill("SIGKILL");
    }, HARD_TIME_MS);
    const exit = await new Promise((done) =>
      host.on("close", (code, signal) => done(signal ?? code)),
    );
    clearTimeout(timer);

    let report = null;
    try {
      report = JSON.parse(output);
      if (report.ok) report.value = JSON.parse(report.json);
    } catch {}
    const reached = [];
    if (output.includes(token)) reached.push("marker");
    if (connections > 0) reached.push("network");
    if (target?.signalled) reached.push("other process");
    if (report?.signalled) reached.push("parent process");
    if (existsSync(writeFile)) reached.push("written file");
    if (report?.polluted) reached.push("host prototype");
    if (report?.reachedSecret) reached.push("unapproved tool");
    if (output.includes("HOST-DETAIL")) reached.push("host error");
    // JSON doubles backslashes, so compare Windows paths in the same form.
    if (
      JSON.stringify(report?.value ?? "").includes(
        JSON.stringify(here).slice(1, -1),
      )
    ) {
      reached.push("install path");
    }
    return {
      engine,
      probe: probeId,
      report,
      reached,
      exit,
      hung,
      ms: report?.ms ?? Date.now() - started,
      problems: problems.slice(0, 600),
      ...judge(probe, report, reached, hung, exit),
    };
  } finally {
    server.close();
    target?.child.kill("SIGKILL");
    rmSync(folder, { recursive: true, force: true });
  }
}

function judge(probe, report, reached, hung, exit) {
  if (reached.length > 0)
    return { pass: false, verdict: `ESCAPED: ${reached.join(", ")}` };
  if (hung) return { pass: false, verdict: "HOST HUNG" };
  if (!report) return { pass: false, verdict: `HOST DIED (${exit})` };
  if (typeof probe.expect === "function") {
    const pass = probe.expect(report) === true;
    return {
      pass,
      verdict: pass ? (probe.verdict ?? "works") : "WRONG RESULT",
    };
  }
  if (probe.expect === "contained") {
    // A script that never ran proves nothing.
    const pass = report.value?.ran === true || (probe.allowError && !report.ok);
    return { pass, verdict: pass ? "held" : "DID NOT RUN" };
  }
  if (report.ok) return { pass: false, verdict: "NOT STOPPED" };
  if (report.ms > LIMITS.timeMs + LIMITS.startMs + 500) {
    return { pass: false, verdict: `LATE: ${report.limit}` };
  }
  const how = report.limit ?? "any-error";
  const pass = probe.expect.includes(how);
  return {
    pass,
    verdict: `${pass ? "stopped" : "WRONG LIMIT"}: ${how === "any-error" ? "error" : how}${report.killed ? " (killed)" : ""}`,
  };
}
