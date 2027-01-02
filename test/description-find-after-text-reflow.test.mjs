import test from "node:test";
import assert from "node:assert/strict";
import {
  DESCRIPTION_FIND_NEXT_ACTION,
  DESCRIPTION_FIND_PREV_ACTION,
  DESCRIPTION_FIND_RETURN_ACTION,
  findInResultDescriptions,
  readDescriptionFindAction,
  refreshDescriptionFind,
  searchResultDescriptionFindView,
  stepDescriptionMatch,
} from "../packages/picker/src/search-result-description-find.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function makeRow(overrides) {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "skill",
    name: overrides.name ?? "Check Helper",
    provider: "provider" in overrides ? overrides.provider : "org-alpha",
    sources: overrides.sources ?? ["skillsmp"],
    trust: overrides.trust ?? "Trust not known",
    scores: overrides.scores ?? [],
    ...("description" in overrides
      ? { description: overrides.description }
      : {}),
  };
}

function collectNodes(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (node === null || typeof node !== "object") continue;
    if (predicate(node)) found.push(node);
    if (Array.isArray(node.children)) {
      collectNodes(node.children, predicate, found);
    }
  }
  return found;
}

function collectCheckedIds(view) {
  return collectNodes(
    view.body,
    (node) =>
      node.tag === "input" &&
      node.attrs?.type === "checkbox" &&
      node.attrs?.checked === true,
  ).map((node) => node.attrs.value);
}

function findActionForm(view, actionName) {
  return collectNodes(
    view.body,
    (node) =>
      node.tag === "form" &&
      collectNodes(
        node.children,
        (child) =>
          child.tag === "input" &&
          child.attrs?.name === "action" &&
          child.attrs?.value === actionName,
      ).length > 0,
  )[0];
}

function hiddenValue(form, name) {
  const input = collectNodes(
    form.children,
    (node) =>
      node.tag === "input" &&
      node.attrs?.type === "hidden" &&
      node.attrs?.name === name,
  )[0];
  return input?.attrs?.value;
}

function findSectionActions(view) {
  const section = collectNodes(
    view.body,
    (node) =>
      node.tag === "section" &&
      node.attrs?.["aria-label"] === "Find in descriptions",
  );
  assert.equal(section.length, 1);
  return collectNodes(
    section,
    (node) => node.tag === "input" && node.attrs?.name === "action",
  ).map((node) => node.attrs.value);
}

function assertNoLoneSurrogates(text, label) {
  assert.equal(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text),
    false,
    `${label} contains a lone high surrogate`,
  );
  assert.equal(
    /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text),
    false,
    `${label} contains a lone low surrogate`,
  );
}

function assertMatchesMatchDescriptions(matches, rows, query) {
  const queryLower = query.toLocaleLowerCase();
  const rowsById = new Map(rows.map((row, index) => [row.id, { row, index }]));

  for (const m of matches) {
    const entry = rowsById.get(m.resultId);
    assert.ok(entry, `Missing row for match resultId=${m.resultId}`);
    assert.equal(m.resultIndex, entry.index);
    assert.equal(m.resultName, entry.row.name);
    assert.equal(m.provider, entry.row.provider);

    const description = entry.row.description ?? "";
    assert.equal(
      description.slice(m.startOffset, m.endOffset),
      m.match,
      `Offsets [${m.startOffset}, ${m.endOffset}] do not slice match for ${m.resultId}#${m.occurrenceIndex}`,
    );
    assert.equal(m.match.toLocaleLowerCase(), queryLower);

    const rawBefore = m.before.startsWith("…") ? m.before.slice(1) : m.before;
    const rawAfter = m.after.endsWith("…") ? m.after.slice(0, -1) : m.after;
    assert.ok(
      description.slice(0, m.startOffset).endsWith(rawBefore),
      `before excerpt mismatch for ${m.resultId}#${m.occurrenceIndex}`,
    );
    assert.ok(
      description.slice(m.endOffset).startsWith(rawAfter),
      `after excerpt mismatch for ${m.resultId}#${m.occurrenceIndex}`,
    );
    assert.ok(
      !rawBefore.startsWith("\u0301") && !rawAfter.startsWith("\u0301"),
      `combining mark split at boundary for ${m.resultId}#${m.occurrenceIndex}`,
    );
    assertNoLoneSurrogates(
      m.before,
      `${m.resultId}#${m.occurrenceIndex}.before`,
    );
    assertNoLoneSurrogates(m.match, `${m.resultId}#${m.occurrenceIndex}.match`);
    assertNoLoneSurrogates(m.after, `${m.resultId}#${m.occurrenceIndex}.after`);
  }
}

function assertFullAndIncrementalViews(view, expectedAnnouncementPattern) {
  const update = renderUpdate(view);
  const fullHtml = renderPage(view);

  assert.equal(typeof update.title, "string");
  assert.equal(typeof update.main, "string");
  assert.ok(
    fullHtml.includes(`<main id="${PICKER_MAIN_ID}">${update.main}</main>`),
    "Full page main region must match incremental update main HTML",
  );
  assert.ok(
    fullHtml.includes(`id="${PICKER_ANNOUNCEMENT_ID}"`),
    "Full page must include live announcement region",
  );
  if (expectedAnnouncementPattern !== undefined) {
    assert.match(update.announcement ?? "", expectedAnnouncementPattern);
  }
  const actions = findSectionActions(view);
  assert.ok(!actions.includes("search"));
  assert.ok(!actions.includes("load"));
  assert.ok(!actions.includes("pick-items"));
  return { update, fullHtml };
}

test("refreshDescriptionFind handles reflowed wraps, combining characters, and interleaved same-name results", () => {
  const partialDescription =
    "Cafe\u0301 safe lint runs first.\nRe\u0301sume\u0301 checks: Safe lint stays local.";
  const partialState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "alpha-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: partialDescription,
      }),
    ],
    skipped: [{ source: "agentskill.sh", reason: "timeout" }],
    pendingSources: ["skills.sh"],
    selectedIds: ["alpha-1"],
  };

  const initialFind = findInResultDescriptions(partialState, "safe lint");
  assert.equal(initialFind.matches.length, 2);
  assert.equal(initialFind.activeMatchIndex, 0);
  assertMatchesMatchDescriptions(
    initialFind.matches,
    partialState.rows,
    "safe lint",
  );

  // Move to the second occurrence before the complete response arrives.
  const onSecondPartial = stepDescriptionMatch(initialFind, 1);
  assert.equal(onSecondPartial.activeMatchIndex, 1);
  const partialSecondOffsets = [
    onSecondPartial.matches[1].startOffset,
    onSecondPartial.matches[1].endOffset,
  ];

  // Inspect partial view in both full and incremental renders.
  const partialView = searchResultDescriptionFindView(
    partialState,
    onSecondPartial,
  );
  const partialRendered = assertFullAndIncrementalViews(
    partialView,
    /Match 2 of 2 in Check Helper/,
  );
  assert.match(partialRendered.update.main, /Still searching/);
  assert.match(partialRendered.update.main, /skills\.sh/);
  assert.match(partialRendered.fullHtml, /agentskill\.sh: Timed out/);
  assert.deepEqual(collectCheckedIds(partialView), ["alpha-1"]);

  // Complete results reflow line breaks and repeated spaces before both matches,
  // keep combining marks beside them, and interleave another result with the same name.
  const completeDescription =
    "Cafe\u0301\n   safe lint runs first.\r\n\r\n     Re\u0301sume\u0301 checks:\n  Safe lint stays local.";
  const completeState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "alpha-2",
        name: "Check Helper",
        provider: "org-beta",
        description: "Other copy   \n  safe lint for docs.",
      }),
      makeRow({
        id: "alpha-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: completeDescription,
      }),
    ],
    skipped: [],
    selectedIds: ["alpha-1", "alpha-2"],
  };

  const refreshed = refreshDescriptionFind(onSecondPartial, completeState);
  assert.equal(refreshed.droppedMatch, false);
  assert.equal(refreshed.notice, null);
  assert.equal(refreshed.matches.length, 3);
  assert.deepEqual(refreshed.selectedIds, ["alpha-1", "alpha-2"]);

  // Active match stays on alpha-1 occurrence 1 even though alpha-2 was inserted ahead.
  assert.equal(refreshed.activeMatchIndex, 2);
  const activeAfter = refreshed.matches[refreshed.activeMatchIndex];
  assert.equal(activeAfter.resultId, "alpha-1");
  assert.equal(activeAfter.resultIndex, 1);
  assert.equal(activeAfter.occurrenceIndex, 1);
  assert.equal(activeAfter.occurrenceCount, 2);
  assert.equal(activeAfter.match, "Safe lint");
  assert.notDeepEqual(
    [activeAfter.startOffset, activeAfter.endOffset],
    partialSecondOffsets,
  );
  assertMatchesMatchDescriptions(
    refreshed.matches,
    completeState.rows,
    "safe lint",
  );
  assert.ok(refreshed.matches[1].before.endsWith("Cafe\u0301\n   "));

  const refreshedView = searchResultDescriptionFindView(
    completeState,
    refreshed,
  );
  const refreshedRendered = assertFullAndIncrementalViews(
    refreshedView,
    /Match 3 of 3 in Check Helper/,
  );
  assert.doesNotMatch(refreshedRendered.update.main, /Still searching/);
  assert.doesNotMatch(refreshedRendered.update.main, /Partial results/);
  assert.match(refreshedRendered.update.main, /org-alpha/);
  assert.match(
    refreshedRendered.update.main,
    /data-return-result-id="alpha-1"/,
  );
  assert.match(refreshedRendered.update.main, /<strong>Safe lint<\/strong>/);
  const snippetHtml =
    refreshedRendered.update.main.match(
      /<p data-description-snippet="true">.*?<\/p>/s,
    )?.[0] ?? "";
  assert.ok(snippetHtml.length > 0, "Expected rendered description snippet");
  assert.equal(
    snippetHtml.includes("\r"),
    false,
    "Rendered find snippet must not contain raw CR characters",
  );
  assert.equal(
    snippetHtml.includes("\n"),
    false,
    "Rendered find snippet must not contain raw LF characters",
  );
  assert.deepEqual(collectCheckedIds(refreshedView), ["alpha-2", "alpha-1"]);

  // Step backward to alpha-1 occurrence 0, then backward again to alpha-2.
  const prevOne = readDescriptionFindAction(
    { action: [DESCRIPTION_FIND_PREV_ACTION], query: ["safe lint"] },
    refreshed,
    completeState,
  );
  assert.equal(prevOne.status, "updated");
  assert.equal(prevOne.state.activeMatchIndex, 1);
  assert.equal(prevOne.state.matches[1].resultId, "alpha-1");
  assert.equal(prevOne.state.matches[1].occurrenceIndex, 0);
  assert.deepEqual(prevOne.state.selectedIds, ["alpha-1", "alpha-2"]);
  assert.equal(
    hiddenValue(
      findActionForm(prevOne.view, DESCRIPTION_FIND_RETURN_ACTION),
      "resultId",
    ),
    "alpha-1",
  );
  assertFullAndIncrementalViews(prevOne.view, /Match 2 of 3 in Check Helper/);

  const prevTwo = readDescriptionFindAction(
    { action: [DESCRIPTION_FIND_PREV_ACTION], query: ["safe lint"] },
    prevOne.state,
    completeState,
  );
  assert.equal(prevTwo.status, "updated");
  assert.equal(prevTwo.state.activeMatchIndex, 0);
  assert.equal(prevTwo.state.matches[0].resultId, "alpha-2");
  assert.equal(prevTwo.state.matches[0].provider, "org-beta");
  assert.deepEqual(prevTwo.state.selectedIds, ["alpha-1", "alpha-2"]);
  assertFullAndIncrementalViews(prevTwo.view, /Match 1 of 3 in Check Helper/);

  // Step forward back to alpha-1 occurrence 0 and return to it by resultId.
  const forward = readDescriptionFindAction(
    { action: [DESCRIPTION_FIND_NEXT_ACTION], query: ["safe lint"] },
    prevTwo.state,
    completeState,
  );
  assert.equal(forward.status, "updated");
  assert.equal(forward.state.activeMatchIndex, 1);
  assert.equal(forward.state.matches[1].resultId, "alpha-1");
  assert.deepEqual(forward.state.selectedIds, ["alpha-1", "alpha-2"]);

  const returned = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: ["alpha-1"],
      query: ["safe lint"],
    },
    forward.state,
    completeState,
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.targetResultId, "alpha-1");
  assert.equal(returned.targetResultIndex, 1);
  assert.equal(returned.state.activeMatchIndex, 1);
  assert.deepEqual(returned.state.selectedIds, ["alpha-1", "alpha-2"]);
  assert.deepEqual(collectCheckedIds(returned.view), ["alpha-2", "alpha-1"]);
  assertFullAndIncrementalViews(returned.view, /Match 2 of 3 in Check Helper/);
});

test("removing one occurrence after reflow falls back to a usable remaining position", () => {
  const partialState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "alpha-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: "Cafe\u0301 safe lint one. Safe lint two.",
      }),
    ],
    skipped: [],
    pendingSources: ["skills.sh"],
    selectedIds: ["alpha-1"],
  };

  const initial = findInResultDescriptions(partialState, "safe lint");
  const onSecond = stepDescriptionMatch(initial, 1);
  assert.equal(onSecond.activeMatchIndex, 1);

  const completeState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "alpha-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: "Cafe\u0301\n   safe lint one.",
      }),
    ],
    skipped: [],
    selectedIds: ["alpha-1"],
  };

  const refreshed = refreshDescriptionFind(onSecond, completeState);
  assert.equal(refreshed.droppedMatch, true);
  assert.match(refreshed.notice ?? "", /no longer in the returned results/i);
  assert.equal(refreshed.matches.length, 1);
  assert.equal(refreshed.activeMatchIndex, 0);
  assert.deepEqual(refreshed.selectedIds, ["alpha-1"]);
  assertMatchesMatchDescriptions(
    refreshed.matches,
    completeState.rows,
    "safe lint",
  );

  const view = searchResultDescriptionFindView(completeState, refreshed);
  const rendered = assertFullAndIncrementalViews(
    view,
    /no longer in the returned results/i,
  );
  assert.match(rendered.update.main, /Match 1 of 1/);
  assert.match(rendered.update.main, /<strong>safe lint<\/strong>/);
  assert.deepEqual(collectCheckedIds(view), ["alpha-1"]);

  // Return on the refreshed state still navigates cleanly to the remaining row.
  const returned = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: ["alpha-1"],
      query: ["safe lint"],
    },
    refreshed,
    completeState,
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.targetResultId, "alpha-1");
  assert.equal(returned.targetResultIndex, 0);
  assert.deepEqual(returned.state.selectedIds, ["alpha-1"]);
});

test("removing all occurrences after reflow leaves a clear empty state and preserves valid picks", () => {
  const partialState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "alpha-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: "Cafe\u0301 safe lint one.\nSafe lint two.",
      }),
    ],
    skipped: [],
    pendingSources: ["skills.sh"],
    selectedIds: ["alpha-1"],
  };

  const initial = findInResultDescriptions(partialState, "safe lint");
  assert.equal(initial.matches.length, 2);

  const completeState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "alpha-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: "Cafe\u0301\n   static checks only.",
      }),
    ],
    skipped: [],
    selectedIds: ["alpha-1"],
  };

  const refreshed = refreshDescriptionFind(initial, completeState);
  assert.equal(refreshed.droppedMatch, true);
  assert.equal(refreshed.matches.length, 0);
  assert.equal(refreshed.activeMatchIndex, null);
  assert.deepEqual(refreshed.selectedIds, ["alpha-1"]);
  assert.match(refreshed.notice ?? "", /no longer in the returned results/i);

  const view = searchResultDescriptionFindView(completeState, refreshed);
  const rendered = assertFullAndIncrementalViews(
    view,
    /no longer in the returned results/i,
  );
  assert.match(rendered.update.main, /No description matches/);
  assert.equal(findActionForm(view, DESCRIPTION_FIND_RETURN_ACTION), undefined);
  assert.equal(findActionForm(view, DESCRIPTION_FIND_NEXT_ACTION), undefined);
  assert.equal(findActionForm(view, DESCRIPTION_FIND_PREV_ACTION), undefined);
  assert.deepEqual(collectCheckedIds(view), ["alpha-1"]);
});

test("keeps combining characters intact at short context boundaries after CRLF reflow", () => {
  const partialState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "wrap-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: "aaaa cafe\u0301 safe lint e\u0301bbbb",
      }),
    ],
    skipped: [],
    pendingSources: ["skills.sh"],
    selectedIds: [],
  };

  const initial = findInResultDescriptions(partialState, "safe lint", {
    contextGraphemes: 5,
  });
  const completeState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "wrap-1",
        name: "Check Helper",
        provider: "org-alpha",
        description: "aaaa\r\n   cafe\u0301  safe lint  e\u0301bbbb",
      }),
    ],
    skipped: [],
    selectedIds: [],
  };

  const refreshed = refreshDescriptionFind(initial, completeState, {
    contextGraphemes: 5,
  });
  assert.equal(refreshed.droppedMatch, false);
  assert.equal(refreshed.matches.length, 1);
  assertMatchesMatchDescriptions(
    refreshed.matches,
    completeState.rows,
    "safe lint",
  );
  assert.ok(refreshed.matches[0].before.endsWith("e\u0301  "));
  assert.ok(refreshed.matches[0].after.startsWith("  e\u0301"));

  const view = searchResultDescriptionFindView(completeState, refreshed);
  assertFullAndIncrementalViews(view, /Match 1 of 1 in Check Helper/);
});
