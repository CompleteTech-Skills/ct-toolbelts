import assert from "node:assert/strict";
import test from "node:test";
import {
  contextEditorLateReportReview,
  summarizeLateReportEdit,
} from "../packages/picker/src/context-editor-late-report-review.ts";
import { createContextPromptModelReturn } from "../packages/picker/src/context-prompt-model-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryStore() {
  const values = new Map();
  let writes = 0;
  const id = (key) => JSON.stringify([key.agent, key.model]);
  return {
    values,
    get writes() {
      return writes;
    },
    store: {
      async get(key) {
        const value = values.get(id(key));
        if (value === undefined) return { state: "unasked" };
        return value === "skipped"
          ? { state: "skipped" }
          : { state: "set", tokens: value };
      },
      async set(key, tokens) {
        values.set(id(key), tokens);
        writes += 1;
      },
      async skip(key) {
        values.set(id(key), "skipped");
        writes += 1;
      },
      async setIfUnasked(key, tokens) {
        if (values.has(id(key))) return false;
        values.set(id(key), tokens);
        writes += 1;
        return true;
      },
      async skipIfUnasked(key) {
        if (values.has(id(key))) return false;
        values.set(id(key), "skipped");
        writes += 1;
        return true;
      },
    },
  };
}

const noReport = { totalWindow: null, freeSpace: null };
const request = (agent, model, report = noReport) => ({
  key: { agent, model },
  report,
  personPresent: true,
});

for (const scenario of [
  {
    name: "agrees with the draft",
    draft: "128000",
    report: { totalWindow: 128_000, freeSpace: null },
  },
  {
    name: "differs from the draft",
    draft: "64000",
    report: { totalWindow: 200_000, freeSpace: null },
  },
]) {
  test(`compares resumed prompt with late report review when the arriving report ${scenario.name}`, async () => {
    const mem = memoryStore();
    const { store, values } = mem;
    const flow = createContextPromptModelReturn(store);
    const first = request("codex", "shared-model");
    const other = request("codex", "other-model");

    const opened = await flow.open(first);
    assert.equal(opened.shouldPrompt, true);
    assert.equal(opened.freeSpaceLabel, "Free space not known");
    flow.setDraft(scenario.draft);

    const switched = await flow.open(other);
    assert.equal(switched.shouldPrompt, true);
    assert.deepEqual(switched.interrupted, [
      { key: first.key, draft: scenario.draft },
    ]);

    const answeredOther = await flow.handle({
      action: ["save-context-size"],
      agent: [other.key.agent],
      model: [other.key.model],
      tokens: ["96000"],
    });
    assert.equal(answeredOther.problem, null);
    assert.equal(answeredOther.shouldPrompt, false);
    assert.deepEqual(answeredOther.saved, { state: "set", tokens: 96_000 });
    assert.equal(
      answeredOther.freeSpaceLabel,
      "Free space: 96000 tokens (estimate)",
    );

    const returned = await flow.returnTo(
      first.key,
      request("codex", "shared-model", scenario.report),
    );
    const totalWindow = scenario.report.totalWindow;
    assert.equal(returned.shouldPrompt, false);
    assert.equal(returned.view, null);
    assert.equal(returned.draft, "");
    assert.deepEqual(returned.currentPair, first.key);
    assert.deepEqual(returned.saved, { state: "unasked" });
    assert.deepEqual(returned.chosen, { tokens: totalWindow, estimate: false });
    assert.equal(returned.estimate, false);
    assert.equal(returned.freeSpaceLabel, `Free space: ${totalWindow} tokens`);
    assert.deepEqual(await store.get(first.key), { state: "unasked" });
    assert.deepEqual(await store.get(other.key), {
      state: "set",
      tokens: 96_000,
    });
    assert.equal(values.size, 1);

    const writesBeforeReview = mem.writes;
    const summary = summarizeLateReportEdit({
      state: returned,
      draft: scenario.draft,
      previousReport: noReport,
    });
    assert.equal(summary.agent, first.key.agent);
    assert.equal(summary.model, first.key.model);
    assert.equal(summary.reportStatus, "arrived");
    assert.equal(summary.draftText, scenario.draft);
    assert.equal(summary.draftStatus, "candidate");
    assert.equal(summary.savedFallbackLabel, "Not set yet (unanswered)");
    assert.equal(summary.reportedWindowLabel, `${totalWindow} tokens`);
    assert.equal(
      summary.appliesNow,
      `Applies now: reported total window (${totalWindow} tokens).`,
    );
    assert.equal(summary.freeSpaceLabel, returned.freeSpaceLabel);

    const review = contextEditorLateReportReview({
      state: returned,
      draft: scenario.draft,
      previousReport: noReport,
    });
    const html = renderNodes(review.body);
    assert.equal(review.title, "Context size edit review");
    assert.match(html, /data-report-transition="arrived"/);
    assert.match(
      html,
      new RegExp(
        `Draft \\(not saved\\)<\\/dt><dd><code>${scenario.draft}<\\/code><\\/dd>`,
      ),
    );
    assert.match(
      html,
      /Saved fallback<\/dt><dd>Not set yet \(unanswered\)<\/dd>/,
    );
    assert.match(
      html,
      new RegExp(
        `Reported total window<\\/dt><dd>${totalWindow} tokens<\\/dd>`,
      ),
    );
    assert.match(
      html,
      new RegExp(
        `Applies now: reported total window \\(${totalWindow} tokens\\)\\.`,
      ),
    );
    assert.match(
      html,
      /If reporting stops: no saved fallback would apply because this prompt is unanswered for codex \/ shared-model; capacity would be unknown\./,
    );
    assert.match(html, /not saved or treated as a measurement/i);
    assert.match(
      html,
      new RegExp(`Free space: ${totalWindow} tokens(?! \\(estimate\\))`),
    );
    assert.doesNotMatch(html, /<form|<input|<button/);
    assert.equal(mem.writes, writesBeforeReview);
  });
}

test("preserves the draft and matches the review when an arriving report disappears before return", async () => {
  const { store, values } = memoryStore();
  const flow = createContextPromptModelReturn(store);
  const first = request("codex", "shared-model");
  const other = request("codex", "other-model");
  const midReport = { totalWindow: 128_000, freeSpace: null };

  await flow.open(first);
  flow.setDraft("48000");

  await flow.open(other);
  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: [other.key.agent],
    model: [other.key.model],
  });
  assert.equal(skipped.problem, null);
  assert.deepEqual(skipped.saved, { state: "skipped" });

  // The report appeared while away and disappeared again before the next visit.
  const returned = await flow.returnTo(
    first.key,
    request("codex", "shared-model", noReport),
  );
  assert.equal(returned.shouldPrompt, true);
  assert.equal(returned.draft, "48000");
  assert.deepEqual(returned.saved, { state: "unasked" });
  assert.equal(returned.chosen, null);
  assert.equal(returned.estimate, true);
  assert.equal(returned.freeSpaceLabel, "Free space not known");
  assert.match(
    renderNodes(returned.view.body),
    /Current: codex \/ shared-model/,
  );
  assert.match(renderNodes(returned.view.body), /value="48000"/);
  assert.deepEqual(await store.get(first.key), { state: "unasked" });
  assert.deepEqual(await store.get(other.key), { state: "skipped" });
  assert.equal(values.size, 1);

  const summary = summarizeLateReportEdit({
    state: returned,
    draft: returned.draft,
    previousReport: midReport,
  });
  assert.equal(summary.reportStatus, "disappeared");
  assert.equal(summary.draftText, "48000");
  assert.equal(summary.draftStatus, "candidate");
  assert.equal(summary.reportedWindowLabel, "Not reported");
  assert.equal(summary.appliesNow, "Applies now: none (capacity is unknown).");
  assert.equal(summary.freeSpaceLabel, returned.freeSpaceLabel);

  const review = contextEditorLateReportReview({
    state: returned,
    draft: returned.draft,
    previousReport: midReport,
  });
  const html = renderNodes(review.body);
  assert.match(html, /data-report-transition="disappeared"/);
  assert.match(
    html,
    /The reported context window disappeared for codex \/ shared-model/,
  );
  assert.match(html, /<code>48000<\/code>/);
  assert.match(html, /Applies now: none \(capacity is unknown\)\./);
  assert.match(html, /Free space not known/);
  assert.match(review.announcement, /disappeared/);
  assert.doesNotMatch(html, /<form|<input|<button/);
});

test("keeps a separate answer for the same model name under another agent and does not re-ask completed choices", async () => {
  const { store, values } = memoryStore();
  const flow = createContextPromptModelReturn(store);
  const codex = request("codex", "shared-model");
  const claude = request("claude-code", "shared-model");

  await flow.open(codex);
  flow.setDraft("48000");

  await flow.open(claude);
  const savedClaude = await flow.handle({
    action: ["save-context-size"],
    agent: [claude.key.agent],
    model: [claude.key.model],
    tokens: ["96000"],
  });
  assert.equal(savedClaude.problem, null);
  assert.deepEqual(savedClaude.saved, { state: "set", tokens: 96_000 });
  assert.equal(
    savedClaude.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );

  // Returning to codex with a late report leaves claude-code's answer untouched.
  const returnedCodex = await flow.returnTo(
    codex.key,
    request("codex", "shared-model", { totalWindow: 128_000, freeSpace: null }),
  );
  assert.equal(returnedCodex.shouldPrompt, false);
  assert.deepEqual(returnedCodex.saved, { state: "unasked" });
  assert.equal(returnedCodex.estimate, false);
  assert.equal(returnedCodex.freeSpaceLabel, "Free space: 128000 tokens");
  assert.deepEqual(await store.get(claude.key), {
    state: "set",
    tokens: 96_000,
  });
  assert.equal(values.size, 1);

  const codexReviewHtml = renderNodes(
    contextEditorLateReportReview({
      state: returnedCodex,
      draft: "48000",
      previousReport: noReport,
    }).body,
  );
  assert.match(codexReviewHtml, /codex \/ shared-model/);
  assert.doesNotMatch(codexReviewHtml, /claude-code/);
  assert.doesNotMatch(codexReviewHtml, /96000 tokens/);

  // Revisiting the completed claude-code choice does not repeat the initial question.
  const revisitedClaude = await flow.open(claude);
  assert.equal(revisitedClaude.shouldPrompt, false);
  assert.equal(revisitedClaude.view, null);
  assert.equal(revisitedClaude.draft, "");
  assert.deepEqual(revisitedClaude.saved, { state: "set", tokens: 96_000 });
  assert.equal(revisitedClaude.estimate, true);
  assert.equal(
    revisitedClaude.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );

  // Skipping a model is also a completed choice that is not re-asked on revisit.
  const skippedPair = request("pi", "shared-model");
  const openPi = await flow.open(skippedPair);
  assert.equal(openPi.shouldPrompt, true);
  const skippedPi = await flow.handle({
    action: ["skip-context-size"],
    agent: [skippedPair.key.agent],
    model: [skippedPair.key.model],
  });
  assert.deepEqual(skippedPi.saved, { state: "skipped" });

  const revisitedPi = await flow.open(skippedPair);
  assert.equal(revisitedPi.shouldPrompt, false);
  assert.equal(revisitedPi.view, null);
  assert.deepEqual(revisitedPi.saved, { state: "skipped" });
  assert.equal(revisitedPi.freeSpaceLabel, "Free space not known");
  assert.deepEqual(await store.get(claude.key), {
    state: "set",
    tokens: 96_000,
  });
});

test("uses the saved fallback as an estimate on return when another handle saved while away and a report disappeared", async () => {
  const { store } = memoryStore();
  const flow = createContextPromptModelReturn(store);
  const otherHandle = createContextPromptModelReturn(store);
  const codex = request("codex", "shared-model");
  const claude = request("claude-code", "shared-model");
  const midReport = { totalWindow: 128_000, freeSpace: null };

  await flow.open(codex);
  flow.setDraft("72000");

  await flow.open(claude);
  await flow.handle({
    action: ["save-context-size"],
    agent: [claude.key.agent],
    model: [claude.key.model],
    tokens: ["110000"],
  });

  await otherHandle.open(codex);
  await otherHandle.handle({
    action: ["save-context-size"],
    agent: [codex.key.agent],
    model: [codex.key.model],
    tokens: ["64000"],
  });

  const returned = await flow.returnTo(codex.key, codex);
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.view, null);
  assert.equal(returned.draft, "");
  assert.deepEqual(returned.saved, { state: "set", tokens: 64_000 });
  assert.equal(returned.estimate, true);
  assert.equal(returned.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.deepEqual(await store.get(claude.key), {
    state: "set",
    tokens: 110_000,
  });

  const summary = summarizeLateReportEdit({
    state: returned,
    draft: "72000",
    previousReport: midReport,
  });
  assert.equal(summary.reportStatus, "disappeared");
  assert.equal(summary.savedFallbackLabel, "64000 tokens (estimate)");
  assert.equal(
    summary.appliesNow,
    "Applies now: saved fallback (64000 tokens, estimate).",
  );
  assert.equal(summary.freeSpaceLabel, returned.freeSpaceLabel);

  const reviewHtml = renderNodes(
    contextEditorLateReportReview({
      state: returned,
      draft: "72000",
      previousReport: midReport,
    }).body,
  );
  assert.match(reviewHtml, /data-report-transition="disappeared"/);
  assert.match(
    reviewHtml,
    /Saved fallback<\/dt><dd>64000 tokens \(estimate\)<\/dd>/,
  );
  assert.match(
    reviewHtml,
    /Applies now: saved fallback \(64000 tokens, estimate\)\./,
  );
  assert.match(
    reviewHtml,
    /If reporting stops: saved fallback \(64000 tokens, estimate\) would apply for codex \/ shared-model\./,
  );
  assert.match(reviewHtml, /Free space: 64000 tokens \(estimate\)/);
  assert.doesNotMatch(reviewHtml, /claude-code/);
  assert.doesNotMatch(reviewHtml, /110000 tokens/);
});
