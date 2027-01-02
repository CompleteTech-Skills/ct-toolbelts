import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const skillName = "ref-only";
const repository = "example-org/synthetic-skills";
const folder = `skills/${skillName}`;

const SUMMARY_MARKER = "SUMMARY-ONLY-MARKER";
const INSTRUCTIONS_MARKER = "INSTRUCTIONS-BODY-MARKER";
const FIRST_REF_MARKER = "FIRST-REFERENCE-MARKER";
const SECOND_REF_MARKER = "SECOND-REFERENCE-MARKER";

function makeSnapshot(version, files) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const tree = (...entries) => {
    const bytes = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const directories = new Map();
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    let children = directories;
    for (const part of parts.slice(0, -1)) {
      if (!children.has(part)) children.set(part, new Map());
      children = children.get(part);
    }
    children.set(parts.at(-1), Buffer.from(contents));
  }
  const makeTree = (entries) =>
    tree(
      ...[...entries]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, makeTree(value)]
            : ["100644", name, objectId("blob", value)],
        ),
    );
  const skillTree = makeTree(directories);
  const root = tree(["40000", "skills", tree(["40000", skillName, skillTree])]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${version}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, contents]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(contents),
    })),
  };
}

function createBridgeTracker(events, measured) {
  let state = startUsageContext(measured);
  state = applyUsageContext(state, { events });
  return state;
}

test("reference-only skill usage retains only delivered text across separate histories and refuses reads after removal", async (t) => {
  const temporary = await mkdtemp(
    join(tmpdir(), "skill-reference-only-retention-"),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const skillMarkdown = [
    "---",
    `name: ${skillName}`,
    `description: ${SUMMARY_MARKER} synthetic skill description.`,
    "---",
    `${INSTRUCTIONS_MARKER} inert guidance kept out of summary delivery.`,
    "Consult references/first.txt or references/second.txt only when requested.",
    "",
  ].join("\n");
  const firstReference = `${FIRST_REF_MARKER} inert bundled reference one.\n`;
  const secondReference = `${SECOND_REF_MARKER} inert bundled reference two.\n`;

  const snapshot = makeSnapshot("synthetic-v1", {
    "SKILL.md": skillMarkdown,
    "references/first.txt": firstReference,
    "references/second.txt": secondReference,
  });
  const cachedFolder = await cacheSkillFolder({
    ...snapshot,
    cacheRoot,
    readSnapshot: async () => snapshot,
  });

  const skill = await describeSkill(skillName, cachedFolder);
  assert.equal(
    skill.shown,
    `skill ${skillName}: ${SUMMARY_MARKER} synthetic skill description.`,
  );
  assert.doesNotMatch(
    skill.shown,
    new RegExp(
      `${INSTRUCTIONS_MARKER}|${FIRST_REF_MARKER}|${SECOND_REF_MARKER}`,
    ),
  );

  // Separate reader instance for delivery checks.
  const loaded = new Set([skillName]);
  const reader = createSkillReader((name) => loaded.has(name));
  reader.add(skill);

  const expectedSummaryTokens = estimateItemSize(skill.shown);
  const expectedRefOnlyTokens = estimateItemSize(skill.shown + firstReference);

  // History A: summary only, then unload.
  const summaryEvents = [
    { kind: "skill", name: skillName, event: "loaded", text: skill.shown },
  ];
  const summaryUsageBeforeUnload = contextUsage({ events: summaryEvents });
  assert.equal(summaryUsageBeforeUnload.basis, "estimated");
  assert.equal(summaryUsageBeforeUnload.items.length, 1);
  assert.deepEqual(summaryUsageBeforeUnload.items[0], {
    kind: "skill",
    name: skillName,
    tokens: expectedSummaryTokens,
    loaded: true,
    resident: false,
    inContext: true,
    charactersUntilNextToken: 1,
    trailingCharactersToRemoveForOneToken: 4,
  });

  summaryEvents.push({ kind: "skill", name: skillName, event: "unloaded" });
  const summaryUsageAfterUnload = contextUsage({ events: summaryEvents });
  assert.deepEqual(summaryUsageAfterUnload.items[0], {
    kind: "skill",
    name: skillName,
    tokens: expectedSummaryTokens,
    loaded: false,
    resident: false,
    inContext: true,
    charactersUntilNextToken: 1,
    trailingCharactersToRemoveForOneToken: 4,
  });
  const summaryBridge = createBridgeTracker(summaryEvents, {
    report: { totalWindow: 1000, freeSpace: null },
    userSetting: null,
  });
  const summaryReport = getScoreInput(summaryBridge);
  assert.equal(summaryReport.usageBasis, "estimated");
  assert.equal(summaryReport.usageEstimate, true);
  assert.equal(summaryReport.estimate, true);
  assert.equal(summaryReport.contextBasis, "total-window");
  assert.equal(summaryBridge.context.items.length, 1);
  assert.equal(summaryBridge.context.items[0].tokens, expectedSummaryTokens);
  assert.equal(summaryReport.input.items[0].tokens, expectedSummaryTokens);

  // History B: summary + one bundled reference read (no full instructions), then unload.
  const deliveredFirstRef = await reader.read(
    skillName,
    "references/first.txt",
  );
  assert.equal(deliveredFirstRef, firstReference);
  assert.match(deliveredFirstRef, new RegExp(FIRST_REF_MARKER));
  assert.doesNotMatch(
    deliveredFirstRef,
    new RegExp(`${SUMMARY_MARKER}|${INSTRUCTIONS_MARKER}|${SECOND_REF_MARKER}`),
  );

  const refOnlyEvents = [
    { kind: "skill", name: skillName, event: "loaded", text: skill.shown },
    {
      kind: "skill",
      name: skillName,
      event: "instructions-read",
      part: "file:references/first.txt",
      text: deliveredFirstRef,
      textMode: "additional",
    },
  ];
  const refOnlyUsageBeforeUnload = contextUsage({ events: refOnlyEvents });
  assert.equal(refOnlyUsageBeforeUnload.items[0].tokens, expectedRefOnlyTokens);
  assert.equal(refOnlyUsageBeforeUnload.items[0].loaded, true);
  assert.equal(refOnlyUsageBeforeUnload.items[0].inContext, true);

  // Re-reading the same reference adds no extra text to estimated context.
  const repeatedFirstRef = await reader.read(skillName, "references/first.txt");
  assert.equal(repeatedFirstRef, firstReference);
  refOnlyEvents.push({
    kind: "skill",
    name: skillName,
    event: "instructions-read",
    part: "file:references/first.txt",
    text: repeatedFirstRef,
    textMode: "additional",
  });
  assert.equal(
    contextUsage({ events: refOnlyEvents }).items[0].tokens,
    expectedRefOnlyTokens,
  );

  refOnlyEvents.push({ kind: "skill", name: skillName, event: "unloaded" });
  const refOnlyUsageAfterUnload = contextUsage({ events: refOnlyEvents });
  assert.deepEqual(refOnlyUsageAfterUnload.items[0], {
    kind: "skill",
    name: skillName,
    tokens: expectedRefOnlyTokens,
    loaded: false,
    resident: false,
    inContext: true,
    charactersUntilNextToken: 1,
    trailingCharactersToRemoveForOneToken: 4,
  });

  // Check bridge retention under unknown-context fallback rules as well.
  const refOnlyBridge = createBridgeTracker(refOnlyEvents, {
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const refOnlyReport = getScoreInput(refOnlyBridge);
  assert.equal(refOnlyReport.usageBasis, "estimated");
  assert.equal(refOnlyReport.contextBasis, "unknown");
  assert.equal(refOnlyReport.usageEstimate, true);
  assert.equal(refOnlyReport.contextEstimate, true);
  assert.equal(refOnlyReport.estimate, true);
  assert.equal(refOnlyBridge.context.items.length, 1);
  assert.equal(refOnlyBridge.context.items[0].tokens, expectedRefOnlyTokens);
  assert.equal(refOnlyReport.input.items[0].tokens, expectedRefOnlyTokens);

  // History C: summary + one reference read + later full instruction read, then unload.
  const deliveredInstructions = await reader.read(skillName);
  assert.equal(
    deliveredInstructions,
    `${skillMarkdown}\n\nFolder: ${cachedFolder.path}\nOther shipped files: references/first.txt, references/second.txt. Pass the file path as file to read one.`,
  );
  assert.match(deliveredInstructions, new RegExp(INSTRUCTIONS_MARKER));
  assert.doesNotMatch(
    deliveredInstructions,
    new RegExp(`${FIRST_REF_MARKER}|${SECOND_REF_MARKER}`),
  );

  const expectedWithInstructionsTokens = estimateItemSize(
    skill.shown + deliveredFirstRef + deliveredInstructions,
  );
  const withInstructionsEvents = [
    { kind: "skill", name: skillName, event: "loaded", text: skill.shown },
    {
      kind: "skill",
      name: skillName,
      event: "instructions-read",
      part: "file:references/first.txt",
      text: deliveredFirstRef,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: skillName,
      event: "instructions-read",
      part: "instructions",
      text: deliveredInstructions,
      textMode: "additional",
    },
  ];
  const withInstructionsBeforeUnload = contextUsage({
    events: withInstructionsEvents,
  });
  assert.equal(
    withInstructionsBeforeUnload.items[0].tokens,
    expectedWithInstructionsTokens,
  );

  withInstructionsEvents.push({
    kind: "skill",
    name: skillName,
    event: "unloaded",
  });
  const withInstructionsAfterUnload = contextUsage({
    events: withInstructionsEvents,
  });
  assert.deepEqual(withInstructionsAfterUnload.items[0], {
    kind: "skill",
    name: skillName,
    tokens: expectedWithInstructionsTokens,
    loaded: false,
    resident: false,
    inContext: true,
    charactersUntilNextToken: 1,
    trailingCharactersToRemoveForOneToken: 4,
  });

  const withInstructionsBridge = createBridgeTracker(withInstructionsEvents, {
    report: { totalWindow: 1000, freeSpace: null },
    userSetting: null,
  });
  assert.equal(
    withInstructionsBridge.context.items[0].tokens,
    expectedWithInstructionsTokens,
  );
  assert.equal(
    getScoreInput(withInstructionsBridge).input.items[0].tokens,
    expectedWithInstructionsTokens,
  );

  // Strict ordering across the three separate histories.
  assert.ok(
    expectedSummaryTokens < expectedRefOnlyTokens,
    "reading one reference must strictly exceed summary-only estimate",
  );
  assert.ok(
    expectedRefOnlyTokens < expectedWithInstructionsTokens,
    "reading full instructions later must strictly exceed reference-only estimate",
  );

  // Reported usage takes precedence over estimated fallback when supplied.
  const reported = [
    {
      kind: "skill",
      name: skillName,
      tokens: 7,
      loaded: false,
      resident: false,
      inContext: true,
      charactersUntilNextToken: null,
      trailingCharactersToRemoveForOneToken: null,
    },
  ];
  const reportedResult = contextUsage({
    reported,
    events: withInstructionsEvents,
  });
  assert.equal(reportedResult.basis, "reported");
  assert.deepEqual(reportedResult.items, reported);

  // After removal, attempting to read the second bundled reference must fail
  // without leaking any file contents or adding retained context text.
  loaded.delete(skillName);
  reader.remove(skillName);

  let refusalMessage = "";
  await assert.rejects(
    async () => {
      await reader.read(skillName, "references/second.txt");
    },
    (error) => {
      refusalMessage = error instanceof Error ? error.message : String(error);
      assert.match(
        refusalMessage,
        new RegExp(
          `${skillName} is not loaded\\. Do not follow it from memory\\.`,
        ),
      );
      return true;
    },
  );
  assert.doesNotMatch(
    refusalMessage,
    new RegExp(
      `${SUMMARY_MARKER}|${INSTRUCTIONS_MARKER}|${FIRST_REF_MARKER}|${SECOND_REF_MARKER}`,
    ),
  );

  // Re-checking usage and bridge state after the refused read confirms no new text entered context.
  const unchangedUsage = contextUsage({ events: refOnlyEvents });
  assert.equal(unchangedUsage.items[0].tokens, expectedRefOnlyTokens);
  assert.equal(unchangedUsage.items[0].loaded, false);
  assert.equal(unchangedUsage.items[0].inContext, true);

  const unchangedBridge = applyUsageContext(refOnlyBridge, {
    events: refOnlyEvents,
  });
  assert.equal(unchangedBridge, refOnlyBridge);
  assert.equal(unchangedBridge.context.items[0].tokens, expectedRefOnlyTokens);
});
