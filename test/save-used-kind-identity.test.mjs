import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const SHARED_ID = "shared-docs";
const FIXED_TIME = "2026-12-30T10:00:00.000Z";

const skillItem = {
  kind: "skill",
  name: "docs-helper",
  repo: "github.com/example/docs-skills",
  path: "skills/docs-helper",
  commit: "a".repeat(40),
  found_on: ["claude"],
};

const toolItem = {
  kind: "tool",
  server: "docs-server",
  package: "npm:@example/docs-server@1.2.3",
  tools: [
    {
      name: "search_docs",
      fingerprint: `sha256:${"1".repeat(64)}`,
    },
  ],
};

const skillCandidate = {
  ref: { kind: "skill", id: SHARED_ID },
  item: skillItem,
};

const toolCandidate = {
  ref: { kind: "tool", id: SHARED_ID },
  item: toolItem,
};

function fixedClock(startIso = FIXED_TIME) {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

function eventFilesForPlatform() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  // nodeEventFiles().mkdir rejects Windows because POSIX mode bits cannot be
  // verified there; reuse the real file and lock methods after creating dir.
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

function createLibrarySpy(now) {
  const writes = [];
  const entries = new Map();

  async function put(text, origin) {
    writes.push({ text, origin });
    const parsed = readBelt(text, "local");
    if (!parsed.ok) {
      return { status: "invalid", problems: parsed.problems };
    }
    const id = `${String(writes.length).padStart(64, "0")}`;
    const entry = {
      id,
      origin,
      storedAt: now().toISOString(),
      name: parsed.belt.name,
      version: parsed.belt.version,
      text,
    };
    entries.set(id, entry);
    return { status: "stored", entry };
  }

  return { writes, entries, put };
}

async function openTempEvents(t, sessionId) {
  const rawRoot = await mkdtemp(path.join(tmpdir(), "ct-save-kind-"));
  const root = await realpath(rawRoot);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const now = fixedClock();
  const events = await openSessionEvents({
    root: path.join(root, "events"),
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
  return { root, events, now };
}

function assertCheckboxState(html, index, checked) {
  const pattern = new RegExp(
    `name="selected" value="${index}"${checked ? " checked" : "(?! checked)"}`,
  );
  assert.match(html, pattern);
}

test("same ItemRef id across skill and tool keeps first use, checks, and saved item distinct", async (t) => {
  const scenarios = [
    {
      name: "skill used first, [skill, tool] order, explicitly save unchecked tool",
      sessionId: "skill-used-normal",
      candidates: [skillCandidate, toolCandidate],
      usedCandidate: skillCandidate,
      unusedCandidate: toolCandidate,
      beltName: "pick-tool-after-skill",
    },
    {
      name: "tool used first, [tool, skill] reversed order, explicitly save unchecked skill",
      sessionId: "tool-used-reversed",
      candidates: [toolCandidate, skillCandidate],
      usedCandidate: toolCandidate,
      unusedCandidate: skillCandidate,
      beltName: "pick-skill-after-tool",
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async (st) => {
      const { events, now } = await openTempEvents(st, scenario.sessionId);
      const library = createLibrarySpy(now);

      for (const candidate of scenario.candidates) {
        const loaded = await events.record({
          type: "load",
          item: candidate.ref,
          cause: "user",
        });
        assert.ok(loaded);
      }

      const firstUse = await events.record({
        type: "use",
        item: scenario.usedCandidate.ref,
      });
      assert.ok(firstUse);
      assert.equal(firstUse.type, "use");
      assert.deepEqual(firstUse.item, scenario.usedCandidate.ref);

      // Duplicate use of the same kind/id is ignored without affecting the other kind.
      const duplicateUse = await events.record({
        type: "use",
        item: scenario.usedCandidate.ref,
      });
      assert.equal(duplicateUse, null);

      await events.record({ type: "round-end" });

      const question = buildSaveQuestion({
        candidates: scenario.candidates,
        events: events.list(),
        job: "Docs check",
        takenNames: [],
      });

      assert.equal(question.items.length, 2);
      const usedIndex = scenario.candidates.indexOf(scenario.usedCandidate);
      const unusedIndex = scenario.candidates.indexOf(scenario.unusedCandidate);

      assert.equal(question.items[usedIndex].checked, true);
      assert.equal(question.items[unusedIndex].checked, false);
      assert.deepEqual(
        question.items[usedIndex].ref,
        scenario.usedCandidate.ref,
      );
      assert.deepEqual(
        question.items[unusedIndex].ref,
        scenario.unusedCandidate.ref,
      );

      // Rendering the picker form must not write to the belt library.
      const html = renderPage(saveQuestionView(question));
      assert.match(html, new RegExp(`\\(skill: ${SHARED_ID}\\)`));
      assert.match(html, new RegExp(`\\(tool: ${SHARED_ID}\\)`));
      assertCheckboxState(html, usedIndex, true);
      assertCheckboxState(html, unusedIndex, false);
      assert.equal(library.writes.length, 0);
      assert.equal(library.entries.size, 0);

      // Cancelling and opting out must not write a belt even with a row selected.
      const cancelled = await submitSaveQuestion(
        question,
        {
          action: [SAVE_QUESTION_ACTION],
          choice: ["not-now"],
          name: [scenario.beltName],
          selected: [String(usedIndex)],
        },
        library.put,
      );
      assert.equal(cancelled.result.status, "not-saved");
      assert.equal(library.writes.length, 0);

      const optedOut = await submitSaveQuestion(
        question,
        {
          action: [SAVE_QUESTION_ACTION],
          choice: ["never-in-project"],
          name: [scenario.beltName],
          selected: [String(usedIndex)],
        },
        library.put,
      );
      assert.equal(optedOut.result.status, "opt-out");
      assert.equal(library.writes.length, 0);

      const wrongAction = await submitSaveQuestion(
        question,
        {
          action: ["unexpected-action"],
          choice: ["save"],
          name: [scenario.beltName],
          selected: [String(unusedIndex)],
        },
        library.put,
      );
      assert.equal(wrongAction.result.status, "not-saved");
      assert.equal(library.writes.length, 0);
      assert.equal(library.entries.size, 0);

      // Explicitly select only the previously unchecked row and save it.
      const saved = await submitSaveQuestion(
        question,
        {
          action: [SAVE_QUESTION_ACTION],
          choice: ["save"],
          name: [scenario.beltName],
          selected: [String(unusedIndex)],
        },
        library.put,
      );
      assert.equal(saved.result.status, "saved");
      assert.equal(library.writes.length, 1);
      assert.equal(library.writes[0].origin, "saved");

      const stored = library.entries.get(saved.result.id);
      assert.ok(stored);
      const parsed = readBelt(stored.text, "local");
      assert.equal(parsed.ok, true);
      assert.equal(parsed.belt.name, scenario.beltName);
      assert.equal(parsed.belt.items.length, 1);
      assert.deepEqual(parsed.belt.items[0], scenario.unusedCandidate.item);
    });
  }
});

test("recording first use for one kind does not suppress first use for the other kind", async (t) => {
  const { events, now } = await openTempEvents(t, "both-kinds-first-use");
  const library = createLibrarySpy(now);

  await events.record({
    type: "load",
    item: skillCandidate.ref,
    cause: "user",
  });
  await events.record({
    type: "load",
    item: toolCandidate.ref,
    cause: "user",
  });

  const skillUse = await events.record({
    type: "use",
    item: skillCandidate.ref,
  });
  const toolUse = await events.record({
    type: "use",
    item: toolCandidate.ref,
  });
  assert.ok(skillUse);
  assert.ok(toolUse);
  assert.deepEqual(skillUse.item, skillCandidate.ref);
  assert.deepEqual(toolUse.item, toolCandidate.ref);

  const skillRepeat = await events.record({
    type: "use",
    item: skillCandidate.ref,
  });
  const toolRepeat = await events.record({
    type: "use",
    item: toolCandidate.ref,
  });
  assert.equal(skillRepeat, null);
  assert.equal(toolRepeat, null);

  const question = buildSaveQuestion({
    candidates: [toolCandidate, skillCandidate],
    events: events.list(),
    job: "Both used",
    takenNames: [],
  });
  assert.equal(question.items[0].checked, true);
  assert.equal(question.items[1].checked, true);
  assert.equal(library.writes.length, 0);
});
