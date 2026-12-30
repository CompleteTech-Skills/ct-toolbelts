import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  createCommandEventRecorder,
  toItemRef,
} from "../packages/server/src/command-event-records.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const SKILL_NAME = "reference-guide";
const SKILL_REF = toItemRef({ kind: "skill", name: SKILL_NAME });
const UNUSED_TOOL_REF = toItemRef({
  kind: "tool",
  server: "unused-server",
  name: "unused-tool",
});

const SYNTHETIC_SKILL_CANDIDATE = Object.freeze({
  ref: SKILL_REF,
  item: Object.freeze({
    kind: "skill",
    name: SKILL_NAME,
    repo: "github.com/example-org/synthetic-skills",
    path: "skills/reference-guide",
    commit: "0123456789abcdef0123456789abcdef01234567",
  }),
});

const SYNTHETIC_UNUSED_TOOL_CANDIDATE = Object.freeze({
  ref: UNUSED_TOOL_REF,
  item: Object.freeze({
    kind: "tool",
    server: "unused-server",
    package: "npm:@example-org/unused-server@1.0.0",
    tools: [
      {
        name: "unused-tool",
        fingerprint:
          "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      },
    ],
  }),
});

const MAIN_BODY_MARKER = "SYNTHETIC_MAIN_INSTRUCTIONS_BODY_MARKER";
const REF_BODY_MARKER = "SYNTHETIC_REFERENCE_FILE_BODY_MARKER";
const CONVERSATION_MARKER = "SYNTHETIC_CONVERSATION_TEXT_MARKER";
const MISSING_REF_PATH = "references/missing.md";
const FIRST_REF_PATH = "references/first.md";

function createIsolatedEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

function eventLogPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function readPersistedEvents(path) {
  const raw = await readFile(path, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  return {
    raw,
    events: lines.map((line) => JSON.parse(line)),
  };
}

function eventShapeSummary(events) {
  return events.map((event) => {
    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
      return { type: event.type, round: event.round };
    }
    if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      return {
        type: event.type,
        item: event.item,
        cause: event.cause,
        round: event.round,
      };
    }
    assert.ok(event.type === "use" || event.type === "unload");
    assert.deepEqual(Object.keys(event).sort(), [
      "item",
      "round",
      "time",
      "type",
    ]);
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    return { type: event.type, item: event.item, round: event.round };
  });
}

async function createSyntheticSkillFixture(root) {
  const skillDir = join(root, "skill-fixture");
  await mkdir(join(skillDir, "references"), { recursive: true });
  await writeFile(
    join(skillDir, "SKILL.md"),
    [
      "---",
      `name: ${SKILL_NAME}`,
      "description: Synthetic reference skill for event lifetime test",
      "---",
      MAIN_BODY_MARKER,
      "",
    ].join("\n"),
  );
  await writeFile(
    join(skillDir, FIRST_REF_PATH),
    `${REF_BODY_MARKER}\n`,
    "utf8",
  );
  const folder = {
    path: skillDir,
    files: ["SKILL.md", FIRST_REF_PATH],
    identity: {
      repository: "example-org/synthetic-skills",
      folder: "skills/reference-guide",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
  };
  const skill = await describeSkill(SKILL_NAME, folder);
  return { skillDir, skill };
}

test("records first use from reference read before main instructions across reopen, unload, and reload", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "event-file-read-lifetime-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const eventRoot = join(tempRoot, "events");
  const sessionId = "synthetic-file-read-session";
  const files = createIsolatedEventFiles();
  const now = createClock();
  const logFile = eventLogPath(eventRoot, sessionId);

  const { skillDir, skill } = await createSyntheticSkillFixture(tempRoot);
  let loaded = false;
  const reader = createSkillReader(() => loaded);
  reader.add(skill);

  async function recordSkillRead(recorder, file) {
    try {
      const content = await reader.read(SKILL_NAME, file);
      assert.equal(typeof content, "string");
      return {
        ok: true,
        content,
        recorded: await recorder.recordOutcome({
          command: "read_skill",
          status: "ok",
          name: SKILL_NAME,
        }),
      };
    } catch {
      return {
        ok: false,
        content: null,
        recorded: await recorder.recordOutcome({
          command: "read_skill",
          status: "error",
        }),
      };
    }
  }

  function buildQuestion(events) {
    return buildSaveQuestion({
      candidates: [SYNTHETIC_SKILL_CANDIDATE, SYNTHETIC_UNUSED_TOOL_CANDIDATE],
      events,
      job: "check reference guide",
      takenNames: [],
    });
  }

  // Round 1: automatic load, failed read, successful reference read first, main read, repeat reference read.
  let log = await openSessionEvents({
    root: eventRoot,
    sessionId,
    files,
    now,
  });
  let recorder = createCommandEventRecorder(log);

  const autoLoad = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: SKILL_NAME,
    cause: "automatic",
    items: [{ kind: "skill", name: SKILL_NAME }],
  });
  loaded = true;
  assert.equal(autoLoad.length, 1);
  assert.equal(autoLoad[0].cause, "automatic");
  assert.equal(autoLoad[0].round, 1);

  const failedRead = await recordSkillRead(recorder, MISSING_REF_PATH);
  assert.equal(failedRead.ok, false);
  assert.deepEqual(failedRead.recorded, []);
  assert.deepEqual(
    buildQuestion(log.list()).items.map((item) => ({
      id: item.ref.id,
      checked: item.checked,
    })),
    [
      { id: SKILL_REF.id, checked: false },
      { id: UNUSED_TOOL_REF.id, checked: false },
    ],
  );

  const firstRefRead = await recordSkillRead(recorder, FIRST_REF_PATH);
  assert.equal(firstRefRead.ok, true);
  assert.equal(firstRefRead.content, `${REF_BODY_MARKER}\n`);
  assert.equal(firstRefRead.recorded.length, 1);
  assert.equal(firstRefRead.recorded[0].type, "use");
  assert.equal(firstRefRead.recorded[0].round, 1);
  assert.deepEqual(firstRefRead.recorded[0].item, SKILL_REF);
  assert.deepEqual(
    buildQuestion(log.list()).items.map((item) => ({
      id: item.ref.id,
      checked: item.checked,
    })),
    [
      { id: SKILL_REF.id, checked: true },
      { id: UNUSED_TOOL_REF.id, checked: false },
    ],
  );

  const mainRead = await recordSkillRead(recorder, undefined);
  assert.equal(mainRead.ok, true);
  assert.match(mainRead.content, new RegExp(MAIN_BODY_MARKER));
  assert.deepEqual(mainRead.recorded, []);

  const repeatedRefRead = await recordSkillRead(recorder, FIRST_REF_PATH);
  assert.equal(repeatedRefRead.ok, true);
  assert.deepEqual(repeatedRefRead.recorded, []);

  const roundOneEnd = await log.record({ type: "round-end" });
  assert.equal(roundOneEnd?.type, "round-end");
  assert.equal(roundOneEnd?.round, 1);

  // Reopen between rounds and confirm persisted round 1 history stays exact.
  const expectedRoundOne = log.list();
  log = await openSessionEvents({
    root: eventRoot,
    sessionId,
    files,
    now,
  });
  recorder = createCommandEventRecorder(log);
  assert.deepEqual(log.list(), expectedRoundOne);

  // Round 2: repeated reference read, unload, refused read while unloaded, explicit user load, repeat reads.
  const roundTwoRepeat = await recordSkillRead(recorder, FIRST_REF_PATH);
  assert.equal(roundTwoRepeat.ok, true);
  assert.deepEqual(roundTwoRepeat.recorded, []);

  const unloadEvents = await recorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: [{ kind: "skill", name: SKILL_NAME }],
  });
  loaded = false;
  assert.equal(unloadEvents.length, 1);
  assert.equal(unloadEvents[0].type, "unload");
  assert.equal(unloadEvents[0].round, 2);

  const unloadedRead = await recordSkillRead(recorder, FIRST_REF_PATH);
  assert.equal(unloadedRead.ok, false);
  assert.deepEqual(unloadedRead.recorded, []);

  await assert.rejects(
    log.record({ type: "use", item: SKILL_REF }),
    /not loaded/i,
  );

  const userLoad = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: SKILL_NAME,
    cause: "user",
    items: [{ kind: "skill", name: SKILL_NAME }],
  });
  loaded = true;
  assert.equal(userLoad.length, 1);
  assert.equal(userLoad[0].type, "load");
  assert.equal(userLoad[0].cause, "user");
  assert.equal(userLoad[0].round, 2);

  const postReloadMain = await recordSkillRead(recorder, undefined);
  assert.equal(postReloadMain.ok, true);
  assert.deepEqual(postReloadMain.recorded, []);

  const postReloadRef = await recordSkillRead(recorder, FIRST_REF_PATH);
  assert.equal(postReloadRef.ok, true);
  assert.deepEqual(postReloadRef.recorded, []);

  const roundTwoEnd = await log.record({ type: "round-end" });
  assert.equal(roundTwoEnd?.type, "round-end");
  assert.equal(roundTwoEnd?.round, 2);

  // Reject extra path, file body, or conversation text fields without side effects.
  for (const rejected of [
    { type: "use", item: SKILL_REF, path: FIRST_REF_PATH },
    { type: "use", item: SKILL_REF, body: REF_BODY_MARKER },
    {
      type: "load",
      item: SKILL_REF,
      cause: "user",
      message: CONVERSATION_MARKER,
    },
    { type: "round-end", text: CONVERSATION_MARKER },
  ]) {
    await assert.rejects(log.record(rejected), (error) => {
      const text = String(error);
      assert.equal(text.includes(FIRST_REF_PATH), false);
      assert.equal(text.includes(REF_BODY_MARKER), false);
      assert.equal(text.includes(CONVERSATION_MARKER), false);
      return true;
    });
  }

  // Final reopen and exact event sequence check consumed by save question.
  const reopened = await openSessionEvents({
    root: eventRoot,
    sessionId,
    files,
    now,
  });
  const persisted = await readPersistedEvents(logFile);
  assert.deepEqual(reopened.list(), persisted.events);
  assert.deepEqual(eventShapeSummary(persisted.events), [
    { type: "load", item: SKILL_REF, cause: "automatic", round: 1 },
    { type: "use", item: SKILL_REF, round: 1 },
    { type: "round-end", round: 1 },
    { type: "unload", item: SKILL_REF, round: 2 },
    { type: "load", item: SKILL_REF, cause: "user", round: 2 },
    { type: "round-end", round: 2 },
  ]);

  const finalQuestion = buildQuestion(persisted.events);
  assert.deepEqual(
    finalQuestion.items.map((item) => ({
      ref: item.ref,
      label: item.label,
      checked: item.checked,
    })),
    [
      { ref: SKILL_REF, label: SKILL_NAME, checked: true },
      {
        ref: UNUSED_TOOL_REF,
        label: "unused-server/unused-tool",
        checked: false,
      },
    ],
  );

  for (const forbidden of [
    tempRoot,
    skillDir,
    eventRoot,
    sessionId,
    MISSING_REF_PATH,
    FIRST_REF_PATH,
    "SKILL.md",
    MAIN_BODY_MARKER,
    REF_BODY_MARKER,
    CONVERSATION_MARKER,
  ]) {
    assert.equal(
      persisted.raw.includes(forbidden),
      false,
      `persisted log unexpectedly contained ${forbidden}`,
    );
  }
});
