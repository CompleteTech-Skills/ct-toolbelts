import test from "node:test";
import assert from "node:assert/strict";
import {
  DESCRIPTION_FIND_ACTION,
  DESCRIPTION_FIND_NEXT_ACTION,
  DESCRIPTION_FIND_PREV_ACTION,
  DESCRIPTION_FIND_RETURN_ACTION,
  createDescriptionFindState,
  findInResultDescriptions,
  readDescriptionFindAction,
  refreshDescriptionFind,
  searchResultDescriptionFindView,
  stepDescriptionMatch,
} from "../packages/picker/src/search-result-description-find.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function makeRow(overrides) {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "skill",
    name: overrides.name ?? "Example",
    provider: "provider" in overrides ? overrides.provider : "example-org",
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

function collectActions(view) {
  return collectNodes(
    view.body,
    (node) => node.tag === "input" && node.attrs?.name === "action",
  ).map((node) => node.attrs.value);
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

function collectResultIds(view) {
  return collectNodes(
    view.body,
    (node) =>
      node.tag === "input" &&
      node.attrs?.type === "checkbox" &&
      node.attrs?.name === "item",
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

test("finds multiple matches inside one description and steps next and previous", () => {
  const searchState = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "skill-1",
        name: "Quality Kit",
        provider: "acme",
        description: "Run lint before commit, then run Lint again on CI.",
      }),
      makeRow({
        id: "skill-2",
        name: "Docs Helper",
        provider: "beta",
        description: "Checks links and spelling with zero lint errors.",
      }),
    ],
    skipped: [{ source: "skills.sh", reason: "timeout" }],
    selectedIds: ["skill-2"],
  };

  const state = findInResultDescriptions(searchState, "lint");
  assert.equal(state.matches.length, 3);
  assert.equal(state.activeMatchIndex, 0);
  assert.deepEqual(state.selectedIds, ["skill-2"]);

  assert.equal(state.matches[0].resultId, "skill-1");
  assert.equal(state.matches[0].occurrenceIndex, 0);
  assert.equal(state.matches[0].occurrenceCount, 2);
  assert.equal(state.matches[0].match, "lint");

  assert.equal(state.matches[1].resultId, "skill-1");
  assert.equal(state.matches[1].occurrenceIndex, 1);
  assert.equal(state.matches[1].occurrenceCount, 2);
  assert.equal(state.matches[1].match, "Lint");

  assert.equal(state.matches[2].resultId, "skill-2");
  assert.equal(state.matches[2].occurrenceIndex, 0);
  assert.equal(state.matches[2].occurrenceCount, 1);

  const firstView = searchResultDescriptionFindView(searchState, state);
  const firstHtml = renderUpdate(firstView).main;
  assert.match(firstHtml, /Match 1 of 3/);
  assert.match(firstHtml, /Quality Kit/);
  assert.match(firstHtml, /acme/);
  assert.match(firstHtml, /skills\.sh: Timed out/);
  assert.deepEqual(collectCheckedIds(firstView), ["skill-2"]);
  assert.deepEqual(collectResultIds(firstView), ["skill-1", "skill-2"]);
  assert.equal(hiddenValue(findReturnForm(firstView), "resultId"), "skill-1");

  const next = stepDescriptionMatch(state, 1);
  assert.equal(next.activeMatchIndex, 1);
  assert.deepEqual(next.selectedIds, ["skill-2"]);
  const nextHtml = renderUpdate(
    searchResultDescriptionFindView(searchState, next),
  ).main;
  assert.match(nextHtml, /Match 2 of 3/);
  assert.match(nextHtml, /<strong>Lint<\/strong>/);

  const third = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_NEXT_ACTION],
      query: ["lint"],
    },
    next,
    searchState,
  );
  assert.equal(third.status, "updated");
  assert.equal(third.state.activeMatchIndex, 2);
  assert.deepEqual(third.state.selectedIds, ["skill-2"]);
  assert.equal(hiddenValue(findReturnForm(third.view), "resultId"), "skill-2");

  const back = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_PREV_ACTION],
      query: ["lint"],
    },
    third.state,
    searchState,
  );
  assert.equal(back.status, "updated");
  assert.equal(back.state.activeMatchIndex, 1);
  assert.deepEqual(back.state.selectedIds, ["skill-2"]);
});

test("matches context-sensitive Unicode casing and preserves original offsets", () => {
  const description = "Code ΟΣΑ works";
  const state = findInResultDescriptions(
    {
      state: "results",
      text: "sigma",
      rows: [makeRow({ id: "greek", description })],
      skipped: [],
      selectedIds: [],
    },
    "ΟΣ",
  );
  assert.equal(state.matches.length, 1);
  assert.equal(state.matches[0].match, "ΟΣ");
  assert.equal(state.matches[0].startOffset, 5);
  assert.equal(state.matches[0].endOffset, 7);
  assert.equal(
    description.slice(state.matches[0].startOffset, state.matches[0].endOffset),
    "ΟΣ",
  );
});

test("distinguishes repeated result names using result ID and provider", () => {
  const searchState = {
    state: "results",
    text: "audit",
    rows: [
      makeRow({
        id: "dup-a",
        name: "Security Audit",
        provider: "org-one",
        description: "Fast audit for frontend packages.",
      }),
      makeRow({
        id: "dup-b",
        name: "Security Audit",
        provider: "org-two",
        description: "Deep audit for backend services.",
      }),
    ],
    skipped: [],
    selectedIds: ["dup-a"],
  };

  const state = findInResultDescriptions(searchState, "audit");
  assert.equal(state.matches.length, 2);
  assert.equal(state.matches[0].resultId, "dup-a");
  assert.equal(state.matches[0].resultName, "Security Audit");
  assert.equal(state.matches[0].provider, "org-one");

  assert.equal(state.matches[1].resultId, "dup-b");
  assert.equal(state.matches[1].resultName, "Security Audit");
  assert.equal(state.matches[1].provider, "org-two");

  const second = stepDescriptionMatch(state, 1);
  const view = searchResultDescriptionFindView(searchState, second);
  const returnForm = findReturnForm(view);
  assert.equal(hiddenValue(returnForm, "resultId"), "dup-b");

  const returned = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: ["dup-b"],
      query: ["audit"],
    },
    second,
    searchState,
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.targetResultId, "dup-b");
  assert.equal(returned.targetResultIndex, 1);
  assert.deepEqual(returned.state.selectedIds, ["dup-a"]);
  assert.deepEqual(collectCheckedIds(returned.view), ["dup-a"]);
});

test("keeps emoji and grapheme clusters intact beside matches and at snippet boundaries", () => {
  const prefix = "🚀✨🎉🔥⚡🌟💡🛠️📦🔒🧪🎯🔍📌🧭🎨🧩📚⚙️🌈";
  const description = `${prefix}🚀audit🚀${prefix}👨‍👩‍👧‍👦end`;
  const searchState = {
    state: "results",
    text: "audit",
    rows: [
      makeRow({
        id: "emoji-1",
        name: "Emoji Skill",
        provider: "unicode-lab",
        description,
      }),
    ],
    skipped: [],
    selectedIds: [],
  };

  const state = findInResultDescriptions(searchState, "audit");
  assert.equal(state.matches.length, 1);
  const m = state.matches[0];
  assert.equal(m.match, "audit");
  assert.ok(m.before.endsWith("🚀"));
  assert.ok(m.after.startsWith("🚀"));
  // Ensure no lone UTF-16 surrogates were produced anywhere in surrounding text
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(m.before), false);
  assert.equal(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(m.before), false);
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(m.after), false);
  assert.equal(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(m.after), false);

  const familyState = findInResultDescriptions(searchState, "👨‍👩‍👧‍👦");
  assert.equal(familyState.matches.length, 1);
  assert.equal(familyState.matches[0].match, "👨‍👩‍👧‍👦");
});

test("skips missing and empty descriptions without failing", () => {
  const searchState = {
    state: "results",
    text: "build",
    rows: [
      makeRow({ id: "r1", name: "No Desc" }),
      makeRow({ id: "r2", name: "Empty Desc", description: "" }),
      makeRow({
        id: "r3",
        name: "Has Desc",
        provider: null,
        description: "Runs a fast build locally.",
      }),
    ],
    skipped: [],
    selectedIds: ["r1"],
  };

  const state = findInResultDescriptions(searchState, "build");
  assert.equal(state.matches.length, 1);
  assert.equal(state.matches[0].resultId, "r3");
  assert.equal(state.matches[0].resultIndex, 2);
  assert.equal(state.matches[0].provider, null);

  const html = renderUpdate(
    searchResultDescriptionFindView(searchState, state),
  ).main;
  assert.match(html, /Provider not known/);
});

test("handles no matches and preserves picks and skipped sources", () => {
  const searchState = {
    state: "results",
    text: "deploy",
    rows: [
      makeRow({
        id: "r1",
        name: "Deploy Tool",
        description: "Ships static sites.",
      }),
    ],
    skipped: [{ source: "agentskill.sh", reason: "sign-in-needed" }],
    selectedIds: ["r1"],
  };

  const state = findInResultDescriptions(searchState, "kubernetes");
  assert.equal(state.matches.length, 0);
  assert.equal(state.activeMatchIndex, null);
  assert.deepEqual(state.selectedIds, ["r1"]);

  const view = searchResultDescriptionFindView(searchState, state);
  const html = renderUpdate(view).main;
  assert.match(html, /No description matches/);
  assert.match(html, /agentskill\.sh: Sign-in needed/);
  assert.deepEqual(collectCheckedIds(view), ["r1"]);
});

test("works on offline results without triggering any search or load", () => {
  const searchState = {
    state: "offline",
    text: "cache",
    rows: [
      makeRow({
        id: "off-1",
        name: "Offline Skill",
        provider: "local-cache",
        description: "Reads saved cache entries offline.",
      }),
    ],
    skipped: [{ source: "skillsmp", reason: "offline" }],
    selectedIds: ["off-1"],
  };

  const initial = createDescriptionFindState(searchState);
  const found = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_ACTION],
      query: ["cache"],
    },
    initial,
    searchState,
  );

  assert.equal(found.status, "updated");
  assert.equal(found.state.matches.length, 1);
  assert.deepEqual(found.state.selectedIds, ["off-1"]);

  const html = renderUpdate(found.view).main;
  assert.match(html, /Offline/);
  assert.match(html, /skillsmp: Offline/);
  assert.match(html, /Match 1 of 1/);
  assert.deepEqual(collectCheckedIds(found.view), ["off-1"]);

  // Ensure find controls never emit load actions
  const findSection = collectNodes(
    found.view.body,
    (node) =>
      node.tag === "section" &&
      node.attrs?.["aria-label"] === "Find in descriptions",
  );
  assert.equal(findSection.length, 1);
  const findActions = collectNodes(
    findSection,
    (node) => node.tag === "input" && node.attrs?.name === "action",
  ).map((node) => node.attrs.value);
  assert.ok(!findActions.includes("search"));
  assert.ok(!findActions.includes("load"));
  assert.ok(!findActions.includes("pick-items"));
});

test("reports dropped match when a refresh removes the active match", () => {
  const before = {
    state: "results",
    text: "format",
    rows: [
      makeRow({
        id: "r1",
        name: "First",
        description: "Can format files.",
      }),
      makeRow({
        id: "r2",
        name: "Second",
        description: "Can format tables.",
      }),
    ],
    skipped: [],
    selectedIds: ["r1", "r2"],
  };

  const initial = findInResultDescriptions(before, "format");
  const onSecond = stepDescriptionMatch(initial, 1);
  assert.equal(onSecond.matches[onSecond.activeMatchIndex].resultId, "r2");

  const after = {
    state: "results",
    text: "format",
    rows: [
      makeRow({
        id: "r1",
        name: "First",
        description: "Can format files.",
      }),
    ],
    skipped: [{ source: "skills.sh", reason: "error" }],
    selectedIds: ["r1"],
  };

  const refreshed = refreshDescriptionFind(onSecond, after);
  assert.equal(refreshed.droppedMatch, true);
  assert.equal(refreshed.matches.length, 1);
  assert.equal(refreshed.activeMatchIndex, 0);
  assert.equal(refreshed.matches[0].resultId, "r1");
  assert.deepEqual(refreshed.selectedIds, ["r1"]);

  const view = searchResultDescriptionFindView(after, refreshed);
  const html = renderUpdate(view).main;
  assert.match(html, /no longer in the returned results/i);
  assert.match(html, /skills\.sh: Search failed/);
  assert.deepEqual(collectCheckedIds(view), ["r1"]);

  // Returning to the dropped resultId must not succeed as returned
  const staleReturn = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: ["r2"],
      query: ["format"],
    },
    onSecond,
    after,
  );
  assert.equal(staleReturn.status, "dropped");
  assert.deepEqual(staleReturn.state.selectedIds, ["r1"]);
});

test("return refreshes match counts against current results", () => {
  const before = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({ id: "r1", name: "First", description: "lint one" }),
      makeRow({ id: "r2", name: "Second", description: "lint two" }),
    ],
    skipped: [],
    selectedIds: ["r1", "r2"],
  };
  const onSecond = stepDescriptionMatch(
    findInResultDescriptions(before, "lint"),
    1,
  );
  const after = {
    ...before,
    rows: [before.rows[1]],
    selectedIds: ["r2"],
  };

  const returned = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: ["r2"],
    },
    onSecond,
    after,
  );

  assert.equal(returned.status, "returned");
  assert.equal(returned.state.matches.length, 1);
  assert.equal(returned.state.activeMatchIndex, 0);
  assert.deepEqual(returned.state.selectedIds, ["r2"]);
  assert.match(
    renderUpdate(returned.view).main,
    /Match 1 of 1 \(result 1 of 1\)/,
  );
  assert.match(returned.view.announcement, /Match 1 of 1 in Second/);
});

test("return reports a dropped active phrase when its result description changed", () => {
  const before = {
    state: "results",
    text: "lint",
    rows: [makeRow({ id: "r1", name: "First", description: "Run lint." })],
    skipped: [],
    selectedIds: [],
  };
  const state = findInResultDescriptions(before, "lint");
  const after = {
    ...before,
    rows: [makeRow({ id: "r1", name: "First", description: "Run tests." })],
  };

  const returned = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_RETURN_ACTION],
      resultId: ["r1"],
    },
    state,
    after,
  );

  assert.equal(returned.status, "dropped");
  assert.equal(returned.state.droppedMatch, true);
  assert.equal(returned.state.matches.length, 0);
  assert.match(returned.state.notice, /no longer in the returned results/i);
  assert.doesNotMatch(renderUpdate(returned.view).main, /Run lint/);
});

test("renders adversarial markup fragments as plain picker text nodes", () => {
  const xss = '<img src=x onerror="alert(1)"> <script>evil()</script> & "q"';
  const searchState = {
    state: "results",
    text: "script",
    rows: [
      makeRow({
        id: "xss-1",
        name: "<b>Name</b>",
        provider: "<svg onload=1>",
        description: `Prefix ${xss} suffix`,
      }),
    ],
    skipped: [],
    selectedIds: [],
  };

  const state = findInResultDescriptions(
    searchState,
    "<script>evil()</script>",
  );
  assert.equal(state.matches.length, 1);

  const view = searchResultDescriptionFindView(searchState, state);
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
  assert.match(html, /&lt;script&gt;evil\(\)&lt;\/script&gt;/);
});

test("treats non-result states as unavailable without throwing or searching", () => {
  for (const searchState of [
    { state: "empty" },
    { state: "loading", text: "abc" },
    { state: "error", text: "abc", message: "boom" },
  ]) {
    const state = findInResultDescriptions(searchState, "abc");
    assert.equal(state.matches.length, 0);
    assert.equal(state.activeMatchIndex, null);
    assert.deepEqual(state.selectedIds, []);

    const outcome = readDescriptionFindAction(
      {
        action: [DESCRIPTION_FIND_ACTION],
        query: ["abc"],
      },
      state,
      searchState,
    );
    assert.equal(outcome.status, "unavailable");
    assert.ok(!collectActions(outcome.view).includes("load"));
  }
});

test("rejects malformed action payloads without mutating state", () => {
  const searchState = {
    state: "results",
    text: "test",
    rows: [makeRow({ id: "r1", description: "Run a test suite." })],
    skipped: [],
    selectedIds: ["r1"],
  };
  const state = findInResultDescriptions(searchState, "test");
  const outcome = readDescriptionFindAction(
    {
      action: [DESCRIPTION_FIND_NEXT_ACTION, DESCRIPTION_FIND_PREV_ACTION],
      query: ["test"],
    },
    state,
    searchState,
  );
  assert.equal(outcome.status, "invalid");
  assert.deepEqual(outcome.state.selectedIds, ["r1"]);
  assert.equal(outcome.state.activeMatchIndex, 0);
});
