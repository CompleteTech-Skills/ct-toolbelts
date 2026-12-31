import test from "node:test";
import assert from "node:assert/strict";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import {
  handleUnloadWithOtherView,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeWarning(score, level, label, symbol, message = null, note = null) {
  return {
    score,
    level,
    label,
    symbol,
    message,
    note,
    confirm: "none",
  };
}

function makeRow(id, kind, name, tokens) {
  return { id, kind, name, tokens };
}

function findSection(view, heading) {
  return view.body.find((node) =>
    node.children?.some(
      (child) => child.tag === "h2" && child.children[0] === heading,
    ),
  );
}

function sectionHtml(view, heading) {
  const section = findSection(view, heading);
  assert.ok(section, `Expected section: ${heading}`);
  return renderNodes([section]);
}

function warningSectionHtml(view) {
  assert.ok(view.body.length > 0, "Expected at least one body section");
  return renderNodes([view.body[0]]);
}

function unloadForms(view) {
  const forms = renderNodes(view.body).match(/<form\b[\s\S]*?<\/form>/g) ?? [];
  return forms.filter((form) => form.includes('name="action" value="unload"'));
}

function renderedRefreshAction(view) {
  const html = renderNodes(view.body);
  const forms = html.match(/<form\b[\s\S]*?<\/form>/g) ?? [];
  const refreshForm = forms.find(
    (form) =>
      form.includes(`name="action" value="${REFRESH_LOADED_ITEMS_ACTION}"`) &&
      form.includes("Refresh loaded items and score"),
  );
  assert.ok(refreshForm, "Expected rendered refresh action form");
  const match = refreshForm.match(/name="action" value="([^"]+)"/);
  assert.ok(match, "Expected hidden action value in refresh form");
  return { action: [match[1]] };
}

function assertMatchesToolBeltsSnapshot(view, snapshot, notice, newSession) {
  const alone = loadedItemsView(snapshot, notice, newSession);
  assert.equal(warningSectionHtml(view), warningSectionHtml(alone));
  assert.deepEqual(unloadForms(view), unloadForms(alone));
  if (notice !== undefined) {
    const status = view.body.find((node) => node.attrs?.role === "status");
    assert.deepEqual(status?.children, [notice]);
  }
}

function assertNoControlsInOtherSection(view) {
  const html = sectionHtml(view, "Not loaded by Tool Belts");
  assert.doesNotMatch(html, /<form\b|<button\b|Unload /);
}

test("other-items line across failed unload read, unsupported recovery, empty list, and new inventory", async (t) => {
  const newSession = { supported: true };

  const initialSnapshot = {
    loaded: [
      makeRow("remove-1", "skill", "deploy-guide", 400),
      makeRow("keep-1", "tool", "repo-search", 150),
    ],
    staying: [makeRow("stay-1", "skill", "legacy-lint", 200)],
    warning: makeWarning(
      "75",
      "warning",
      "Warning",
      "!",
      "Results may suffer with this much loaded.",
    ),
  };

  const initialReport = {
    supported: true,
    items: [
      { kind: "tool", name: "existing-helper", tokens: 320 },
      { kind: "skill", name: "mystery-skill", tokens: null },
      { kind: "skill", name: "legacy-lint", tokens: 999 },
    ],
  };

  const unsupportedSnapshot = {
    loaded: [makeRow("keep-1", "tool", "repo-search", 150)],
    staying: [makeRow("stay-1", "skill", "legacy-lint", 200)],
    warning: makeWarning("35", "good", "Good", "+"),
  };

  const emptyReportSnapshot = {
    loaded: [makeRow("keep-1", "tool", "repo-search", 150)],
    staying: [makeRow("stay-1", "skill", "legacy-lint", 200)],
    warning: makeWarning("35", "good", "Good", "+"),
  };

  const recoveredSnapshot = {
    loaded: [makeRow("keep-1", "tool", "repo-search", 150)],
    staying: [makeRow("stay-1", "skill", "legacy-lint", 200)],
    warning: makeWarning("35", "good", "Good", "+"),
  };

  const recoveredReport = {
    supported: true,
    items: [
      { kind: "tool", name: "fresh-helper", tokens: 120 },
      { kind: "tool", name: "zero-helper", tokens: 0 },
      { kind: "skill", name: "legacy-lint", tokens: 888 },
    ],
  };

  let phase = "initial";
  let reads = 0;
  let unloads = 0;

  // Keep the reference snapshots independent of mutations during rendering or reads.
  const deps = {
    newSession,
    async read() {
      reads += 1;
      if (phase === "initial") {
        return {
          snapshot: structuredClone(initialSnapshot),
          otherReport: initialReport,
        };
      }
      if (phase === "post-unload-error") {
        if (reads === 1) {
          return {
            snapshot: structuredClone(initialSnapshot),
            otherReport: initialReport,
          };
        }
        throw new Error("warning refresh read failed");
      }
      if (phase === "retry-error") {
        throw new Error("still unable to read");
      }
      if (phase === "recover-unsupported") {
        return {
          snapshot: structuredClone(unsupportedSnapshot),
          otherReport: {
            supported: false,
            reason: "agent stopped reporting outside items",
          },
        };
      }
      if (phase === "recover-empty") {
        return {
          snapshot: structuredClone(emptyReportSnapshot),
          otherReport: { supported: true, items: [] },
        };
      }
      return {
        snapshot: structuredClone(recoveredSnapshot),
        otherReport: recoveredReport,
      };
    },
    async unload(id) {
      unloads += 1;
      assert.equal(id, "remove-1");
      return { ok: true };
    },
  };

  await t.test(
    "starts with reported other items including unknown size and filters retained item",
    () => {
      const initialView = loadedItemsWithOtherView(
        structuredClone(initialSnapshot),
        initialReport,
      );
      const otherHtml = sectionHtml(initialView, "Not loaded by Tool Belts");
      assert.match(
        otherHtml,
        /2 items: about 320 tokens \(estimate\), plus 1 item of unknown size/,
      );
      assert.match(
        otherHtml,
        /tool existing-helper: about 320 tokens \(estimate\)/,
      );
      assert.match(otherHtml, /skill mystery-skill: Size not known/);
      assert.doesNotMatch(otherHtml, /legacy-lint|999/);
      assertNoControlsInOtherSection(initialView);
      assertMatchesToolBeltsSnapshot(initialView, initialSnapshot);
    },
  );

  let afterFailedUnload;
  await t.test(
    "successful unload followed by read error hides old total and renders refresh action",
    async () => {
      phase = "post-unload-error";
      reads = 0;
      unloads = 0;

      afterFailedUnload = await handleUnloadWithOtherView(
        { action: ["unload"], item: ["remove-1"] },
        deps,
      );
      assert.equal(unloads, 1);
      assert.equal(reads, 2);
      assert.equal(
        findSection(afterFailedUnload, "Not loaded by Tool Belts"),
        undefined,
      );
      const html = renderNodes(afterFailedUnload.body);
      assert.match(html, /deploy-guide unloaded\./);
      assert.match(html, /updated size and score data are unavailable/);
      assert.doesNotMatch(
        html,
        /existing-helper|mystery-skill|320|999|about 320 tokens/,
      );
      assert.equal(unloadForms(afterFailedUnload).length, 0);
    },
  );

  let afterRetryError;
  await t.test(
    "rendered refresh action retry failure still never attaches old total",
    async () => {
      const refreshAction = renderedRefreshAction(afterFailedUnload);
      phase = "retry-error";
      reads = 0;

      afterRetryError = await handleUnloadWithOtherView(refreshAction, deps);
      assert.equal(reads, 1);
      assert.equal(
        findSection(afterRetryError, "Not loaded by Tool Belts"),
        undefined,
      );
      const html = renderNodes(afterRetryError.body);
      assert.match(html, /Refresh failed\./);
      assert.doesNotMatch(
        html,
        /existing-helper|mystery-skill|320|999|about 320 tokens/,
      );
      assert.equal(unloadForms(afterRetryError).length, 0);
    },
  );

  await t.test(
    "recovers first without reporting support and keeps warning and unload buttons matched",
    async () => {
      const refreshAction = renderedRefreshAction(afterRetryError);
      phase = "recover-unsupported";
      reads = 0;

      const unsupportedView = await handleUnloadWithOtherView(
        refreshAction,
        deps,
      );
      assert.equal(reads, 1);

      const otherHtml = sectionHtml(
        unsupportedView,
        "Not loaded by Tool Belts",
      );
      assert.match(
        otherHtml,
        /This agent does not report them: agent stopped reporting outside items/,
      );
      assert.doesNotMatch(otherHtml, /None reported/);
      assert.doesNotMatch(
        otherHtml,
        /existing-helper|mystery-skill|320|999|legacy-lint/,
      );
      assertNoControlsInOtherSection(unsupportedView);

      const retainedHtml = sectionHtml(
        unsupportedView,
        "Still in the conversation",
      );
      assert.match(retainedHtml, /skill: legacy-lint/);

      assertMatchesToolBeltsSnapshot(
        unsupportedView,
        unsupportedSnapshot,
        "Loaded items and score refreshed. 35 Good",
        newSession,
      );
    },
  );

  await t.test(
    "reported empty list stays distinct from unsupported reporting",
    async () => {
      phase = "recover-empty";
      reads = 0;

      const emptyView = await handleUnloadWithOtherView(
        { action: [REFRESH_LOADED_ITEMS_ACTION] },
        deps,
      );
      assert.equal(reads, 1);

      const otherHtml = sectionHtml(emptyView, "Not loaded by Tool Belts");
      assert.match(otherHtml, /None reported/);
      assert.doesNotMatch(otherHtml, /This agent does not report them/);
      assert.doesNotMatch(otherHtml, /existing-helper|mystery-skill|320|999/);
      assertNoControlsInOtherSection(emptyView);

      assertMatchesToolBeltsSnapshot(
        emptyView,
        emptyReportSnapshot,
        "Loaded items and score refreshed. 35 Good",
        newSession,
      );
    },
  );

  await t.test(
    "recovers with a new inventory while excluding the retained item and old totals",
    async () => {
      phase = "recover-inventory";
      reads = 0;

      const recoveredView = await handleUnloadWithOtherView(
        { action: [REFRESH_LOADED_ITEMS_ACTION] },
        deps,
      );
      assert.equal(reads, 1);

      const otherHtml = sectionHtml(recoveredView, "Not loaded by Tool Belts");
      assert.match(otherHtml, /2 items: about 120 tokens \(estimate\)/);
      assert.match(
        otherHtml,
        /tool fresh-helper: about 120 tokens \(estimate\)/,
      );
      assert.match(otherHtml, /tool zero-helper: about 0 tokens \(estimate\)/);
      assert.doesNotMatch(
        otherHtml,
        /existing-helper|mystery-skill|320|999|legacy-lint|888|unknown size/,
      );
      assertNoControlsInOtherSection(recoveredView);

      const retainedHtml = sectionHtml(
        recoveredView,
        "Still in the conversation",
      );
      assert.match(retainedHtml, /skill: legacy-lint/);

      assertMatchesToolBeltsSnapshot(
        recoveredView,
        recoveredSnapshot,
        "Loaded items and score refreshed. 35 Good",
        newSession,
      );
    },
  );
});

test("paired read without otherReport never falls back to a stale static report after recovery", async () => {
  const newSession = { supported: true };
  const beforeSnapshot = {
    loaded: [makeRow("drop-1", "tool", "old-tool", 100)],
    staying: [makeRow("stay-2", "skill", "kept-skill", 50)],
    warning: makeWarning("15", "good", "Good", "+"),
  };
  const recoveredSnapshot = {
    loaded: [],
    staying: [makeRow("stay-2", "skill", "kept-skill", 50)],
    warning: makeWarning("5", "good", "Good", "+"),
  };

  let failRead = true;
  let reads = 0;
  const staleStaticReport = {
    supported: true,
    items: [
      { kind: "tool", name: "stale-static-item", tokens: 600 },
      { kind: "skill", name: "stale-unknown", tokens: null },
    ],
  };

  const deps = {
    newSession,
    async read() {
      reads += 1;
      if (failRead) {
        if (reads === 1) {
          return {
            snapshot: structuredClone(beforeSnapshot),
            otherReport: {
              supported: true,
              items: [{ kind: "tool", name: "before-item", tokens: 450 }],
            },
          };
        }
        throw new Error("read unavailable");
      }
      return { snapshot: structuredClone(recoveredSnapshot) };
    },
    async unload() {
      return { ok: true };
    },
  };

  const failedView = await handleUnloadWithOtherView(
    { action: ["unload"], item: ["drop-1"] },
    deps,
    staleStaticReport,
  );
  assert.equal(reads, 2);
  assert.equal(findSection(failedView, "Not loaded by Tool Belts"), undefined);
  assert.doesNotMatch(
    renderNodes(failedView.body),
    /before-item|stale-static-item|450|600/,
  );

  const refreshAction = renderedRefreshAction(failedView);
  failRead = false;
  reads = 0;

  const recoveredView = await handleUnloadWithOtherView(
    refreshAction,
    deps,
    staleStaticReport,
  );
  assert.equal(reads, 1);
  assert.equal(
    findSection(recoveredView, "Not loaded by Tool Belts"),
    undefined,
  );
  assert.doesNotMatch(
    renderNodes(recoveredView.body),
    /before-item|stale-static-item|stale-unknown|450|600/,
  );
  assertMatchesToolBeltsSnapshot(
    recoveredView,
    recoveredSnapshot,
    "Loaded items and score refreshed. 5 Good",
    newSession,
  );
});
