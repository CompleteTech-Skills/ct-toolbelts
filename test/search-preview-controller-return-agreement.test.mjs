import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createSearchPickerActionLoop } from "../packages/picker/src/search-picker-action-loop.ts";
import { createSearchPreviewPageController } from "../packages/picker/src/search-preview-page-controller.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";

const QUERY = "audit helper";
const FIRST_ID = "skill-alpha";
const SECOND_ID = "skill-beta";
const FIRST_DESCRIPTION =
  "Checks configs, flags <unsafe> & quotes 'here' \"now\" — wait; okay!";
const SECOND_DESCRIPTION =
  "Reviews diffs: a/b & (c) <script>alert(1)</script> — safe text.";
const SKIPPED_SOURCE = { source: "registry-c", reason: "timeout" };
const UNAVAILABLE_MESSAGE = "Selected item is temporarily unavailable.";

function makeSnapshot() {
  return buildSearchSelection({
    text: QUERY,
    combined: {
      results: [
        {
          id: FIRST_ID,
          name: "Audit Helper",
          foundOn: ["skills.sh"],
          origin: {
            repo: "github.com/alpha-org/audit-tools",
            path: `skills/${FIRST_ID}`,
          },
          listings: [
            {
              source: "skills.sh",
              name: "Audit Helper",
              description: FIRST_DESCRIPTION,
              scores: [{ label: "stars", value: 42 }],
            },
          ],
        },
        {
          id: SECOND_ID,
          name: "Audit Helper",
          foundOn: ["skillsmp"],
          origin: {
            repo: "github.com/beta-org/audit-tools",
            path: `skills/${SECOND_ID}`,
          },
          listings: [
            {
              source: "skillsmp",
              name: "Audit Helper",
              description: SECOND_DESCRIPTION,
              scores: [{ label: "stars", value: 19 }],
            },
          ],
        },
      ],
      skipped: [SKIPPED_SOURCE],
    },
    respondingSources: 2,
    trustLabels: {
      [FIRST_ID]: "Community verified",
      [SECOND_ID]: "Trust not known",
    },
  });
}

function collectElements(nodes, out = []) {
  for (const node of nodes) {
    if (node !== null && typeof node === "object") {
      out.push(node);
      if (Array.isArray(node.children)) {
        collectElements(node.children, out);
      }
    }
  }
  return out;
}

function collectText(nodes) {
  const parts = [];
  for (const node of nodes) {
    if (typeof node === "string") {
      parts.push(node);
    } else if (node !== null && typeof node === "object") {
      if (Array.isArray(node.children)) {
        parts.push(collectText(node.children));
      }
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function emittedForms(view) {
  const allElements = collectElements(view.body);
  const allCheckboxes = allElements.filter(
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  return allElements
    .filter((node) => node.tag === "form")
    .map((form) => {
      const formId =
        typeof form.attrs.id === "string" ? form.attrs.id : undefined;
      const descendants = collectElements(form.children);
      const hidden = descendants.filter(
        (node) => node.tag === "input" && node.attrs.type === "hidden",
      );
      const actionInput = hidden.find((node) => node.attrs.name === "action");
      const actionButtons = descendants.filter(
        (node) =>
          node.tag === "button" &&
          node.attrs.name === "action" &&
          typeof node.attrs.value === "string",
      );
      const action =
        actionButtons.length > 0
          ? actionButtons[0].attrs.value
          : actionInput?.attrs.value;
      const nestedCheckboxes = descendants.filter(
        (node) => node.tag === "input" && node.attrs.type === "checkbox",
      );
      const associatedCheckboxes =
        formId === undefined
          ? []
          : allCheckboxes.filter((node) => node.attrs.form === formId);
      const checkboxes = [
        ...nestedCheckboxes,
        ...associatedCheckboxes.filter(
          (node) => !nestedCheckboxes.includes(node),
        ),
      ];
      const searchInput = descendants.find(
        (node) => node.tag === "input" && node.attrs.type === "search",
      );
      const text = collectText(form.children);
      return {
        action,
        allActions: [
          ...(typeof actionInput?.attrs.value === "string"
            ? [actionInput.attrs.value]
            : []),
          ...actionButtons.map((button) => button.attrs.value),
        ],
        hidden,
        checkboxes,
        searchInput,
        text,
      };
    });
}

function findSearchForm(view) {
  const form = emittedForms(view).find(
    (candidate) => candidate.searchInput !== undefined,
  );
  assert.ok(form, "expected an emitted search form");
  assert.equal(typeof form.action, "string");
  return form;
}

function findPickForm(view) {
  const form = emittedForms(view).find(
    (candidate) => candidate.checkboxes.length > 0,
  );
  assert.ok(form, "expected an emitted item-selection form");
  assert.equal(typeof form.action, "string");
  return form;
}

function findBackForm(view) {
  const form = emittedForms(view).find(
    (candidate) =>
      candidate.searchInput === undefined &&
      candidate.checkboxes.length === 0 &&
      /back/i.test(candidate.text),
  );
  assert.ok(form, "expected an emitted back/return form");
  assert.equal(typeof form.action, "string");
  return form;
}

function checkedItemIds(view) {
  const pickForm = findPickForm(view);
  return pickForm.checkboxes
    .filter((input) => input.attrs.checked === true)
    .map((input) => input.attrs.value);
}

function queryValue(view) {
  const searchForm = findSearchForm(view);
  return searchForm.searchInput.attrs.value;
}

function displayedScoreText(view) {
  const section = collectElements(view.body).find(
    (node) =>
      node.tag === "section" && node.attrs["aria-label"] === "Load score",
  );
  assert.ok(
    section,
    `expected Load score section in view text: ${collectText(view.body)}`,
  );
  return collectText(section.children);
}

function targetIdentity(target) {
  if (target.kind === "belt") {
    return {
      kind: "belt",
      id: target.id,
      row: {
        id: target.row.id,
        kind: target.row.kind,
        name: target.row.name,
        provider: target.row.provider,
        sources: [...target.row.sources],
      },
    };
  }
  return {
    kind: "items",
    ids: [...target.ids],
    rows: target.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      name: row.name,
      provider: row.provider,
      sources: [...row.sources],
    })),
  };
}

function scoreInputIdentity(request) {
  return {
    target: targetIdentity(request.target),
    items: request.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      description: item.description,
      provider: item.provider,
      trust: item.trust,
      tokens: item.tokens,
    })),
  };
}

function makeHarness(kind) {
  const targets = [];
  const scoreRequests = [];
  let failNextFirstSelection = true;
  let seq = 0;

  const resolveItems = (target) => {
    targets.push(targetIdentity(target));
    const row = target.kind === "items" ? target.rows[0] : target.row;
    if (row.id === FIRST_ID && failNextFirstSelection) {
      failNextFirstSelection = false;
      return { ok: false, message: UNAVAILABLE_MESSAGE };
    }
    const tokens = row.id === FIRST_ID ? 120 : 240;
    return {
      ok: true,
      value: {
        name: row.name,
        description: row.description,
        items: [
          {
            id: `resolved-${row.id}`,
            kind: "skill",
            name: row.name,
            description: row.description,
            provider: row.provider ?? "Unknown",
            trust: row.trust,
            tokens,
          },
        ],
      },
    };
  };

  const previewScore = (request) => {
    scoreRequests.push(scoreInputIdentity(request));
    return {
      score: calculateLoadScore({
        items: request.items.map((item) => ({
          kind: item.kind,
          tokens: item.tokens,
          loaded: true,
        })),
        totalContext: 1000,
      }),
      estimate: false,
      personPresent: true,
    };
  };

  const nextId = () => `${kind}-req-${++seq}`;
  const handlers =
    kind === "loop"
      ? createSearchPickerActionLoop({
          search: async () => makeSnapshot(),
          resolveItems,
          previewScore,
          requestId: nextId,
        })
      : createSearchPreviewPageController({
          search: async () => makeSnapshot(),
          resolveItems,
          previewScore,
          nextRequestId: nextId,
        });

  return {
    handlers,
    targets,
    scoreRequests,
    async dispatch(action, values) {
      const fn = handlers.actions[action];
      assert.equal(typeof fn, "function", `missing action handler: ${action}`);
      return fn(values);
    },
  };
}

function assertResultsView(view, expectedSelectedIds) {
  const html = renderNodes(view.body);
  const text = collectText(view.body);

  assert.equal(queryValue(view), QUERY);
  assert.deepEqual(checkedItemIds(view), expectedSelectedIds);

  // Both similarly named results from distinct providers are shown.
  assert.match(text, /Audit Helper/);
  assert.match(text, /alpha-org/);
  assert.match(text, /beta-org/);
  assert.match(text, /skills\.sh/);
  assert.match(text, /skillsmp/);

  // Skipped source explanation is preserved.
  assert.match(text, /Skipped sources/);
  assert.match(text, /registry-c: Timed out/);

  // Plain-text descriptions containing punctuation are never emitted as raw tags.
  assert.ok(text.includes(FIRST_DESCRIPTION));
  assert.ok(text.includes(SECOND_DESCRIPTION));
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<unsafe>"), false);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;unsafe&gt;"));
}

function assertPreviewView(view, expectedDescription) {
  const html = renderNodes(view.body);
  const text = collectText(view.body);
  assert.ok(text.includes(expectedDescription));
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<unsafe>"), false);
  return {
    scoreText: displayedScoreText(view),
    backAction: findBackForm(view).action,
  };
}

async function runJourney(kind) {
  const harness = makeHarness(kind);
  const steps = {};

  // 1. Search using the view's own emitted search action.
  const searchForm = findSearchForm(harness.handlers.currentView());
  await harness.dispatch(searchForm.action, {
    action: [searchForm.action],
    [searchForm.searchInput.attrs.name]: [QUERY],
  });
  const afterSearch = harness.handlers.currentView();
  assertResultsView(afterSearch, []);
  steps.afterSearch = {
    query: queryValue(afterSearch),
    selectedIds: checkedItemIds(afterSearch),
  };

  // 2. Preview the second result using the view's own emitted pick action.
  const pickSecond = findPickForm(afterSearch);
  await harness.dispatch(pickSecond.action, {
    action: [pickSecond.action],
    [pickSecond.checkboxes[0].attrs.name]: [SECOND_ID],
  });
  const secondPreview = harness.handlers.currentView();
  const secondInfo = assertPreviewView(secondPreview, SECOND_DESCRIPTION);
  assert.match(collectText(secondPreview.body), /beta-org/);
  steps.secondPreview = {
    target: harness.targets.at(-1),
    scoreInput: harness.scoreRequests.at(-1),
    scoreText: secondInfo.scoreText,
    backAction: secondInfo.backAction,
  };

  // 3. Return using each implementation's own emitted back/return action.
  await harness.dispatch(secondInfo.backAction, {
    action: [secondInfo.backAction],
  });
  const afterFirstReturn = harness.handlers.currentView();
  assertResultsView(afterFirstReturn, [SECOND_ID]);
  steps.afterFirstReturn = {
    query: queryValue(afterFirstReturn),
    selectedIds: checkedItemIds(afterFirstReturn),
  };

  // 4. Attempt unavailable selection on the first result.
  const pickFirstFail = findPickForm(afterFirstReturn);
  await harness.dispatch(pickFirstFail.action, {
    action: [pickFirstFail.action],
    [pickFirstFail.checkboxes[0].attrs.name]: [FIRST_ID],
  });
  const afterUnavailable = harness.handlers.currentView();
  const unavailableText = collectText(afterUnavailable.body);
  assert.ok(
    unavailableText.includes(UNAVAILABLE_MESSAGE),
    `expected unavailable message in view text: ${unavailableText}`,
  );
  assert.equal(
    harness.scoreRequests.length,
    1,
    "previewScore must not be called when resolveItems fails",
  );
  assert.equal(queryValue(afterUnavailable), QUERY);
  steps.afterUnavailable = {
    query: queryValue(afterUnavailable),
    selectedIds: checkedItemIds(afterUnavailable),
    target: harness.targets.at(-1),
    scoreCallCount: harness.scoreRequests.length,
  };

  // 5. Retry selecting the first result and succeed.
  const pickFirstRetry = findPickForm(afterUnavailable);
  await harness.dispatch(pickFirstRetry.action, {
    action: [pickFirstRetry.action],
    [pickFirstRetry.checkboxes[0].attrs.name]: [FIRST_ID],
  });
  const firstPreview = harness.handlers.currentView();
  const firstInfo = assertPreviewView(firstPreview, FIRST_DESCRIPTION);
  assert.match(collectText(firstPreview.body), /alpha-org/);
  steps.firstPreview = {
    target: harness.targets.at(-1),
    scoreInput: harness.scoreRequests.at(-1),
    scoreText: firstInfo.scoreText,
    backAction: firstInfo.backAction,
  };

  // 6. Final return using each implementation's own emitted back/return action.
  await harness.dispatch(firstInfo.backAction, {
    action: [firstInfo.backAction],
  });
  const afterSecondReturn = harness.handlers.currentView();
  assertResultsView(afterSecondReturn, [FIRST_ID]);
  steps.afterSecondReturn = {
    query: queryValue(afterSecondReturn),
    selectedIds: checkedItemIds(afterSecondReturn),
  };

  return {
    steps,
    targets: harness.targets,
    scoreRequests: harness.scoreRequests,
  };
}

test("action loop and preview page controller agree across search, preview, return, unavailable selection, and retry", async () => {
  const loop = await runJourney("loop");
  const controller = await runJourney("controller");

  // Search step agreement.
  assert.deepEqual(loop.steps.afterSearch, controller.steps.afterSearch);

  // Second result preview target, score input, and displayed score agreement.
  assert.deepEqual(
    loop.steps.secondPreview.target,
    controller.steps.secondPreview.target,
  );
  assert.deepEqual(
    loop.steps.secondPreview.scoreInput,
    controller.steps.secondPreview.scoreInput,
  );
  assert.equal(
    loop.steps.secondPreview.scoreText,
    controller.steps.secondPreview.scoreText,
  );

  // Each implementation may emit its own return action name.
  assert.notEqual(
    loop.steps.secondPreview.backAction,
    controller.steps.secondPreview.backAction,
  );

  // First return preserves query, skipped source explanation, and selected second item.
  assert.deepEqual(
    loop.steps.afterFirstReturn,
    controller.steps.afterFirstReturn,
  );

  // Unavailable attempt targets match and neither invokes previewScore.
  assert.deepEqual(
    loop.steps.afterUnavailable.target,
    controller.steps.afterUnavailable.target,
  );
  assert.equal(loop.steps.afterUnavailable.scoreCallCount, 1);
  assert.equal(controller.steps.afterUnavailable.scoreCallCount, 1);

  // Successful retry on first result agrees on target, score input, and displayed score.
  assert.deepEqual(
    loop.steps.firstPreview.target,
    controller.steps.firstPreview.target,
  );
  assert.deepEqual(
    loop.steps.firstPreview.scoreInput,
    controller.steps.firstPreview.scoreInput,
  );
  assert.equal(
    loop.steps.firstPreview.scoreText,
    controller.steps.firstPreview.scoreText,
  );

  // Second return preserves query and selected first item.
  assert.deepEqual(
    loop.steps.afterSecondReturn,
    controller.steps.afterSecondReturn,
  );

  // Complete callback traces match across the full journey.
  assert.deepEqual(loop.targets, controller.targets);
  assert.deepEqual(loop.scoreRequests, controller.scoreRequests);
  assert.equal(loop.targets.length, 3);
  assert.equal(loop.scoreRequests.length, 2);
});
