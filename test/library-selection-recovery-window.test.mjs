import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibrarySelectionRecoveryWindow } from "../packages/core/src/library-selection-recovery-window.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

function savedBeltText(name, version, description, fingerprint) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "check a local tool"',
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ].join("\n")}\n`;
}

function importedBeltText(name, version, description, commit) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "review an imported skill"',
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
  ].join("\n")}\n`;
}

async function createTwoHandleFixture(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "selection-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date(Date.UTC(2026, 5, 1, 12, 0, tick++)),
    });
  return { root, agentA: open(), agentB: open() };
}

test("preserves last confirmed selection during read failure and recovers unchanged", async (t) => {
  const { root, agentA, agentB } = await createTwoHandleFixture(t);
  const initial = await agentA.put(
    savedBeltText("recovery-unchanged", "1.0.0", "Initial", FINGERPRINT_A),
    "saved",
  );
  assert.equal(initial.status, "stored");
  const filesBefore = (await readdir(root)).sort();

  const window = createLibrarySelectionRecoveryWindow(initial.entry);
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: initial.entry,
    current: initial.entry,
    interrupted: false,
  });

  const failingReader = {
    async list() {
      throw new Error("temporary read failure");
    },
  };
  const duringFailure = await window.check(failingReader);
  assert.deepEqual(duringFailure, {
    status: "incomplete",
    recovered: false,
    reason: "read-failed",
    unreadable: [],
    lastConfirmed: initial.entry,
    current: null,
  });
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: initial.entry,
    current: null,
    interrupted: true,
  });

  const recovered = await window.check(agentB);
  assert.deepEqual(recovered, {
    status: "unchanged",
    recovered: true,
    entry: initial.entry,
    differences: { text: false, version: false, origin: false },
    lastConfirmed: initial.entry,
    current: initial.entry,
  });
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: initial.entry,
    current: initial.entry,
    interrupted: false,
  });
  assert.deepEqual((await readdir(root)).sort(), filesBefore);
});

test("detects revised text at same version across gap and uses it on second interruption", async (t) => {
  const { root, agentA, agentB } = await createTwoHandleFixture(t);
  const textV1 = savedBeltText(
    "recovery-revised",
    "1.0.0",
    "Revision one",
    FINGERPRINT_A,
  );
  const textV2 = savedBeltText(
    "recovery-revised",
    "1.0.0",
    "Revision two at same version",
    FINGERPRINT_B,
  );
  const textV3 = savedBeltText(
    "recovery-revised",
    "1.0.0",
    "Revision three at same version",
    FINGERPRINT_C,
  );

  const initial = await agentA.put(textV1, "saved");
  assert.equal(initial.status, "stored");
  const window = createLibrarySelectionRecoveryWindow(initial.entry);

  const damagedPath = join(root, "corrupted.json");
  await writeFile(damagedPath, "{not valid json");
  const firstGap = await window.check(agentA);
  assert.deepEqual(firstGap, {
    status: "incomplete",
    recovered: false,
    reason: "unreadable-records",
    unreadable: ["corrupted.json"],
    lastConfirmed: initial.entry,
    current: null,
  });
  assert.equal(window.snapshot().current, null);
  assert.equal(window.snapshot().interrupted, true);

  const replaced = await agentB.replaceIfUnchanged(
    initial.entry.id,
    textV1,
    textV2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  await rm(damagedPath);

  const firstRecovery = await window.check(agentA);
  assert.deepEqual(firstRecovery, {
    status: "revised",
    recovered: true,
    entry: replaced.entry,
    differences: { text: true, version: false, origin: false },
    lastConfirmed: replaced.entry,
    current: replaced.entry,
  });

  // Second interruption must compare against rev 2, not rev 1.
  let failSecond = true;
  const flakyReader = {
    async list() {
      if (failSecond) throw new Error("second read failure");
      return agentB.list();
    },
  };
  const secondGap = await window.check(flakyReader);
  assert.deepEqual(secondGap, {
    status: "incomplete",
    recovered: false,
    reason: "read-failed",
    unreadable: [],
    lastConfirmed: replaced.entry,
    current: null,
  });

  failSecond = false;
  const unchangedAfterSecondGap = await window.check(flakyReader);
  assert.deepEqual(unchangedAfterSecondGap, {
    status: "unchanged",
    recovered: true,
    entry: replaced.entry,
    differences: { text: false, version: false, origin: false },
    lastConfirmed: replaced.entry,
    current: replaced.entry,
  });

  // A third interruption followed by rev 3 reports revised against rev 2.
  failSecond = true;
  await window.check(flakyReader);
  const replacedAgain = await agentB.replaceIfUnchanged(
    replaced.entry.id,
    textV2,
    textV3,
    "saved",
  );
  assert.equal(replacedAgain.status, "stored");
  failSecond = false;

  const thirdRecovery = await window.check(flakyReader);
  assert.equal(thirdRecovery.status, "revised");
  assert.equal(thirdRecovery.recovered, true);
  assert.deepEqual(thirdRecovery.entry, replacedAgain.entry);
  assert.deepEqual(thirdRecovery.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.deepEqual(thirdRecovery.lastConfirmed, replacedAgain.entry);
  assert.deepEqual(thirdRecovery.current, replacedAgain.entry);
});

test("distinguishes missing copy from same-name alternative without switching origins", async (t) => {
  const { root, agentA, agentB } = await createTwoHandleFixture(t);
  const saved = await agentA.put(
    savedBeltText("shared-name", "1.0.0", "Saved copy", FINGERPRINT_A),
    "saved",
  );
  const imported = await agentB.put(
    importedBeltText("shared-name", "1.0.0", "Imported copy", COMMIT_A),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  const window = createLibrarySelectionRecoveryWindow(saved.entry);

  // Interrupt first.
  const gap = await window.check({
    async list() {
      throw new Error("read failure");
    },
  });
  assert.equal(gap.status, "incomplete");
  assert.equal(gap.current, null);

  // Remove the saved copy so only the same-name imported copy remains.
  await rm(join(root, `${saved.entry.id}.json`));
  const alternativeResult = await window.check(agentA);
  assert.deepEqual(alternativeResult, {
    status: "alternative",
    recovered: true,
    alternative: imported.entry,
    lastConfirmed: saved.entry,
    current: null,
  });
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: saved.entry,
    current: null,
    interrupted: false,
  });

  // Remove the imported copy too: now the selected saved copy is simply missing.
  await rm(join(root, `${imported.entry.id}.json`));
  const missingResult = await window.check(agentB);
  assert.deepEqual(missingResult, {
    status: "missing",
    recovered: false,
    lastConfirmed: saved.entry,
    current: null,
  });
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: saved.entry,
    current: null,
    interrupted: false,
  });

  // A subsequent interruption still remembers the saved entry as lastConfirmed.
  const laterGap = await window.check({
    async list() {
      throw new Error("later failure");
    },
  });
  assert.equal(laterGap.status, "incomplete");
  assert.deepEqual(laterGap.lastConfirmed, saved.entry);
  assert.equal(laterGap.current, null);

  const filesAfter = (await readdir(root)).sort();
  assert.deepEqual(filesAfter, []);
});

test("refuses to switch origin automatically even when id matches", async () => {
  const selected = {
    id: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: "origin-check",
    version: "1.0.0",
    text: savedBeltText("origin-check", "1.0.0", "Saved", FINGERPRINT_A),
  };
  const switched = {
    ...selected,
    origin: "imported",
    text: importedBeltText("origin-check", "1.0.0", "Imported", COMMIT_B),
  };
  const window = createLibrarySelectionRecoveryWindow(selected);

  const result = await window.check({
    async list() {
      return { entries: [switched], unreadable: [] };
    },
  });
  assert.deepEqual(result, {
    status: "alternative",
    recovered: false,
    alternative: switched,
    lastConfirmed: selected,
    current: null,
  });
  assert.equal(window.snapshot().lastConfirmed.origin, "saved");
  assert.equal(window.snapshot().current, null);
});

test("isolates internal state from caller mutations and serializes concurrent checks", async () => {
  const initial = {
    id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: "concurrency-check",
    version: "1.0.0",
    text: savedBeltText("concurrency-check", "1.0.0", "V1", FINGERPRINT_A),
  };
  const updated = {
    ...initial,
    text: savedBeltText("concurrency-check", "1.0.0", "V2", FINGERPRINT_B),
  };

  const callerRef = { ...initial };
  const window = createLibrarySelectionRecoveryWindow(callerRef);
  callerRef.text = "mutated by caller";
  assert.equal(window.snapshot().lastConfirmed.text, initial.text);

  const snap = window.snapshot();
  snap.lastConfirmed.text = "mutated snapshot";
  assert.equal(window.snapshot().lastConfirmed.text, initial.text);

  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const firstPromise = window.check({
    async list() {
      await firstGate;
      throw new Error("slow failure");
    },
  });
  const secondPromise = window.check({
    async list() {
      return { entries: [updated], unreadable: [] };
    },
  });

  releaseFirst();
  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(first.status, "incomplete");
  assert.equal(first.current, null);
  assert.equal(second.status, "revised");
  assert.equal(second.recovered, true);
  assert.deepEqual(second.entry, updated);
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: updated,
    current: updated,
    interrupted: false,
  });
});
