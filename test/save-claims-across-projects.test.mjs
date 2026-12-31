import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const COMMIT_ALPHA = "1".repeat(40);
const COMMIT_BETA = "2".repeat(40);
const FP_DOCS = `sha256:${"a".repeat(64)}`;

const CANDIDATES = Object.freeze([
  {
    ref: { kind: "skill", id: "alpha-notes" },
    item: {
      kind: "skill",
      name: "alpha-notes",
      repo: "github.com/example-org/alpha-skill",
      path: "skills/alpha-notes",
      commit: COMMIT_ALPHA,
    },
  },
  {
    ref: { kind: "skill", id: "beta-review" },
    item: {
      kind: "skill",
      name: "beta-review",
      repo: "github.com/example-org/beta-skill",
      path: "skills/beta-review",
      commit: COMMIT_BETA,
    },
  },
  {
    ref: { kind: "tool", id: "docs-server" },
    item: {
      kind: "tool",
      server: "docs-server",
      package: "npm:@example-org/docs-mcp@1.0.0",
      tools: [{ name: "create_page", fingerprint: FP_DOCS }],
    },
  },
]);

const ALPHA_SKILL_REF = CANDIDATES[0].ref;
const BETA_SKILL_REF = CANDIDATES[1].ref;
const DOCS_TOOL_REF = CANDIDATES[2].ref;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fixedClock(startIso) {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

function projectHash(project) {
  return createHash("sha256").update(project).digest("hex");
}

function cloneCandidates() {
  return CANDIDATES.map((entry) => ({
    ref: { kind: entry.ref.kind, id: entry.ref.id },
    item: structuredClone(entry.item),
  }));
}

function eventFilesForPlatform() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  // nodeEventFiles().mkdir refuses Windows because POSIX mode bits cannot be
  // verified there; reuse the real file and lock methods after creating dir.
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

async function createTempRoot(t) {
  const raw = await mkdtemp(path.join(tmpdir(), "ct-save-claims-projects-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function readMemoryState(memoryPath) {
  const text = await readFile(memoryPath, "utf8");
  return JSON.parse(text);
}

async function openProjectCoordinator({
  eventsRoot,
  memoryPath,
  sessionId,
  project,
  job,
  now,
  present,
  onAnswer,
}) {
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
  const memory = openSaveMemory(nodeCacheFile(memoryPath));
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: cloneCandidates,
    takenNames: () => [],
    job: () => job,
    present,
    onAnswer,
  });
  return { events, memory, coordinator };
}

test("simultaneous save questions in two projects isolate decline and opt-out across reopen", async (t) => {
  const root = await createTempRoot(t);
  const eventsAlphaRoot = path.join(root, "events-alpha");
  const eventsBetaRoot = path.join(root, "events-beta");
  const memoryPath = path.join(root, "shared-save-memory.json");
  const beltsDir = path.join(root, "belts");
  const projectAlpha = path.join(root, "project-alpha");
  const projectBeta = path.join(root, "project-beta");

  const hashAlpha = projectHash(projectAlpha);
  const hashBeta = projectHash(projectBeta);
  const initialSetKey = setKey([ALPHA_SKILL_REF, DOCS_TOOL_REF]);
  const expandedSetKey = setKey([
    ALPHA_SKILL_REF,
    BETA_SKILL_REF,
    DOCS_TOOL_REF,
  ]);

  const alphaClock = fixedClock("2026-12-30T10:00:00.000Z");
  const betaClock = fixedClock("2026-12-30T10:05:00.000Z");

  const capturedAlpha = [];
  const capturedBeta = [];
  const answersAlpha = [];
  const answersBeta = [];

  let alphaReopened;
  let betaReopened;

  await t.test(
    "both projects reach round two at different times with overlapping open questions",
    async () => {
      const alphaOpened = deferred();
      const betaOpened = deferred();
      const alphaAnswer = deferred();
      const betaAnswer = deferred();

      const alpha = await openProjectCoordinator({
        eventsRoot: eventsAlphaRoot,
        memoryPath,
        sessionId: "session-alpha-1",
        project: projectAlpha,
        job: "Alpha docs check",
        now: alphaClock,
        async present(question, eligibleItems) {
          capturedAlpha.push({
            question,
            eligibleItems: eligibleItems.map((item) => ({ ...item })),
          });
          alphaOpened.resolve();
          return alphaAnswer.promise;
        },
        onAnswer(_question, answer) {
          answersAlpha.push(answer);
        },
      });

      const beta = await openProjectCoordinator({
        eventsRoot: eventsBetaRoot,
        memoryPath,
        sessionId: "session-beta-1",
        project: projectBeta,
        job: "Beta docs check",
        now: betaClock,
        async present(question, eligibleItems) {
          capturedBeta.push({
            question,
            eligibleItems: eligibleItems.map((item) => ({ ...item })),
          });
          betaOpened.resolve();
          return betaAnswer.promise;
        },
        onAnswer(_question, answer) {
          answersBeta.push(answer);
        },
      });

      // Accumulate the exact same set of individual items in both projects.
      for (const target of [alpha, beta]) {
        await target.coordinator.record({
          type: "load",
          item: ALPHA_SKILL_REF,
          cause: "user",
        });
        await target.coordinator.record({
          type: "load",
          item: DOCS_TOOL_REF,
          cause: "user",
        });
        await target.coordinator.record({
          type: "use",
          item: ALPHA_SKILL_REF,
        });
        await target.coordinator.record({ type: "round-end" });
      }

      // After round 1 both projects remain silent and no memory file exists.
      assert.equal(capturedAlpha.length, 0);
      assert.equal(capturedBeta.length, 0);
      await assert.rejects(() => readFile(memoryPath, "utf8"), {
        code: "ENOENT",
      });

      // Alpha reaches the default second round first and holds its question open.
      const alphaRound2 = alpha.coordinator.record({ type: "round-end" });
      await alphaOpened.promise;

      const afterAlphaOpen = await readMemoryState(memoryPath);
      assert.deepEqual(Object.keys(afterAlphaOpen.projects), [hashAlpha]);
      assert.deepEqual(afterAlphaOpen.projects[hashAlpha], {
        optedOut: false,
        asked: [initialSetKey],
      });
      assert.equal(capturedBeta.length, 0);

      // Beta reaches the default second round later while alpha is still open.
      const betaRound2 = beta.coordinator.record({ type: "round-end" });
      await betaOpened.promise;

      // Both questions are open simultaneously and each project holds its own claim.
      const whileBothOpen = await readMemoryState(memoryPath);
      assert.equal(Object.keys(whileBothOpen.projects).length, 2);
      assert.deepEqual(whileBothOpen.projects[hashAlpha], {
        optedOut: false,
        asked: [initialSetKey],
      });
      assert.deepEqual(whileBothOpen.projects[hashBeta], {
        optedOut: false,
        asked: [initialSetKey],
      });

      // Confirm each captured question matches its project's items and timing.
      const alphaRound2Event = alpha.events
        .list()
        .find((event) => event.type === "round-end" && event.round === 2);
      const betaRound2Event = beta.events
        .list()
        .find((event) => event.type === "round-end" && event.round === 2);
      assert.ok(alphaRound2Event);
      assert.ok(betaRound2Event);
      assert.ok(
        Date.parse(alphaRound2Event.time) < Date.parse(betaRound2Event.time),
      );
      assert.equal(alpha.events.list().length, 5);
      assert.equal(beta.events.list().length, 5);

      assert.equal(capturedAlpha.length, 1);
      assert.equal(capturedBeta.length, 1);
      assert.equal(capturedAlpha[0].question.suggestedName, "alpha-docs-check");
      assert.equal(capturedBeta[0].question.suggestedName, "beta-docs-check");
      assert.deepEqual(capturedAlpha[0].eligibleItems, [
        ALPHA_SKILL_REF,
        DOCS_TOOL_REF,
      ]);
      assert.deepEqual(capturedBeta[0].eligibleItems, [
        ALPHA_SKILL_REF,
        DOCS_TOOL_REF,
      ]);
      assert.deepEqual(
        capturedAlpha[0].question.items.map((item) => ({
          ref: item.ref,
          checked: item.checked,
        })),
        [
          { ref: ALPHA_SKILL_REF, checked: true },
          { ref: DOCS_TOOL_REF, checked: false },
        ],
      );
      assert.deepEqual(
        capturedBeta[0].question.items.map((item) => ({
          ref: item.ref,
          checked: item.checked,
        })),
        [
          { ref: ALPHA_SKILL_REF, checked: true },
          { ref: DOCS_TOOL_REF, checked: false },
        ],
      );

      // Decline in alpha while opting out in beta.
      alphaAnswer.resolve({ choice: "not-now" });
      betaAnswer.resolve({ choice: "never-in-project" });
      await Promise.all([alphaRound2, betaRound2]);

      assert.deepEqual(answersAlpha, [{ choice: "not-now" }]);
      assert.deepEqual(answersBeta, [{ choice: "never-in-project" }]);

      const afterAnswers = await readMemoryState(memoryPath);
      assert.equal(afterAnswers.format, 1);
      assert.deepEqual(afterAnswers.projects[hashAlpha], {
        optedOut: false,
        asked: [initialSetKey],
      });
      assert.deepEqual(afterAnswers.projects[hashBeta], {
        optedOut: true,
        asked: [initialSetKey],
      });

      // No saved belt files are written anywhere.
      await assert.rejects(() => readFile(beltsDir, "utf8"), {
        code: "ENOENT",
      });
    },
  );

  await t.test(
    "reopening both with the same items in reverse order stays silent",
    async () => {
      alphaReopened = await openProjectCoordinator({
        eventsRoot: eventsAlphaRoot,
        memoryPath,
        sessionId: "session-alpha-reopened",
        project: projectAlpha,
        job: "Alpha docs reopened",
        now: alphaClock,
        present(question, eligibleItems) {
          capturedAlpha.push({
            question,
            eligibleItems: eligibleItems.map((item) => ({ ...item })),
          });
          return { choice: "not-now" };
        },
        onAnswer(_question, answer) {
          answersAlpha.push(answer);
        },
      });

      betaReopened = await openProjectCoordinator({
        eventsRoot: eventsBetaRoot,
        memoryPath,
        sessionId: "session-beta-reopened",
        project: projectBeta,
        job: "Beta docs reopened",
        now: betaClock,
        present(question, eligibleItems) {
          capturedBeta.push({
            question,
            eligibleItems: eligibleItems.map((item) => ({ ...item })),
          });
          return { choice: "not-now" };
        },
        onAnswer(_question, answer) {
          answersBeta.push(answer);
        },
      });

      for (const target of [alphaReopened, betaReopened]) {
        await target.coordinator.record({
          type: "load",
          item: DOCS_TOOL_REF,
          cause: "user",
        });
        await target.coordinator.record({
          type: "load",
          item: ALPHA_SKILL_REF,
          cause: "user",
        });
        await target.coordinator.record({ type: "round-end" });
        await target.coordinator.record({ type: "round-end" });
      }

      assert.equal(capturedAlpha.length, 1);
      assert.equal(capturedBeta.length, 1);
      assert.deepEqual(await alphaReopened.coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      assert.deepEqual(await betaReopened.coordinator.check(), {
        status: "skipped",
        reason: "opted-out",
      });

      const afterReopen = await readMemoryState(memoryPath);
      assert.deepEqual(afterReopen.projects[hashAlpha], {
        optedOut: false,
        asked: [initialSetKey],
      });
      assert.deepEqual(afterReopen.projects[hashBeta], {
        optedOut: true,
        asked: [initialSetKey],
      });
    },
  );

  await t.test(
    "adding a genuinely new item prompts only the declined project and leaves the opted-out project silent",
    async () => {
      await alphaReopened.coordinator.record({
        type: "load",
        item: BETA_SKILL_REF,
        cause: "user",
      });
      await betaReopened.coordinator.record({
        type: "load",
        item: BETA_SKILL_REF,
        cause: "user",
      });

      const [alphaOutcome, betaOutcome] = await Promise.all([
        alphaReopened.coordinator.check(),
        betaReopened.coordinator.check(),
      ]);

      assert.deepEqual(alphaOutcome, {
        status: "presented",
        items: [ALPHA_SKILL_REF, BETA_SKILL_REF, DOCS_TOOL_REF],
        optedOut: false,
      });
      assert.deepEqual(betaOutcome, {
        status: "skipped",
        reason: "opted-out",
      });

      assert.equal(capturedAlpha.length, 2);
      assert.equal(capturedBeta.length, 1);
      assert.deepEqual(capturedAlpha[1].eligibleItems, [
        ALPHA_SKILL_REF,
        BETA_SKILL_REF,
        DOCS_TOOL_REF,
      ]);
      assert.equal(
        capturedAlpha[1].question.suggestedName,
        "alpha-docs-reopened",
      );
      assert.deepEqual(answersAlpha, [
        { choice: "not-now" },
        { choice: "not-now" },
      ]);
      assert.deepEqual(answersBeta, [{ choice: "never-in-project" }]);

      // Alpha's fresh set is now claimed; beta remains opted out and unchanged.
      assert.deepEqual(await alphaReopened.coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      assert.deepEqual(await betaReopened.coordinator.check(), {
        status: "skipped",
        reason: "opted-out",
      });

      const finalMemory = await readMemoryState(memoryPath);
      assert.deepEqual(finalMemory.projects[hashAlpha], {
        optedOut: false,
        asked: [initialSetKey, expandedSetKey],
      });
      assert.deepEqual(finalMemory.projects[hashBeta], {
        optedOut: true,
        asked: [initialSetKey],
      });

      // Verify neither project consumed or wrote belt files.
      await assert.rejects(() => readFile(beltsDir, "utf8"), {
        code: "ENOENT",
      });
    },
  );
});

test("reversing which project opts out keeps claims independent under simultaneous round-two checks", async (t) => {
  const root = await createTempRoot(t);
  const eventsOneRoot = path.join(root, "events-one");
  const eventsTwoRoot = path.join(root, "events-two");
  const memoryPath = path.join(root, "shared-save-memory.json");
  const projectOne = path.join(root, "project-one");
  const projectTwo = path.join(root, "project-two");

  const hashOne = projectHash(projectOne);
  const hashTwo = projectHash(projectTwo);
  const initialSetKey = setKey([ALPHA_SKILL_REF, DOCS_TOOL_REF]);
  const expandedSetKey = setKey([
    ALPHA_SKILL_REF,
    BETA_SKILL_REF,
    DOCS_TOOL_REF,
  ]);

  const bothOpen = deferred();
  let openCount = 0;
  const releaseOne = deferred();
  const releaseTwo = deferred();

  const capturedOne = [];
  const capturedTwo = [];

  const one = await openProjectCoordinator({
    eventsRoot: eventsOneRoot,
    memoryPath,
    sessionId: "session-one-1",
    project: projectOne,
    job: "One check",
    now: fixedClock("2026-12-30T11:00:00.000Z"),
    async present(question, eligibleItems) {
      capturedOne.push({ question, eligibleItems });
      openCount++;
      if (openCount === 2) bothOpen.resolve();
      return releaseOne.promise;
    },
  });

  const two = await openProjectCoordinator({
    eventsRoot: eventsTwoRoot,
    memoryPath,
    sessionId: "session-two-1",
    project: projectTwo,
    job: "Two check",
    now: fixedClock("2026-12-30T11:00:05.000Z"),
    async present(question, eligibleItems) {
      capturedTwo.push({ question, eligibleItems });
      openCount++;
      if (openCount === 2) bothOpen.resolve();
      return releaseTwo.promise;
    },
  });

  for (const target of [one, two]) {
    await target.coordinator.record({
      type: "load",
      item: ALPHA_SKILL_REF,
      cause: "user",
    });
    await target.coordinator.record({
      type: "load",
      item: DOCS_TOOL_REF,
      cause: "user",
    });
    await target.coordinator.record({ type: "round-end" });
  }

  // Trigger both second rounds concurrently against the shared memory file.
  const firstPending = one.coordinator.record({ type: "round-end" });
  const secondPending = two.coordinator.record({ type: "round-end" });
  await bothOpen.promise;

  // This time project one opts out while project two declines.
  releaseOne.resolve({ choice: "never-in-project" });
  releaseTwo.resolve({ choice: "not-now" });
  await Promise.all([firstPending, secondPending]);

  assert.equal(capturedOne.length, 1);
  assert.equal(capturedTwo.length, 1);

  // Reopen with reversed item order, then add a new item to each.
  const oneReopened = await openProjectCoordinator({
    eventsRoot: eventsOneRoot,
    memoryPath,
    sessionId: "session-one-2",
    project: projectOne,
    job: "One reopened",
    now: fixedClock("2026-12-30T11:10:00.000Z"),
    present(question, eligibleItems) {
      capturedOne.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });
  const twoReopened = await openProjectCoordinator({
    eventsRoot: eventsTwoRoot,
    memoryPath,
    sessionId: "session-two-2",
    project: projectTwo,
    job: "Two reopened",
    now: fixedClock("2026-12-30T11:10:05.000Z"),
    present(question, eligibleItems) {
      capturedTwo.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  for (const target of [oneReopened, twoReopened]) {
    await target.coordinator.record({
      type: "load",
      item: DOCS_TOOL_REF,
      cause: "user",
    });
    await target.coordinator.record({
      type: "load",
      item: ALPHA_SKILL_REF,
      cause: "user",
    });
    await target.coordinator.record({
      type: "load",
      item: BETA_SKILL_REF,
      cause: "user",
    });
    await target.coordinator.record({ type: "round-end" });
  }

  const [oneOutcome, twoOutcome] = await Promise.all([
    oneReopened.coordinator.record({ type: "round-end" }),
    twoReopened.coordinator.record({ type: "round-end" }),
  ]);
  assert.ok(oneOutcome);
  assert.ok(twoOutcome);

  assert.equal(capturedOne.length, 1);
  assert.equal(capturedTwo.length, 2);

  const finalMemory = await readMemoryState(memoryPath);
  assert.deepEqual(finalMemory.projects[hashOne], {
    optedOut: true,
    asked: [initialSetKey],
  });
  assert.deepEqual(finalMemory.projects[hashTwo], {
    optedOut: false,
    asked: [initialSetKey, expandedSetKey],
  });
});
