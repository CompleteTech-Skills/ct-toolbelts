import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  recoveredSourceNameChangeView,
  renderRecoveredSourceNameChangeText,
} from "../packages/picker/src/picker-recovered-source-name-change.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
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

function makeRow(overrides) {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "skill",
    name: overrides.name ?? "Example",
    provider: "provider" in overrides ? overrides.provider : "example-org",
    sources: overrides.sources ?? ["site-z"],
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

function findSectionActions(view) {
  const findSection = collectNodes(
    view.body,
    (node) =>
      node.tag === "section" &&
      node.attrs?.["aria-label"] === "Find in descriptions",
  );
  assert.equal(findSection.length, 1);
  return collectNodes(
    findSection,
    (node) => node.tag === "input" && node.attrs?.name === "action",
  ).map((node) => node.attrs.value);
}

function findReturnForm(view) {
  return collectNodes(
    view.body,
    (node) =>
      node.tag === "form" &&
      collectNodes(
        node.children,
        (child) =>
          child.tag === "input" &&
          child.attrs?.name === "action" &&
          child.attrs?.value === DESCRIPTION_FIND_RETURN_ACTION,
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

function buildRecoveryFixture() {
  const targetRepo = "github.com/example-org/sample-skills";
  const targetPath = "skills/helper";

  const previousListings = mergeListings([
    {
      source: "site-z",
      name: "zeta-helper",
      listingUrl: "https://site-z.example/zeta-helper",
      repo: targetRepo,
      path: targetPath,
    },
    {
      source: "site-z",
      name: "companion-check",
      listingUrl: "https://site-z.example/companion-check",
      repo: "github.com/example-org/other-skills",
      path: "skills/companion",
    },
  ]);

  const currentListings = mergeListings([
    {
      source: "site-z",
      name: "zeta-helper",
      listingUrl: "https://site-z.example/zeta-helper",
      repo: targetRepo,
      path: targetPath,
    },
    {
      source: "site-a",
      name: "alpha-helper",
      listingUrl: "https://site-a.example/alpha-helper",
      repo: targetRepo,
      path: targetPath,
    },
    {
      source: "site-a",
      name: "zeta-helper",
      listingUrl: "https://site-a.example/decoy-zeta-helper",
      repo: "github.com/example-org/unrelated-skills",
      path: "skills/decoy",
    },
    {
      source: "site-z",
      name: "companion-check",
      listingUrl: "https://site-z.example/companion-check",
      repo: "github.com/example-org/other-skills",
      path: "skills/companion",
    },
  ]);

  const previousTarget = previousListings.find(
    (entry) => entry.origin?.repo === targetRepo,
  );
  const currentTarget = currentListings.find(
    (entry) => entry.origin?.repo === targetRepo,
  );
  const decoyRow = currentListings.find(
    (entry) => entry.origin?.path === "skills/decoy",
  );
  const companionRow = currentListings.find(
    (entry) => entry.origin?.path === "skills/companion",
  );

  assert.ok(previousTarget);
  assert.ok(currentTarget);
  assert.ok(decoyRow);
  assert.ok(companionRow);
  assert.equal(previousTarget.name, "zeta-helper");
  assert.equal(currentTarget.name, "alpha-helper");
  assert.equal(decoyRow.name, "zeta-helper");
  assert.notEqual(previousTarget.id, currentTarget.id);
  assert.notEqual(decoyRow.id, currentTarget.id);
  assert.notEqual(decoyRow.id, previousTarget.id);

  return {
    previousListings,
    currentListings,
    previousTarget,
    currentTarget,
    decoyRow,
    companionRow,
    targetRepo,
    targetPath,
  };
}

test("establishes identity via recovered source comparison when former name moves to another row and phrase shifts", () => {
  const {
    previousListings,
    currentListings,
    previousTarget,
    currentTarget,
    decoyRow,
    companionRow,
    targetRepo,
    targetPath,
  } = buildRecoveryFixture();

  const recoveryInput = {
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    current: {
      query: "helper",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousTarget.id],
  };

  const recoveryView = recoveredSourceNameChangeView(recoveryInput);
  assert.equal(recoveryView.comparison.comparable, true);
  assert.equal(recoveryView.comparison.selectionChanged, false);
  assert.equal(recoveryView.comparison.requestsInitiated, false);
  assert.equal(recoveryView.comparison.items.length, 1);

  const recoveryItem = recoveryView.comparison.items[0];
  assert.equal(recoveryItem.status, "name-changed-on-recovery");
  assert.equal(recoveryItem.selectedId, previousTarget.id);
  assert.equal(recoveryItem.currentId, currentTarget.id);
  assert.equal(recoveryItem.formerName, "zeta-helper");
  assert.equal(recoveryItem.currentName, "alpha-helper");
  assert.equal(recoveryItem.repo, targetRepo);
  assert.equal(recoveryItem.path, targetPath);
  assert.deepEqual(recoveryItem.newlyContributingSites, [
    {
      source: "site-a",
      previousReason: "timeout",
      aliases: ["alpha-helper"],
    },
  ]);

  const recoveryText = renderRecoveredSourceNameChangeText(recoveryInput);
  assert.match(recoveryText, /zeta-helper/);
  assert.match(recoveryText, /alpha-helper/);
  assert.match(recoveryText, /site-a \(was Timed out\)/);

  const beforeDescription =
    "Audit config files before committing local changes.";
  const afterDescription =
    "Runs package checks and after validation performs a final audit report.";
  const decoyDescription =
    "Separate decoy row carrying the former name with audit notes.";

  const partialState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: previousTarget.id,
        name: previousTarget.name,
        provider: "example-org",
        sources: previousTarget.foundOn,
        description: beforeDescription,
      }),
      makeRow({
        id: companionRow.id,
        name: companionRow.name,
        provider: "example-org",
        sources: companionRow.foundOn,
        description: "Companion audit check for local bundles.",
      }),
    ],
    skipped: [{ source: "site-a", reason: "timeout" }],
    selectedIds: [previousTarget.id],
  };

  const beforeFind = findInResultDescriptions(partialState, "audit");
  assert.equal(beforeFind.matches.length, 2);
  assert.equal(beforeFind.activeMatchIndex, 0);
  assert.equal(beforeFind.matches[0].resultId, previousTarget.id);
  assert.equal(beforeFind.matches[0].resultName, "zeta-helper");
  assert.equal(beforeFind.matches[0].startOffset, 0);
  assert.equal(beforeFind.matches[0].match, "Audit");
  assert.deepEqual(beforeFind.selectedIds, [previousTarget.id]);

  // Refreshed state uses the new merged ID for alpha-helper, puts the former
  // name on a different decoy row, and moves the phrase inside alpha-helper.
  const refreshedMergedState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: decoyRow.id,
        name: decoyRow.name,
        provider: "unrelated-org",
        sources: decoyRow.foundOn,
        description: decoyDescription,
      }),
      makeRow({
        id: currentTarget.id,
        name: currentTarget.name,
        provider: "example-org",
        sources: currentTarget.foundOn,
        description: afterDescription,
      }),
      makeRow({
        id: companionRow.id,
        name: companionRow.name,
        provider: "example-org",
        sources: companionRow.foundOn,
        description: "Companion audit check for local bundles.",
      }),
    ],
    skipped: [],
    selectedIds: [currentTarget.id],
  };

  // Refreshing old find state against the new merged ID flags the old match as
  // dropped instead of silently attaching to the decoy row with the former name.
  const droppedRefresh = refreshDescriptionFind(
    beforeFind,
    refreshedMergedState,
  );
  assert.equal(droppedRefresh.droppedMatch, true);
  assert.equal(droppedRefresh.matches.length, 3);
  assert.deepEqual(droppedRefresh.selectedIds, [currentTarget.id]);

  // Re-running local find against the refreshed state reports updated counts,
  // positions, snippets, and navigation without triggering any search or load.
  const refreshedFind = findInResultDescriptions(refreshedMergedState, "audit");
  assert.equal(refreshedFind.matches.length, 3);
  assert.equal(refreshedFind.activeMatchIndex, 0);
  assert.equal(refreshedFind.matches[0].resultId, decoyRow.id);
  assert.equal(refreshedFind.matches[0].resultName, "zeta-helper");
  assert.equal(refreshedFind.matches[1].resultId, currentTarget.id);
  assert.equal(refreshedFind.matches[1].resultName, "alpha-helper");
  assert.equal(
    refreshedFind.matches[1].startOffset,
    afterDescription.indexOf("audit"),
  );
  assert.notEqual(
    refreshedFind.matches[1].startOffset,
    beforeFind.matches[0].startOffset,
  );
  assert.equal(refreshedFind.matches[1].match, "audit");
  assert.match(refreshedFind.matches[1].before, /final $/);
  assert.equal(refreshedFind.matches[1].after, " report.");
  assert.equal(refreshedFind.matches[2].resultId, companionRow.id);

  // Navigate next to the recovered alpha-helper match.
  const nextOutcome = readDescriptionFindAction(
    { action: [DESCRIPTION_FIND_NEXT_ACTION], query: ["audit"] },
    refreshedFind,
    refreshedMergedState,
  );
  assert.equal(nextOutcome.status, "updated");
  assert.equal(nextOutcome.state.activeMatchIndex, 1);
  assert.deepEqual(nextOutcome.state.selectedIds, [currentTarget.id]);
  assert.deepEqual(collectCheckedIds(nextOutcome.view), [currentTarget.id]);
  assert.equal(
    hiddenValue(findReturnForm(nextOutcome.view), "resultId"),
    currentTarget.id,
  );
  const nextHtml = renderUpdate(nextOutcome.view).main;
  assert.match(nextHtml, /Match 2 of 3 \(result 2 of 3\)/);
  assert.match(nextHtml, /alpha-helper/);
  assert.match(nextHtml, /<strong>audit<\/strong>/);

  // Navigate next to companion, then previous back to alpha-helper.
  const thirdOutcome = readDescriptionFindAction(
    { action: [DESCRIPTION_FIND_NEXT_ACTION], query: ["audit"] },
    nextOutcome.state,
    refreshedMergedState,
  );
  assert.equal(thirdOutcome.status, "updated");
  assert.equal(thirdOutcome.state.activeMatchIndex, 2);

  const prevOutcome = readDescriptionFindAction(
    { action: [DESCRIPTION_FIND_PREV_ACTION], query: ["audit"] },
    thirdOutcome.state,
    refreshedMergedState,
  );
  assert.equal(prevOutcome.status, "updated");
  assert.equal(prevOutcome.state.activeMatchIndex, 1);
  assert.equal(
    hiddenValue(findReturnForm(prevOutcome.view), "resultId"),
    currentTarget.id,
  );

  // Return to the recovered skill using its current merged ID.
  const returnOutcome = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: [currentTarget.id],
      query: ["audit"],
    },
    prevOutcome.state,
    refreshedMergedState,
  );
  assert.equal(returnOutcome.status, "returned");
  assert.equal(returnOutcome.targetResultId, currentTarget.id);
  assert.equal(returnOutcome.targetResultIndex, 1);
  assert.deepEqual(returnOutcome.state.selectedIds, [currentTarget.id]);
  assert.deepEqual(collectCheckedIds(returnOutcome.view), [currentTarget.id]);

  // No search, load, or pick actions are emitted from the find section.
  const actions = findSectionActions(returnOutcome.view);
  assert.ok(!actions.includes("search"));
  assert.ok(!actions.includes("load"));
  assert.ok(!actions.includes("pick-items"));
});

test("keeps active match and selection attached by ID when name changes and former name moves to another row", () => {
  const { previousTarget, currentTarget, decoyRow } = buildRecoveryFixture();

  const beforeState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: previousTarget.id,
        name: "zeta-helper",
        provider: "example-org",
        sources: ["site-z"],
        description: "lint rules run early during review.",
      }),
    ],
    skipped: [{ source: "site-a", reason: "timeout" }],
    selectedIds: [previousTarget.id],
  };

  const beforeFind = findInResultDescriptions(beforeState, "lint");
  assert.equal(beforeFind.matches.length, 1);
  assert.equal(beforeFind.matches[0].startOffset, 0);
  assert.equal(beforeFind.matches[0].resultName, "zeta-helper");

  // Same selection ID kept on the renamed row while decoy carries former name.
  const refreshedState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: decoyRow.id,
        name: "zeta-helper",
        provider: "unrelated-org",
        sources: ["site-a"],
        description: "Decoy row mentions lint first.",
      }),
      makeRow({
        id: previousTarget.id,
        name: currentTarget.name,
        provider: "example-org",
        sources: currentTarget.foundOn,
        description: "Formats files before running lint checks.",
      }),
    ],
    skipped: [],
    selectedIds: [previousTarget.id],
  };

  const refreshedFind = refreshDescriptionFind(beforeFind, refreshedState);
  assert.equal(refreshedFind.droppedMatch, false);
  assert.equal(refreshedFind.matches.length, 2);
  assert.equal(refreshedFind.activeMatchIndex, 1);
  assert.equal(refreshedFind.matches[1].resultId, previousTarget.id);
  assert.equal(refreshedFind.matches[1].resultName, "alpha-helper");
  assert.equal(
    refreshedFind.matches[1].startOffset,
    "Formats files before running ".length,
  );
  assert.equal(refreshedFind.matches[1].match, "lint");
  assert.deepEqual(refreshedFind.selectedIds, [previousTarget.id]);

  const view = searchResultDescriptionFindView(refreshedState, refreshedFind);
  const html = renderUpdate(view).main;
  assert.match(html, /Match 2 of 2 \(result 2 of 2\)/);
  assert.match(html, /alpha-helper/);
  assert.deepEqual(collectCheckedIds(view), [previousTarget.id]);
  assert.equal(
    hiddenValue(findReturnForm(view), "resultId"),
    previousTarget.id,
  );

  // Returning to the decoy ID must not alter selectedIds.
  const returnDecoy = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: [decoyRow.id],
      query: ["lint"],
    },
    refreshedFind,
    refreshedState,
  );
  assert.equal(returnDecoy.status, "returned");
  assert.equal(returnDecoy.targetResultId, decoyRow.id);
  assert.deepEqual(returnDecoy.state.selectedIds, [previousTarget.id]);
  assert.deepEqual(collectCheckedIds(returnDecoy.view), [previousTarget.id]);
});

test("reports dropped match when a refresh removes the last match after recovery", () => {
  const { previousTarget, currentTarget, decoyRow } = buildRecoveryFixture();

  const beforeState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: previousTarget.id,
        name: "zeta-helper",
        provider: "example-org",
        sources: ["site-z"],
        description: "Performs one quick audit pass.",
      }),
      makeRow({
        id: "other-row",
        name: "other-helper",
        provider: "example-org",
        sources: ["site-z"],
        description: "Documents the release checklist.",
      }),
    ],
    skipped: [{ source: "site-a", reason: "timeout" }],
    selectedIds: [previousTarget.id],
  };

  const beforeFind = findInResultDescriptions(beforeState, "audit");
  assert.equal(beforeFind.matches.length, 1);
  assert.equal(beforeFind.activeMatchIndex, 0);

  const afterState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: decoyRow.id,
        name: "zeta-helper",
        provider: "unrelated-org",
        sources: ["site-a"],
        description: "Renamed decoy with no matching phrase.",
      }),
      makeRow({
        id: currentTarget.id,
        name: "alpha-helper",
        provider: "example-org",
        sources: currentTarget.foundOn,
        description: "Performs one quick summary pass.",
      }),
    ],
    skipped: [],
    selectedIds: [currentTarget.id],
  };

  const refreshed = refreshDescriptionFind(beforeFind, afterState);
  assert.equal(refreshed.droppedMatch, true);
  assert.equal(refreshed.matches.length, 0);
  assert.equal(refreshed.activeMatchIndex, null);
  assert.deepEqual(refreshed.selectedIds, [currentTarget.id]);
  assert.match(refreshed.notice, /no longer in the returned results/i);

  const view = searchResultDescriptionFindView(afterState, refreshed);
  const html = renderUpdate(view).main;
  assert.match(html, /no longer in the returned results/i);
  assert.match(html, /No description matches/);
  assert.doesNotMatch(html, /Performs one quick audit pass/);
  assert.deepEqual(collectCheckedIds(view), [currentTarget.id]);

  const staleReturn = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: [previousTarget.id],
      query: ["audit"],
    },
    beforeFind,
    afterState,
  );
  assert.equal(staleReturn.status, "dropped");
  assert.deepEqual(staleReturn.state.selectedIds, [currentTarget.id]);
});

test("keeps descriptions and recovered source labels literal without initiating search or load", () => {
  const { previousListings, currentListings, previousTarget, currentTarget } =
    buildRecoveryFixture();

  const xssPhrase = '<script>probe()</script> & <img src=x onerror="1">';
  const refreshedState = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({
        id: currentTarget.id,
        name: currentTarget.name,
        provider: "<svg onload=1>",
        sources: currentTarget.foundOn,
        description: `Prefix ${xssPhrase} suffix`,
      }),
    ],
    skipped: [],
    selectedIds: [currentTarget.id],
  };

  const findState = findInResultDescriptions(refreshedState, xssPhrase);
  assert.equal(findState.matches.length, 1);
  const stepped = stepDescriptionMatch(findState, 1);
  assert.equal(stepped.activeMatchIndex, 0);

  const view = searchResultDescriptionFindView(refreshedState, stepped);
  const snippet = collectNodes(
    view.body,
    (node) => node.attrs?.["data-description-snippet"] === "true",
  )[0];
  assert.ok(snippet);
  assert.equal(typeof snippet.children[0], "string");
  assert.equal(snippet.children[1].tag, "strong");
  assert.equal(typeof snippet.children[1].children[0], "string");
  assert.equal(typeof snippet.children[2], "string");

  const html = renderUpdate(view).main;
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img "));
  assert.ok(!html.includes("<svg "));
  assert.match(html, /&lt;script&gt;probe\(\)&lt;\/script&gt;/);

  const actions = findSectionActions(view);
  assert.ok(!actions.includes("search"));
  assert.ok(!actions.includes("load"));
  assert.ok(!actions.includes("pick-items"));

  const recoveryView = recoveredSourceNameChangeView({
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    current: {
      query: "helper",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousTarget.id],
  });
  assert.equal(recoveryView.comparison.selectionChanged, false);
  assert.equal(recoveryView.comparison.requestsInitiated, false);
  assert.match(renderNodes([recoveryView.section]), /alpha-helper/);
});
