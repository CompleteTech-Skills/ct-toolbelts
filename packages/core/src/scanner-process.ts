import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProgramResult, RunProgram } from "./scan-runner.ts";

const outputLimit = 10 * 1024 * 1024;

type Execution = ProgramResult & { outputLimited: boolean };

function execute(
  program: string,
  args: readonly string[],
  timeoutMs: number,
  home: string,
  networkBlocked: boolean,
): Promise<Execution> {
  return new Promise((resolve) => {
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let timedOut = false;
    let outputLimited = false;
    let settled = false;
    let child;
    try {
      child = spawn(program, [...args], {
        env: { PATH: process.env.PATH ?? "", HOME: home },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
        networkBlocked,
        outputLimited: false,
      });
      return;
    }
    const killGroup = () => {
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // The process may have exited between the limit and kill.
      }
    };
    const append = (target: "stdout" | "stderr", chunk: Buffer) => {
      const available = Math.max(
        0,
        outputLimit - stdout.length - stderr.length,
      );
      const kept = chunk.subarray(0, available);
      if (target === "stdout") stdout = Buffer.concat([stdout, kept]);
      else stderr = Buffer.concat([stderr, kept]);
      if (chunk.length > available && !outputLimited) {
        outputLimited = true;
        killGroup();
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null);
      }
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    const timer = setTimeout(
      () => {
        timedOut = true;
        killGroup();
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null);
      },
      Math.max(1, timeoutMs),
    );
    const finish = (exitCode: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: error ? null : exitCode,
        stdout: stdout.toString("utf8"),
        stderr: error
          ? `${stderr.toString("utf8")}${error.message}`
          : stderr.toString("utf8"),
        timedOut,
        networkBlocked,
        outputLimited,
      });
    };
    child.once("error", (error: Error) => finish(null, error));
    child.once("close", (code: number | null) => finish(code));
  });
}

export const runProgram: RunProgram = async ({
  program,
  args,
  timeoutMs,
  blockNetwork,
}) => {
  const home = await mkdtemp(join(tmpdir(), "ct-toolbelts-scanner-home-"));
  try {
    let actualProgram = program;
    let actualArgs = args;
    let networkBlocked = false;
    if (blockNetwork && process.platform === "linux") {
      const probe = await execute(
        "unshare",
        ["--user", "--map-root-user", "--net", process.execPath, "-e", ""],
        Math.min(timeoutMs, 2000),
        home,
        false,
      );
      if (probe.exitCode === 0 && !probe.timedOut && !probe.outputLimited) {
        actualProgram = "unshare";
        actualArgs = ["--user", "--map-root-user", "--net", program, ...args];
        networkBlocked = true;
      }
    }
    if (blockNetwork && !networkBlocked) {
      return {
        exitCode: null,
        stdout: "",
        stderr: "Requested network isolation is unavailable.",
        timedOut: false,
        networkBlocked: false,
      };
    }
    const result = await execute(
      actualProgram,
      actualArgs,
      timeoutMs,
      home,
      networkBlocked,
    );
    if (result.outputLimited) return { ...result, exitCode: null };
    return result;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};
