import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  contextAnswerExpansionPreview,
  previewContextAnswerExpansion,
} from "../packages/picker/src/context-answer-expansion-preview.ts";
import { contextAnswerUnitPreview } from "../packages/picker/src/context-answer-unit-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function fileStore(path) {
  return {
    async read() {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await writeFile(path, text, "utf8");
    },
  };
}

function text(view) {
  return `${renderNodes(view.body)} ${view.announcement ?? ""}`;
}

function previewPair(saved, tokens) {
  const input = {
    key: { agent: "fixture-agent", model: "fixture-model" },
    report: { totalWindow: null, freeSpace: null },
    saved,
    values: tokens === undefined ? {} : { tokens: [tokens] },
    skillId: "fixture-skill",
    summaryTokens: 200,
    fullTokens: 2_200,
  };
  return {
    unit: text(contextAnswerUnitPreview(input)),
    expansion: contextAnswerExpansionPreview(input),
    details: previewContextAnswerExpansion(input),
  };
}

function scoreFor(state) {
  return calculateLoadScore({
    items: state.items.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: true,
      id: item.id,
    })),
    totalContext: state.available.tokens ?? undefined,
  });
}

test("unit and expansion previews agree on a missing model window through save and expansion", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "context-preview-agreement-"));
  const directory = await realpath(root);
  t.after(async () => rm(directory, { recursive: true, force: true }));

  const key = { agent: "fixture-agent", model: "fixture-model" };
  const otherKey = { agent: "fixture-agent", model: "other-fixture-model" };
  const settingsPath = resolve(directory, "context-sizes.json");
  const store = openContextSizes(fileStore(settingsPath));

  const empty = previewPair(await store.get(key));
  assert.match(empty.unit, /Current full context window: not set/);
  assert.match(empty.unit, /Estimated free space: not known/);
  assert.equal(empty.details.draftStatus, "absent");
  assert.equal(empty.details.before.fullWindowTokens, null);
  assert.equal(empty.details.before.freeSpaceAfterTokens, null);
  assert.match(text(empty.expansion), /Free space not known/);
  assert.equal(scoreFor(empty.details.before.context).contextCapacity, null);
  assert.equal(scoreFor(empty.details.before.context).display, "unknown");

  const supported = previewPair(await store.get(key), "120000");
  assert.match(supported.unit, /Proposed full context window: 120000 tokens/);
  assert.equal(supported.details.draftStatus, "valid");
  assert.equal(supported.details.draftTokens, 120_000);
  assert.equal(supported.details.after.fullWindowTokens, 120_000);
  assert.equal(supported.details.after.freeSpaceBeforeTokens, 119_800);
  assert.equal(supported.details.after.freeSpaceAfterTokens, 117_800);
  assert.match(
    supported.details.after.freeSpaceAfterLabel,
    /Free space: 117800 tokens \(estimate\)/,
  );
  assert.match(
    text(supported.expansion),
    /Proposed full context window: 120000 tokens/,
  );

  const invalid = previewPair(await store.get(key), "12O000");
  assert.match(invalid.unit, /whole number using digits only/i);
  assert.equal(invalid.details.draftStatus, "invalid");
  assert.equal(invalid.details.after, null);
  assert.doesNotMatch(
    text(invalid.expansion),
    /Proposed full context window: \d/,
  );

  const corrected = previewPair(await store.get(key), "240000");
  assert.match(corrected.unit, /Proposed full context window: 240000 tokens/);
  assert.equal(corrected.details.draftStatus, "valid");
  assert.equal(corrected.details.after.fullWindowTokens, 240_000);
  assert.equal(corrected.details.after.freeSpaceBeforeTokens, 239_800);
  assert.equal(corrected.details.after.freeSpaceAfterTokens, 237_800);

  const initial = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: corrected.details.draftTokens,
  });
  const summary = changeContext(
    initial,
    {
      type: "load",
      items: [{ id: "fixture-skill", kind: "skill", tokens: 200 }],
    },
    {
      phase: "start",
      report: { totalWindow: null, freeSpace: null },
      userSetting: corrected.details.draftTokens,
    },
  );
  const full = changeContext(
    summary,
    {
      type: "expand",
      items: [{ id: "fixture-skill", kind: "skill", tokens: 2_200 }],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: corrected.details.draftTokens,
    },
  );
  assert.equal(summary.available.tokens, 240_000);
  assert.equal(scoreFor(summary).contextCapacity, 240_000);
  assert.equal(scoreFor(summary).tokensUsed, 200);
  assert.equal(full.available.tokens, 240_000);
  assert.equal(scoreFor(full).contextCapacity, 240_000);
  assert.equal(scoreFor(full).tokensUsed, 2_200);
  assert.notEqual(scoreFor(summary).display, scoreFor(full).display);

  await store.set(key, corrected.details.draftTokens);
  const reopened = openContextSizes(fileStore(settingsPath));
  assert.deepEqual(await reopened.get(key), { state: "set", tokens: 240_000 });
  assert.deepEqual(await reopened.get(otherKey), { state: "unasked" });
  assert.match(
    previewPair(await reopened.get(key)).unit,
    /240000 tokens \(estimate\)/,
  );
  assert.match(previewPair(await reopened.get(otherKey)).unit, /not set/);
});
