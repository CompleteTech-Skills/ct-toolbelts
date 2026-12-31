import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runScanners } from "../packages/core/src/scan-runner.ts";
import { runProgram } from "../packages/core/src/scanner-process.ts";

const result = (overrides = {}) => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  networkBlocked: true,
  ...overrides,
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "scan-runner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  await writeFile(join(root, "nested", "tool.ts"), "export {}\n");
  return { path: root, files: ["SKILL.md", "nested/tool.ts"] };
}

function scanner(overrides = {}) {
  return {
    id: "sample",
    version: "1.2.3",
    versionArgs: ["--version"],
    program: "scanner",
    offline: true,
    timeoutMs: 1000,
    okExitCodes: [0],
    args: (folder) => [folder],
    parse: () => [],
    ...overrides,
  };
}

function runWith(scan, overrides = {}) {
  return async ({ args }) =>
    args[0] === "--version"
      ? result({ stdout: "1.2.3\n" })
      : typeof scan === "function"
        ? scan(args)
        : result(scan);
}

test("high finding fails while low finding remains listed and passes", async (t) => {
  const folder = await fixture(t);
  const low = await runScanners(
    folder,
    [
      scanner({
        parse: () => [
          {
            severity: "low",
            type: "pattern",
            rule: "r",
            file: null,
            line: null,
            matched: null,
            message: "low",
          },
        ],
      }),
    ],
    runWith(result()),
  );
  assert.equal(low.evidence, "passed");
  assert.equal(low.summary, "known patterns found");
  assert.equal(low.findings.length, 1);

  const high = await runScanners(
    folder,
    [
      scanner({
        parse: () => [
          {
            severity: "high",
            type: "pattern",
            rule: "r",
            file: null,
            line: null,
            matched: null,
            message: "high",
          },
        ],
      }),
    ],
    runWith(result()),
  );
  assert.equal(high.evidence, "failed");
});

test("scanner failures are recorded and remaining scanners still run", async (t) => {
  const folder = await fixture(t);
  const calls = [];
  const report = await runScanners(
    folder,
    [
      scanner({ id: "crash", program: "crash" }),
      scanner({ id: "timeout", program: "timeout" }),
      scanner({ id: "missing", program: "missing" }),
      scanner({ id: "remaining", program: "remaining" }),
    ],
    async ({ program, args }) => {
      calls.push(program);
      if (args[0] === "--version") return result({ stdout: "1.2.3" });
      if (program === "crash") return result({ exitCode: 2 });
      if (program === "timeout")
        return result({ exitCode: null, timedOut: true });
      if (program === "missing")
        return result({ exitCode: null, stderr: "spawn ENOENT" });
      return result();
    },
  );
  assert.equal(report.evidence, "failed");
  assert.deepEqual(
    report.failures.map((f) => f.scanner),
    ["crash", "timeout", "missing"],
  );
  assert.equal(calls.includes("remaining"), true);
});

test("a scanner that is not installed is reported as missing", async (t) => {
  const folder = await fixture(t);
  for (const [exitCode, stderr, expected] of [
    [null, "spawn x ENOENT", /program is missing\. Install it/],
    [127, "unshare: failed to execute x: No such file", /program is missing/],
    [127, "sh: x: not found", /program is missing/],
    [127, "something else", /did not match the pinned/],
    [1, "module not found", /did not match the pinned/],
    [null, "killed", /crashed/],
  ]) {
    const { evidence, failures } = await runScanners(
      folder,
      [scanner()],
      async () => result({ exitCode, stderr }),
    );
    assert.equal(evidence, "failed");
    assert.match(failures[0].reason, expected);
  }
});

test("version mismatch, unreadable output, and unknown severity fail", async (t) => {
  const folder = await fixture(t);
  const mismatch = await runScanners(folder, [scanner()], async ({ args }) =>
    args[0] === "--version" ? result({ stdout: "1.2.4" }) : result(),
  );
  assert.equal(mismatch.evidence, "failed");
  assert.match(mismatch.failures[0].reason, /version/);

  const unreadable = await runScanners(folder, [scanner()], async ({ args }) =>
    args[0] === "--version"
      ? result({ stdout: "1.2.3" })
      : result({ stdout: "\ufffd" }),
  );
  assert.equal(unreadable.evidence, "failed");
  assert.match(unreadable.failures[0].reason, /output/);

  const unknown = await runScanners(
    folder,
    [
      scanner({
        parse: () => [
          {
            severity: "urgent",
            type: "x",
            rule: "x",
            file: null,
            line: null,
            matched: null,
            message: "x",
          },
        ],
      }),
    ],
    runWith(result()),
  );
  assert.equal(unknown.evidence, "failed");
});

test("clean output never clears another scanner finding", async (t) => {
  const folder = await fixture(t);
  const report = await runScanners(
    folder,
    [
      scanner({
        id: "flag",
        parse: () => [
          {
            severity: "critical",
            type: "x",
            rule: "x",
            file: null,
            line: null,
            matched: null,
            message: "flag",
          },
        ],
      }),
      scanner({ id: "clean" }),
    ],
    runWith(result()),
  );
  assert.equal(report.evidence, "failed");
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].scanner, "flag");
});

test("changed files and duplicate scanner ids fail; no scanners are disabled", async (t) => {
  const folder = await fixture(t);
  const changed = await runScanners(folder, [scanner()], async ({ args }) => {
    if (args[0] === "--version") return result({ stdout: "1.2.3" });
    await writeFile(join(folder.path, "SKILL.md"), "changed\n");
    return result();
  });
  assert.equal(changed.evidence, "failed");
  assert.match(changed.failures[0].reason, /changed/i);
  assert.equal(
    await readFile(join(folder.path, "SKILL.md"), "utf8"),
    "changed\n",
  );

  const duplicates = await runScanners(
    folder,
    [scanner(), scanner()],
    runWith(result()),
  );
  assert.equal(duplicates.evidence, "failed");
  assert.match(duplicates.failures[0].reason, /duplicate/i);

  const disabled = await runScanners(folder, [], runWith(result()));
  assert.equal(disabled.evidence, "disabled");
  assert.equal(disabled.summary, "not scanned");
});

test("process runner enforces output limit and reports timeout", async () => {
  const limit = await runProgram({
    program: process.execPath,
    args: ["-e", "process.stdout.write('x'.repeat(11 * 1024 * 1024))"],
    timeoutMs: 5000,
    blockNetwork: false,
  });
  assert.equal(
    limit.stdout.length + limit.stderr.length <= 10 * 1024 * 1024,
    true,
  );
  assert.equal(limit.exitCode, null);

  const timeout = await runProgram({
    program: process.execPath,
    args: ["-e", "setTimeout(() => {}, 5000)"],
    timeoutMs: 50,
    blockNetwork: false,
  });
  assert.equal(timeout.timedOut, true);
  assert.equal(timeout.exitCode, null);
});

test(
  "timeout finishes with a descendant holding stdout and runs the next scanner",
  { timeout: 12000 },
  async (t) => {
    const folder = await fixture(t);
    let helperPid;
    let remainingRan = false;
    const started = Date.now();
    try {
      const report = await runScanners(
        folder,
        [
          scanner({ id: "timeout", offline: false }),
          scanner({ id: "remaining", offline: false }),
        ],
        async ({ args }) => {
          if (args[0] === "--version") return result({ stdout: "1.2.3" });
          if (remainingRan) throw new Error("unexpected scan");
          if (helperPid) {
            remainingRan = true;
            return result();
          }
          const outcome = await runProgram({
            program: process.execPath,
            args: [
              "-e",
              `
            const { spawn } = require('node:child_process');
              const helper = spawn(process.execPath, ['-e', 'console.log(process.pid); setTimeout(() => {}, 5000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
            helper.on('spawn', () => setTimeout(() => process.exit(0), 100));
          `,
            ],
            timeoutMs: 800,
            blockNetwork: false,
          });
          helperPid = Number(outcome.stdout.trim());
          assert.ok(helperPid > 0, "helper must have inherited stdout");
          return outcome;
        },
      );
      assert.equal(report.evidence, "failed");
      assert.match(report.failures[0].reason, /timed out/);
      assert.equal(remainingRan, true);
      assert.ok(
        Date.now() - started < 4000,
        "completion must not wait for the helper to exit",
      );
    } finally {
      if (helperPid) {
        try {
          process.kill(helperPid);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    }
  },
);

async function assertInventoryChange(folder, change) {
  const report = await runScanners(
    folder,
    [scanner()],
    runWith(async () => {
      await change();
      return result();
    }),
  );
  assert.equal(report.evidence, "failed");
  assert.equal(
    report.failures.some((failure) => failure.scanner === "folder"),
    true,
  );
}

test("folder inventory detects additions", async (t) => {
  for (const change of [
    async (root) => writeFile(join(root, "extra.txt"), "extra"),
    async (root) => mkdir(join(root, "new-directory")),
  ]) {
    const folder = await fixture(t);
    await assertInventoryChange(folder, () => change(folder.path));
  }
  const folder = await fixture(t);
  await writeFile(join(folder.path, "extra.txt"), "extra");
  assert.equal(
    (await runScanners(folder, [], runWith(result()))).evidence,
    "failed",
  );
});

test("folder inventory detects a file replaced with a symlink", async (t) => {
  const folder = await fixture(t);
  const probe = join(folder.path, "link-probe");
  try {
    await symlink("SKILL.md", probe);
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(error.code)) {
      t.skip(`Symlink creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }
  await rm(probe);
  await assertInventoryChange(folder, async () => {
    await rm(join(folder.path, "nested", "tool.ts"));
    await symlink("../SKILL.md", join(folder.path, "nested", "tool.ts"));
  });
});

test(
  "folder inventory detects Unix file and directory mode changes",
  { skip: process.platform === "win32" },
  async (t) => {
    for (const name of ["SKILL.md", "nested"]) {
      const folder = await fixture(t);
      const path = join(folder.path, name);
      const mode = (await stat(path)).mode & 0o777;
      await assertInventoryChange(folder, () => chmod(path, mode ^ 0o010));
    }
  },
);

test(
  "folder inventory detects Windows file writable attribute changes",
  { skip: process.platform !== "win32" },
  async (t) => {
    const folder = await fixture(t);
    const path = join(folder.path, "SKILL.md");
    await chmod(path, 0o666);
    try {
      await assertInventoryChange(folder, () => chmod(path, 0o444));
    } finally {
      await chmod(path, 0o666);
    }
  },
);

test("offline scanners require isolation for both version and scan", async (t) => {
  const folder = await fixture(t);
  for (const failingPhase of ["version", "scan"]) {
    const calls = [];
    const report = await runScanners(folder, [scanner()], async ({ args }) => {
      const phase = args[0] === "--version" ? "version" : "scan";
      calls.push(phase);
      return result({
        stdout: phase === "version" ? "1.2.3" : "",
        networkBlocked: phase !== failingPhase,
      });
    });
    assert.equal(report.evidence, "failed");
    assert.match(report.failures[0].reason, /isolation/);
    assert.equal(calls.length, failingPhase === "version" ? 1 : 2);
  }
  const online = await runScanners(
    folder,
    [scanner({ offline: false })],
    async ({ args }) =>
      result({
        stdout: args[0] === "--version" ? "1.2.3" : "",
        networkBlocked: false,
      }),
  );
  assert.equal(online.evidence, "passed");
});

test("unavailable isolation does not launch the requested program", async (t) => {
  const folder = await fixture(t);
  const marker = join(folder.path, "marker");
  const previousPath = process.env.PATH;
  process.env.PATH = folder.path;
  try {
    const outcome = await runProgram({
      program: process.execPath,
      args: [
        "-e",
        "require('node:fs').writeFileSync(process.argv[1], 'ran')",
        marker,
      ],
      timeoutMs: 1000,
      blockNetwork: true,
    });
    assert.equal(outcome.networkBlocked, false);
    assert.equal(outcome.exitCode, null);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
});
