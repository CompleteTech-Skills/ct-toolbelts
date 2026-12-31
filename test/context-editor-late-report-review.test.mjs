import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  contextEditorLateReportReview,
  summarizeLateReportEdit,
} from "../packages/picker/src/context-editor-late-report-review.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
      writes += 1;
    },
  };
}

function seeded(entries) {
  const map = {};
  for (const [key, value] of entries) {
    map[JSON.stringify([key.agent, key.model])] = value;
  }
  return JSON.stringify(map);
}

test("shows draft, saved fallback, and reported window separately when a report arrives mid-edit", async () => {
  const key = { agent: "codex", model: "model-alpha" };
  const file = memoryFile(seeded([[key, 64_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));
  const before = { totalWindow: null, freeSpace: null };
  const after = { totalWindow: 128_000, freeSpace: null };

  const state = await flow.edit({ key, report: after, personPresent: true });
  const draft = "96k";
  const view = contextEditorLateReportReview({
    state,
    draft,
    previousReport: before,
  });
  const html = renderNodes(view.body);

  assert.equal(view.title, "Context size edit review");
  assert.match(html, /Review for codex \/ model-alpha\./);
  assert.match(
    html,
    /A reported context window \(128000 tokens\) arrived for codex \/ model-alpha/,
  );
  assert.match(html, /Draft \(not saved\)<\/dt><dd><code>96k<\/code><\/dd>/);
  assert.match(html, /Saved fallback<\/dt><dd>64000 tokens \(estimate\)<\/dd>/);
  assert.match(html, /Reported total window<\/dt><dd>128000 tokens<\/dd>/);
  assert.match(html, /not treated as a measurement/i);
  assert.match(html, /Applies now: reported total window \(128000 tokens\)/);
  assert.match(
    html,
    /If reporting stops: saved fallback \(64000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );
  assert.match(
    view.announcement,
    /arrived for codex \/ model-alpha.*Applies now: reported total window/,
  );
  assert.doesNotMatch(html, /<form|<input|<button/);
  assert.equal(file.writes, 0);
});

test("handles a report arriving and then disappearing while preserving an incomplete draft", async () => {
  const key = { agent: "claude", model: "model-beta" };
  const file = memoryFile(seeded([[key, 80_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  const absent = { totalWindow: null, freeSpace: null };
  const reported = { totalWindow: 200_000, freeSpace: null };
  const draft = "150,";

  const arrivedState = await flow.edit({
    key,
    report: reported,
    personPresent: true,
  });
  const arrivedSummary = summarizeLateReportEdit({
    state: arrivedState,
    draft,
    previousReport: absent,
  });
  assert.equal(arrivedSummary.reportStatus, "arrived");
  assert.equal(arrivedSummary.draftText, "150,");
  assert.equal(arrivedSummary.draftStatus, "incomplete");
  assert.match(
    arrivedSummary.appliesNow,
    /reported total window \(200000 tokens\)/,
  );

  const disappearedState = await flow.edit({
    key,
    report: absent,
    personPresent: true,
  });
  const disappearedView = contextEditorLateReportReview({
    state: disappearedState,
    draft,
    previousReport: reported,
  });
  const html = renderNodes(disappearedView.body);

  assert.match(html, /data-report-transition="disappeared"/);
  assert.match(
    html,
    /The reported context window disappeared for claude \/ model-beta/,
  );
  assert.match(html, /<code>150,<\/code>/);
  assert.match(html, /not treated as a measurement/i);
  assert.match(html, /Applies now: saved fallback \(80000 tokens, estimate\)/);
  assert.match(
    html,
    /If reporting stops: saved fallback \(80000 tokens, estimate\) would apply for claude \/ model-beta/,
  );
  assert.match(html, /Free space: 80000 tokens \(estimate\)/);
  assert.match(disappearedView.announcement, /disappeared/);
  assert.equal(file.writes, 0);
});

test("keeps agent and model identity separate when switching to another model with the same window", async () => {
  const modelA = { agent: "codex", model: "model-a" };
  const modelB = { agent: "codex", model: "model-b" };
  const sameWindow = { totalWindow: 128_000, freeSpace: null };
  const file = memoryFile(
    seeded([
      [modelA, 64_000],
      [modelB, 96_000],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));

  const stateA = await flow.edit({
    key: modelA,
    report: sameWindow,
    personPresent: true,
  });
  const htmlA = renderNodes(
    contextEditorLateReportReview({ state: stateA, draft: "100" }).body,
  );
  assert.match(htmlA, /codex \/ model-a/);
  assert.match(
    htmlA,
    /Saved fallback<\/dt><dd>64000 tokens \(estimate\)<\/dd>/,
  );
  assert.doesNotMatch(htmlA, /model-b/);
  assert.doesNotMatch(htmlA, /96000 tokens/);

  const stateB = await flow.edit({
    key: modelB,
    report: sameWindow,
    personPresent: true,
  });
  const htmlB = renderNodes(
    contextEditorLateReportReview({ state: stateB, draft: "100" }).body,
  );
  assert.match(htmlB, /codex \/ model-b/);
  assert.match(
    htmlB,
    /Saved fallback<\/dt><dd>96000 tokens \(estimate\)<\/dd>/,
  );
  assert.doesNotMatch(htmlB, /model-a/);
  assert.doesNotMatch(htmlB, /64000 tokens/);
  assert.equal(file.writes, 0);
});

test("explains unanswered prompt state when reporting stops", async () => {
  const key = { agent: "codex", model: "unasked-model" };
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));

  const state = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  const view = contextEditorLateReportReview({
    state,
    draft: "128000",
    previousReport: { totalWindow: null, freeSpace: null },
  });
  const html = renderNodes(view.body);

  assert.match(
    html,
    /Saved fallback<\/dt><dd>Not set yet \(unanswered\)<\/dd>/,
  );
  assert.match(html, /Applies now: reported total window \(128000 tokens\)/);
  assert.match(
    html,
    /If reporting stops: no saved fallback would apply because this prompt is unanswered for codex \/ unasked-model; capacity would be unknown/,
  );
  assert.match(html, /not saved or treated as a measurement/i);
  assert.equal(file.writes, 0);
});

test("labels free space derived from a saved estimate as an estimate", async () => {
  const key = { agent: "claude", model: "saved-estimate-model" };
  const file = memoryFile(seeded([[key, 100_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const view = contextEditorLateReportReview({
    state,
    draft: "",
  });
  const html = renderNodes(view.body);

  assert.equal(state.estimate, true);
  assert.match(
    html,
    /Draft \(not saved\)<\/dt><dd><code>\(empty\)<\/code><\/dd>/,
  );
  assert.match(
    html,
    /Saved fallback<\/dt><dd>100000 tokens \(estimate\)<\/dd>/,
  );
  assert.match(html, /Applies now: saved fallback \(100000 tokens, estimate\)/);
  assert.match(html, /Free space: 100000 tokens \(estimate\)/);
  assert.doesNotMatch(html, /<form|<input|<button/);
  assert.equal(file.writes, 0);
});

test("does not compare a draft or saved fallback to a free-space-only report", async () => {
  const key = { agent: "codex", model: "free-space-only" };
  const file = memoryFile(seeded([[key, 128_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 32_000 },
    personPresent: true,
  });
  const summary = summarizeLateReportEdit({
    state,
    draft: "96000",
  });
  const html = renderNodes(
    contextEditorLateReportReview({ state, draft: "96000" }).body,
  );

  assert.equal(summary.reportStatus, "free-space-only");
  assert.match(
    html,
    /Only free space is reported for codex \/ free-space-only/,
  );
  assert.match(html, /is not compared to the saved total window/i);
  assert.match(html, /Applies now: saved fallback \(128000 tokens, estimate\)/);
  assert.match(
    html,
    /If reporting stops: saved fallback \(128000 tokens, estimate\) would apply for codex \/ free-space-only/,
  );
  assert.match(
    html,
    /Reported free space<\/dt><dd>Free space: 32000 tokens<\/dd>/,
  );
  assert.doesNotMatch(
    html,
    /Reported free space<\/dt><dd>Free space: 32000 tokens \(estimate\)<\/dd>/,
  );

  const midSessionState = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 32_000 },
    personPresent: true,
    phase: "mid-session",
  });
  const midHtml = renderNodes(
    contextEditorLateReportReview({ state: midSessionState, draft: "96000" })
      .body,
  );
  assert.match(midHtml, /Applies now: reported free space \(32000 tokens\)/);
  assert.match(midHtml, /is not compared to the saved total window/i);
  assert.equal(file.writes, 0);
});

test("does not label a session-start free-space report as an estimate without a saved answer", async () => {
  const key = { agent: "codex", model: "unanswered-free-space-only" };
  const flow = createContextPromptFlow(openContextSizes(memoryFile(undefined)));
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 32_000 },
    personPresent: true,
  });
  const html = renderNodes(
    contextEditorLateReportReview({ state, draft: "" }).body,
  );

  assert.equal(state.estimate, true);
  assert.match(
    html,
    /Reported free space<\/dt><dd>Free space: 32000 tokens<\/dd>/,
  );
  assert.doesNotMatch(
    html,
    /Reported free space<\/dt><dd>Free space: 32000 tokens \(estimate\)<\/dd>/,
  );
});
