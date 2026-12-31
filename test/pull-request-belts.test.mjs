import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  readFile,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { checkPullRequestBelts } from "../packages/core/src/pull-request-belts.ts";

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const workflowPath = join(root, ".github", "workflows", "belt-check.yml");
const checksWorkflowPath = join(root, ".github", "workflows", "checks.yml");
const scriptPath = join(root, ".github", "scripts", "belt-check.mjs");

const enc = new TextEncoder();
const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const OID_1 = "1111111111111111111111111111111111111111";
const OID_2 = "2222222222222222222222222222222222222222";

const validBelt = [
  "format_version: 1",
  "name: sample",
  'version: "1.0.0"',
  "license: CC-BY-4.0",
  "items:",
  "  - kind: tool",
  "    server: sample",
  "    url: https://example.org/mcp",
  "    tools:",
  "      - name: inspect",
  `        fingerprint: sha256:${"a".repeat(64)}`,
  "",
].join("\n");

function treeRecord(mode, type, oid, size, path) {
  const meta = `${mode} ${type} ${oid} ${String(size).padStart(7, " ")}`;
  return enc.encode(`${meta}\t${path}\0`);
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function makeFakeGit({ rev = HEAD_SHA, tree = new Uint8Array(), blobs = {} }) {
  const calls = [];
  const git = async (args) => {
    calls.push([...args]);
    if (args[0] === "fetch") return new Uint8Array();
    if (args[0] === "rev-parse") return enc.encode(`${rev}\n`);
    if (args[0] === "ls-tree") return tree;
    if (args[0] === "cat-file") {
      const oid = args[2];
      if (!(oid in blobs)) throw new Error(`Missing blob ${oid}`);
      return blobs[oid];
    }
    throw new Error(`Unexpected git command: ${args.join(" ")}`);
  };
  return { calls, git };
}

function assertAllLinesSafe(lines) {
  for (const line of lines) {
    assert.ok(line.startsWith("- "), `line must start with "- ": ${line}`);
    assert.equal(
      /[\r\n]/.test(line),
      false,
      `line must be single-line: ${line}`,
    );
  }
}

test("rejects invalid pull request numbers and SHAs before calling git", async () => {
  const { calls, git } = makeFakeGit({});
  for (const badNumber of [
    "",
    "0",
    "01",
    "-5",
    "12345678901",
    "12a",
    "1/head",
    " 1",
  ]) {
    await assert.rejects(
      checkPullRequestBelts({ number: badNumber, headSha: HEAD_SHA, git }),
    );
  }
  for (const badSha of [
    "",
    HEAD_SHA.toUpperCase(),
    HEAD_SHA.slice(0, 39),
    `${HEAD_SHA}a`,
    "g".repeat(40),
  ]) {
    await assert.rejects(
      checkPullRequestBelts({ number: "42", headSha: badSha, git }),
    );
  }
  assert.equal(calls.length, 0);
});

test("runs only safe read-only git commands and accepts valid belts and docs", async () => {
  const beltBytes = enc.encode(validBelt);
  const tree = concatBytes([
    treeRecord("100644", "blob", OID_1, 100, "belts/LICENSING.md"),
    treeRecord("100644", "blob", OID_1, 200, "belts/README.md"),
    treeRecord(
      "100644",
      "blob",
      OID_2,
      beltBytes.byteLength,
      "belts/sample.yaml",
    ),
  ]);
  const { calls, git } = makeFakeGit({
    tree,
    blobs: { [OID_1]: enc.encode("valid documentation\n"), [OID_2]: beltBytes },
  });

  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });

  assert.equal(result.ok, true);
  assert.equal(result.checked, 1);
  assertAllLinesSafe(result.lines);
  assert.deepEqual(calls, [
    ["fetch", "--no-tags", "--depth=1", "origin", "refs/pull/42/head"],
    ["rev-parse", "FETCH_HEAD"],
    ["ls-tree", "-r", "-z", "--long", "FETCH_HEAD", "--", "belts/"],
    ["cat-file", "blob", OID_1],
    ["cat-file", "blob", OID_1],
    ["cat-file", "blob", OID_2],
  ]);
});

test("refuses an unsupported category on a public belt submission", async () => {
  const beltBytes = enc.encode(
    validBelt.replace(
      "license: CC-BY-4.0",
      "license: CC-BY-4.0\ncategory: web-development",
    ),
  );
  const tree = concatBytes([
    treeRecord(
      "100644",
      "blob",
      OID_2,
      beltBytes.byteLength,
      "belts/sample.yaml",
    ),
  ]);
  const { git } = makeFakeGit({ tree, blobs: { [OID_2]: beltBytes } });

  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });

  assert.equal(result.ok, false);
  assert.ok(result.lines.some((entry) => entry.includes('"category"')));
});

test("refuses invalid UTF-8 in README.md and LICENSING.md", async () => {
  const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x80]);
  for (const name of ["README.md", "LICENSING.md"]) {
    const tree = concatBytes([
      treeRecord(
        "100644",
        "blob",
        OID_1,
        invalidUtf8.byteLength,
        `belts/${name}`,
      ),
      treeRecord("100644", "blob", OID_2, 1, "belts/sample.yaml"),
    ]);
    const { git } = makeFakeGit({
      tree,
      blobs: { [OID_1]: invalidUtf8, [OID_2]: enc.encode("x") },
    });
    const result = await checkPullRequestBelts({
      number: "42",
      headSha: HEAD_SHA,
      git,
    });
    assert.equal(result.ok, false);
    assert.ok(
      result.lines.some((entry) =>
        entry.includes(`invalid UTF-8 in "${name}"`),
      ),
    );
    assertAllLinesSafe(result.lines);
  }
});

test("passes when no belts are present", async () => {
  const { git } = makeFakeGit({ tree: new Uint8Array() });
  const result = await checkPullRequestBelts({
    number: "7",
    headSha: HEAD_SHA,
    git,
  });
  assert.equal(result.ok, true);
  assert.equal(result.checked, 0);
  assertAllLinesSafe(result.lines);
});

test("refuses a changed head before reading tree or blobs", async () => {
  const { calls, git } = makeFakeGit({ rev: OTHER_SHA });
  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });
  assert.equal(result.ok, false);
  assert.equal(result.checked, 0);
  assertAllLinesSafe(result.lines);
  assert.deepEqual(calls, [
    ["fetch", "--no-tags", "--depth=1", "origin", "refs/pull/42/head"],
    ["rev-parse", "FETCH_HEAD"],
  ]);
});

test("refuses links, executables, submodules, subfolders, and disallowed names", async () => {
  const tree = concatBytes([
    treeRecord("120000", "blob", OID_1, 10, "belts/link.yaml"),
    treeRecord("100755", "blob", OID_1, 10, "belts/exec.yaml"),
    treeRecord("160000", "commit", OID_1, "-", "belts/submod"),
    treeRecord("100644", "blob", OID_1, 10, "belts/sub/nested.yaml"),
    treeRecord("100644", "blob", OID_1, 10, "belts/extra.json"),
  ]);
  const { calls, git } = makeFakeGit({ tree });
  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });
  assert.equal(result.ok, false);
  assert.equal(result.checked, 0);
  assert.equal(result.lines.length, 5);
  assertAllLinesSafe(result.lines);
  assert.equal(
    calls.some((args) => args[0] === "cat-file"),
    false,
  );
});

test("accepts a valid belt index that lists the public belt files", async () => {
  const beltBytes = enc.encode(validBelt);
  const indexBytes = enc.encode(
    JSON.stringify({
      list_version: 1,
      belts: [{ file: "belts/sample.yaml" }],
    }),
  );
  const tree = concatBytes([
    treeRecord(
      "100644",
      "blob",
      OID_1,
      beltBytes.byteLength,
      "belts/sample.yaml",
    ),
    treeRecord(
      "100644",
      "blob",
      OID_2,
      indexBytes.byteLength,
      "belts/index.json",
    ),
  ]);
  const { calls, git } = makeFakeGit({
    tree,
    blobs: { [OID_1]: beltBytes, [OID_2]: indexBytes },
  });

  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });

  assert.equal(result.ok, true);
  assert.equal(result.checked, 1);
  assertAllLinesSafe(result.lines);
  assert.equal(calls.filter((args) => args[0] === "cat-file").length, 2);
});

test("refuses a stale belt index", async () => {
  const beltBytes = enc.encode(validBelt);
  const indexBytes = enc.encode(
    JSON.stringify({
      list_version: 1,
      belts: [{ file: "belts/missing.yaml" }],
    }),
  );
  const tree = concatBytes([
    treeRecord(
      "100644",
      "blob",
      OID_1,
      beltBytes.byteLength,
      "belts/sample.yaml",
    ),
    treeRecord(
      "100644",
      "blob",
      OID_2,
      indexBytes.byteLength,
      "belts/index.json",
    ),
  ]);
  const { git } = makeFakeGit({
    tree,
    blobs: { [OID_1]: beltBytes, [OID_2]: indexBytes },
  });

  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });

  assert.equal(result.ok, false);
  assert.ok(
    result.lines.some((entry) => entry.includes('invalid "index.json"')),
  );
  assertAllLinesSafe(result.lines);
});

test("refuses blobs over 256 KiB and invalid UTF-8", async () => {
  const oversizedBytes = new Uint8Array(256 * 1024 + 1);
  const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x80]);
  const tree = concatBytes([
    treeRecord(
      "100644",
      "blob",
      OID_1,
      256 * 1024 + 1,
      "belts/declared-big.yaml",
    ),
    treeRecord("100644", "blob", OID_2, 10, "belts/actual-big.yaml"),
    treeRecord(
      "100644",
      "blob",
      OTHER_SHA,
      invalidUtf8.byteLength,
      "belts/bad-utf8.yaml",
    ),
  ]);
  const { git } = makeFakeGit({
    tree,
    blobs: {
      [OID_2]: oversizedBytes,
      [OTHER_SHA]: invalidUtf8,
    },
  });
  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });
  assert.equal(result.ok, false);
  assert.equal(result.checked, 2);
  assert.equal(result.lines.length, 3);
  assertAllLinesSafe(result.lines);
});

test("fails on a bad belt", async () => {
  const badBelt = enc.encode(validBelt.replace("CC-BY-4.0", "MIT"));
  const tree = treeRecord(
    "100644",
    "blob",
    OID_1,
    badBelt.byteLength,
    "belts/sample.yaml",
  );
  const { git } = makeFakeGit({ tree, blobs: { [OID_1]: badBelt } });
  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });
  assert.equal(result.ok, false);
  assert.equal(result.checked, 1);
  assertAllLinesSafe(result.lines);
  assert.ok(result.lines.some((l) => l.includes("license")));
});

test("keeps hostile names on a single JSON-quoted line", async () => {
  const hostile = "evil\n::error::pwned\r\n.yaml";
  const tree = treeRecord("100644", "blob", OID_1, 10, `belts/${hostile}`);
  const { git } = makeFakeGit({ tree });
  const result = await checkPullRequestBelts({
    number: "42",
    headSha: HEAD_SHA,
    git,
  });
  assert.equal(result.ok, false);
  assert.equal(result.lines.length, 1);
  assertAllLinesSafe(result.lines);
  assert.ok(result.lines[0].includes(JSON.stringify(hostile)));
});

test("rejects when git fails", async () => {
  for (const failingCommand of ["fetch", "rev-parse", "ls-tree", "cat-file"]) {
    const beltBytes = enc.encode(validBelt);
    const tree = treeRecord(
      "100644",
      "blob",
      OID_1,
      beltBytes.byteLength,
      "belts/sample.yaml",
    );
    const { git } = makeFakeGit({ tree, blobs: { [OID_1]: beltBytes } });
    const failingGit = async (args) => {
      if (args[0] === failingCommand)
        throw new Error(`${failingCommand} failed`);
      return git(args);
    };
    await assert.rejects(
      checkPullRequestBelts({
        number: "42",
        headSha: HEAD_SHA,
        git: failingGit,
      }),
      new RegExp(`${failingCommand} failed`),
    );
  }
});

test("belt-check.yml is read-only, runs main, and pins actions from checks.yml", async () => {
  const workflowText = await readFile(workflowPath, "utf8");
  const workflow = parseYaml(workflowText);
  const checksWorkflow = parseYaml(await readFile(checksWorkflowPath, "utf8"));

  const pinnedFromChecks = new Set(
    checksWorkflow.jobs.check.steps
      .map((step) => step.uses)
      .filter((uses) => typeof uses === "string"),
  );

  assert.equal(workflow.name, "Belt check");
  assert.deepEqual(Object.keys(workflow.on), ["pull_request_target"]);
  assert.deepEqual(workflow.on.pull_request_target, { branches: ["main"] });
  assert.deepEqual(workflow.permissions, { contents: "read" });

  const jobNames = Object.keys(workflow.jobs);
  assert.equal(jobNames.length, 1);
  const job = workflow.jobs[jobNames[0]];
  assert.equal(job.name, "Belt check");
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job["timeout-minutes"], 10);

  for (const step of job.steps) {
    if (step.uses) {
      assert.match(step.uses, /^[^@]+@[0-9a-f]{40}$/);
      assert.ok(
        pinnedFromChecks.has(step.uses),
        `action must match checks.yml pin: ${step.uses}`,
      );
      if (step.uses.startsWith("actions/checkout@")) {
        assert.equal(step.with?.ref, "main");
        assert.equal(step.with?.["persist-credentials"], false);
      }
      if (step.uses.startsWith("actions/setup-node@")) {
        assert.equal(step.with?.["node-version"], "24.x");
        assert.equal(step.with?.["package-manager-cache"], false);
      }
    }
    if (step.run) {
      assert.equal(step.run.includes("${{"), false, "no event values in run");
      assert.equal(/npm\s+(install|ci)/.test(step.run), false);
    }
  }

  assert.equal(workflowText.includes("secrets."), false);
  assert.equal(workflowText.includes("actions/cache"), false);

  const runStep = job.steps.find((step) => typeof step.run === "string");
  assert.ok(runStep);
  assert.equal(
    runStep.env?.PR_NUMBER,
    "${{ github.event.pull_request.number }}",
  );
  assert.equal(
    runStep.env?.PR_HEAD_SHA,
    "${{ github.event.pull_request.head.sha }}",
  );
});

test("belt-check.mjs runs git without a shell against a local PR ref", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "belt-check-")));
  try {
    const origin = join(base, "origin.git");
    const work = join(base, "work");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    };

    await execFileAsync("git", ["init", "--bare", origin], { env });
    await execFileAsync("git", ["clone", origin, work], { env });
    await execFileAsync(
      "git",
      ["-C", work, "config", "commit.gpgsign", "false"],
      { env },
    );
    await execFileAsync(
      "git",
      ["-C", work, "config", "core.autocrlf", "false"],
      { env },
    );
    await execFileAsync("git", ["-C", work, "checkout", "-b", "pr"], { env });
    const beltsDir = join(work, "belts");
    await mkdir(beltsDir, { recursive: true });
    await writeFile(join(beltsDir, "sample.yaml"), validBelt, "utf8");
    await execFileAsync("git", ["-C", work, "add", "belts/sample.yaml"], {
      env,
    });
    await execFileAsync(
      "git",
      ["-C", work, "commit", "-m", "Add sample belt"],
      { env },
    );
    const { stdout: shaOut } = await execFileAsync(
      "git",
      ["-C", work, "rev-parse", "HEAD"],
      { env },
    );
    const sha = shaOut.trim();
    await execFileAsync(
      "git",
      ["-C", work, "push", "origin", "HEAD:refs/pull/1/head"],
      { env },
    );

    const okRun = await execFileAsync(
      process.execPath,
      ["--experimental-strip-types", scriptPath],
      {
        cwd: work,
        env: { ...env, PR_NUMBER: "1", PR_HEAD_SHA: sha },
      },
    );
    assert.match(okRun.stdout, /^- OK "sample\.yaml"\./m);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        ["--experimental-strip-types", scriptPath],
        {
          cwd: work,
          env: { ...env, PR_NUMBER: "1", PR_HEAD_SHA: OTHER_SHA },
        },
      ),
      (error) =>
        error.code === 1 && error.stdout.includes("Refused changed head"),
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
