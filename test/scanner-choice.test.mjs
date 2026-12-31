import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runScanners } from "../packages/core/src/scan-runner.ts";
import {
  BUILT_IN_SCANNERS,
  changeScannerChoice,
  checkScanner,
  defaultScannerChoice,
  selectScanners,
} from "../packages/core/src/scanner-choice.ts";

const fixedNow = () => new Date("2026-12-30T10:00:00.000Z");

const ready = { status: "ready", message: "ok" };

function result(overrides = {}) {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    networkBlocked: true,
    ...overrides,
  };
}

function scanner(overrides = {}) {
  return {
    id: "cisco-skill-scanner",
    version: "2.3.4",
    versionArgs: ["--version"],
    program: "skill-scanner",
    offline: true,
    timeoutMs: 1000,
    okExitCodes: [0],
    args: (folder) => [folder],
    parse: () => [],
    ...overrides,
  };
}

function changeOptions(overrides = {}) {
  return {
    actor: "user",
    known: BUILT_IN_SCANNERS,
    checks: {},
    sendingAccepted: [],
    confirmAllOff: false,
    now: fixedNow,
    ...overrides,
  };
}

test("built-in scanners and default choice match specification", () => {
  const byId = new Map(BUILT_IN_SCANNERS.map((entry) => [entry.id, entry]));
  assert.deepEqual(
    BUILT_IN_SCANNERS.map((entry) => entry.id),
    ["cisco-skill-scanner", "skillspector", "razin", "snyk-agent-scan"],
  );

  assert.equal(byId.get("cisco-skill-scanner").needs, "Python 3.11 to 3.14");
  assert.equal(
    byId.get("cisco-skill-scanner").install,
    "uv tool install cisco-ai-skill-scanner==2.3.4",
  );
  assert.equal(byId.get("cisco-skill-scanner").sendsDataOut, false);
  assert.equal(byId.get("cisco-skill-scanner").needsAccount, false);

  assert.equal(byId.get("skillspector").needs, "Python 3.12 or 3.13");
  assert.equal(
    byId.get("skillspector").install,
    "uv tool install --python 3.13 skillspector==2.14.0",
  );
  assert.equal(byId.get("skillspector").sendsDataOut, false);
  assert.equal(byId.get("skillspector").needsAccount, false);

  assert.equal(byId.get("razin").needs, "Python 3.12+");
  assert.equal(byId.get("razin").install, "uv tool install razin==2.0.0");
  assert.equal(byId.get("razin").sendsDataOut, false);
  assert.equal(byId.get("razin").needsAccount, false);

  assert.equal(byId.get("snyk-agent-scan").sendsDataOut, true);
  assert.equal(byId.get("snyk-agent-scan").needsAccount, true);
  assert.equal(byId.get("snyk-agent-scan").install, null);

  for (const entry of BUILT_IN_SCANNERS) {
    assert.ok(entry.name.length > 0);
    assert.ok(entry.looksFor.length > 0);
  }

  assert.deepEqual(defaultScannerChoice, {
    enabled: ["cisco-skill-scanner"],
    allOffConfirmedAt: null,
  });
});

test("only user actor can change scanner choices", () => {
  for (const actor of ["agent", "skill", "belt-file"]) {
    const out = changeScannerChoice(
      defaultScannerChoice,
      ["cisco-skill-scanner", "razin"],
      changeOptions({
        actor,
        checks: { razin: ready },
      }),
    );
    assert.equal(out.status, "refused");
    assert.match(out.reason, /user/i);
  }

  const unchanged = defaultScannerChoice;
  assert.deepEqual(unchanged.enabled, ["cisco-skill-scanner"]);
  assert.equal(unchanged.allOffConfirmedAt, null);
});

test("unknown and duplicate scanner ids are refused", () => {
  const unknown = changeScannerChoice(
    defaultScannerChoice,
    ["not-a-scanner"],
    changeOptions({ checks: { "not-a-scanner": ready } }),
  );
  assert.equal(unknown.status, "refused");
  assert.match(unknown.reason, /unknown/i);

  const duplicate = changeScannerChoice(
    defaultScannerChoice,
    ["cisco-skill-scanner", "cisco-skill-scanner"],
    changeOptions(),
  );
  assert.equal(duplicate.status, "refused");
  assert.match(duplicate.reason, /duplicate/i);
});

test("newly enabled scanner requires ready check and includes install command", () => {
  const missingCheck = changeScannerChoice(
    defaultScannerChoice,
    ["cisco-skill-scanner", "skillspector"],
    changeOptions(),
  );
  assert.equal(missingCheck.status, "refused");
  assert.match(
    missingCheck.reason,
    /uv tool install --python 3\.13 skillspector==2\.14\.0/,
  );

  for (const status of ["missing", "wrong-version", "no-isolation", "failed"]) {
    const out = changeScannerChoice(
      defaultScannerChoice,
      ["cisco-skill-scanner", "razin"],
      changeOptions({
        checks: { razin: { status, message: `bad ${status}` } },
      }),
    );
    assert.equal(out.status, "refused");
    assert.match(out.reason, /uv tool install razin==2\.0\.0/);
  }

  const enabled = changeScannerChoice(
    defaultScannerChoice,
    ["cisco-skill-scanner", "razin"],
    changeOptions({
      checks: { razin: ready },
    }),
  );
  assert.equal(enabled.status, "changed");
  assert.deepEqual(enabled.choice, {
    enabled: ["cisco-skill-scanner", "razin"],
    allOffConfirmedAt: null,
  });
});

test("already enabled scanner needs no new check", () => {
  const current = {
    enabled: ["cisco-skill-scanner", "razin"],
    allOffConfirmedAt: null,
  };
  const out = changeScannerChoice(
    current,
    ["cisco-skill-scanner", "razin"],
    changeOptions({
      checks: {
        "cisco-skill-scanner": { status: "missing", message: "gone" },
      },
    }),
  );
  assert.equal(out.status, "changed");
  assert.deepEqual(out.choice, current);
});

test("scanner that sends data out needs sendingAccepted confirmation", () => {
  const unconfirmed = changeScannerChoice(
    defaultScannerChoice,
    ["cisco-skill-scanner", "snyk-agent-scan"],
    changeOptions({
      checks: { "snyk-agent-scan": ready },
    }),
  );
  assert.equal(unconfirmed.status, "needs-confirmation");
  assert.match(unconfirmed.reason, /data|sends/i);

  const customKnown = [
    ...BUILT_IN_SCANNERS,
    {
      id: "cloud-scan",
      name: "Cloud Scan",
      needs: "account",
      sendsDataOut: true,
      needsAccount: true,
      looksFor: "remote issues",
      install: "uv tool install cloud-scan==1.0.0",
    },
  ];
  const unconfirmedWithInstall = changeScannerChoice(
    defaultScannerChoice,
    ["cisco-skill-scanner", "cloud-scan"],
    changeOptions({
      known: customKnown,
      checks: { "cloud-scan": ready },
    }),
  );
  assert.equal(unconfirmedWithInstall.status, "needs-confirmation");
  assert.match(
    unconfirmedWithInstall.reason,
    /uv tool install cloud-scan==1\.0\.0/,
  );

  const confirmed = changeScannerChoice(
    defaultScannerChoice,
    ["cisco-skill-scanner", "snyk-agent-scan"],
    changeOptions({
      checks: { "snyk-agent-scan": ready },
      sendingAccepted: ["snyk-agent-scan"],
    }),
  );
  assert.equal(confirmed.status, "changed");
  assert.deepEqual(confirmed.choice, {
    enabled: ["cisco-skill-scanner", "snyk-agent-scan"],
    allOffConfirmedAt: null,
  });
});

test("empty choice requires confirmAllOff and records timestamp", () => {
  const unconfirmed = changeScannerChoice(
    defaultScannerChoice,
    [],
    changeOptions({ confirmAllOff: false }),
  );
  assert.equal(unconfirmed.status, "needs-confirmation");
  assert.match(unconfirmed.reason, /not scanned/i);
  assert.match(unconfirmed.reason, /every new version asks first/i);

  const confirmed = changeScannerChoice(
    defaultScannerChoice,
    [],
    changeOptions({ confirmAllOff: true }),
  );
  assert.equal(confirmed.status, "changed");
  assert.deepEqual(confirmed.choice, {
    enabled: [],
    allOffConfirmedAt: "2026-12-30T10:00:00.000Z",
  });
});

test("re-enabling a scanner clears allOffConfirmedAt", () => {
  const allOff = {
    enabled: [],
    allOffConfirmedAt: "2026-12-30T10:00:00.000Z",
  };
  const out = changeScannerChoice(
    allOff,
    ["cisco-skill-scanner"],
    changeOptions({
      checks: { "cisco-skill-scanner": ready },
    }),
  );
  assert.equal(out.status, "changed");
  assert.deepEqual(out.choice, {
    enabled: ["cisco-skill-scanner"],
    allOffConfirmedAt: null,
  });
});

test("checkScanner runs only versionArgs and enforces runScanners rules", async () => {
  const calls = [];
  const ok = await checkScanner(scanner(), async (req) => {
    calls.push(req);
    return result({ stdout: "2.3.4\n" });
  });
  assert.equal(ok.status, "ready");
  assert.deepEqual(calls, [
    {
      program: "skill-scanner",
      args: ["--version"],
      timeoutMs: 1000,
      blockNetwork: true,
    },
  ]);

  const noIso = await checkScanner(scanner(), async () =>
    result({ stdout: "2.3.4", networkBlocked: false }),
  );
  assert.equal(noIso.status, "no-isolation");

  const onlineOk = await checkScanner(scanner({ offline: false }), async () =>
    result({ stdout: "2.3.4", networkBlocked: false }),
  );
  assert.equal(onlineOk.status, "ready");

  const timeout = await checkScanner(scanner(), async () =>
    result({ exitCode: null, timedOut: true }),
  );
  assert.equal(timeout.status, "failed");

  const unreadable = await checkScanner(scanner(), async () =>
    result({ stdout: "2.3.4\ufffd" }),
  );
  assert.equal(unreadable.status, "failed");

  const missing = await checkScanner(scanner(), async () =>
    result({ exitCode: null, stderr: "spawn skill-scanner ENOENT" }),
  );
  assert.equal(missing.status, "missing");

  // unshare starts the scanner, and says it this way.
  const notFound = await checkScanner(scanner(), async () =>
    result({
      exitCode: 127,
      stderr: "unshare: failed to execute x: No such file or directory",
    }),
  );
  assert.equal(notFound.status, "missing");

  const crashed = await checkScanner(scanner(), async () =>
    result({ exitCode: null, stderr: "killed by signal" }),
  );
  assert.equal(crashed.status, "failed");

  const badExit = await checkScanner(scanner(), async () =>
    result({ exitCode: 1, stdout: "2.3.4" }),
  );
  assert.equal(badExit.status, "failed");

  const wrongVersion = await checkScanner(scanner(), async () =>
    result({ stdout: "2.3.5" }),
  );
  assert.equal(wrongVersion.status, "wrong-version");

  const thrown = await checkScanner(scanner(), async () => {
    throw new Error("boom");
  });
  assert.equal(thrown.status, "failed");
  assert.match(thrown.message, /boom/);
});

test("selectScanners rejects unavailable or unconfirmed empty choices", () => {
  const cisco = scanner({ id: "cisco-skill-scanner" });
  const razin = scanner({ id: "razin", version: "2.0.0" });

  assert.deepEqual(
    selectScanners(
      { enabled: ["cisco-skill-scanner", "razin"], allOffConfirmedAt: null },
      [razin, cisco],
    ),
    [cisco, razin],
  );

  assert.throws(
    () =>
      selectScanners(
        { enabled: ["cisco-skill-scanner", "razin"], allOffConfirmedAt: null },
        [cisco],
      ),
    /razin/,
  );

  assert.throws(
    () => selectScanners({ enabled: [], allOffConfirmedAt: null }, [cisco]),
    /confirm/i,
  );
});

test("confirmed empty choice runs through runScanners as disabled", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "scanner-choice-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const folder = { path: root, files: ["SKILL.md"] };

  const choice = changeScannerChoice(
    defaultScannerChoice,
    [],
    changeOptions({ confirmAllOff: true }),
  );
  assert.equal(choice.status, "changed");

  const selected = selectScanners(choice.choice, [scanner()]);
  assert.deepEqual(selected, []);

  let ran = false;
  const report = await runScanners(folder, selected, async () => {
    ran = true;
    return result();
  });
  assert.equal(ran, false);
  assert.equal(report.evidence, "disabled");
  assert.equal(report.summary, "not scanned");
});
