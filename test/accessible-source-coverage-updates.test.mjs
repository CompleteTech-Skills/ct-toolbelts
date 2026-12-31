import assert from "node:assert/strict";
import test from "node:test";
import {
  accessibilityProblems,
  announceResults,
} from "../packages/picker/src/accessibility.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  searchSourceCoverageSection,
  summarizeSearchSourceCoverage,
} from "../packages/picker/src/search-source-coverage.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

function makeRow(id, name, sources, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources,
    trust: "unknown",
    scores: [],
    ...overrides,
  };
}

function composeSearchWithCoverage(state) {
  const view = searchView(state);
  const coverage = searchSourceCoverageSection(state);
  if (coverage === null) return view;
  return {
    ...view,
    body: [...view.body, coverage],
  };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function assertInOrder(haystack, markers, context) {
  let cursor = -1;
  for (const marker of markers) {
    const position = haystack.indexOf(marker, cursor + 1);
    assert.ok(
      position > cursor,
      `${context}: expected "${marker}" after index ${cursor}`,
    );
    cursor = position;
  }
}

function assertUniqueLabeledControls(view, context) {
  const controls = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type !== "hidden",
  );
  const labels = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "label",
  );
  const labelByFor = new Map();
  for (const label of labels) {
    if (typeof label.attrs.for === "string") {
      labelByFor.set(label.attrs.for, textOf(label));
    }
  }

  const seenIds = new Set();
  for (const control of controls) {
    const id = control.attrs.id;
    assert.equal(typeof id, "string", `${context}: control must have an id`);
    assert.equal(
      seenIds.has(id),
      false,
      `${context}: duplicate control id "${id}"`,
    );
    seenIds.add(id);
    const labelText = labelByFor.get(id) ?? "";
    assert.ok(
      labelText.length > 0,
      `${context}: control "${id}" must have a visible label`,
    );
  }

  const buttons = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "button",
  );
  for (const button of buttons) {
    const name =
      textOf(button) ||
      (typeof button.attrs["aria-label"] === "string"
        ? button.attrs["aria-label"].trim()
        : "");
    assert.ok(
      name.length > 0,
      `${context}: button must have an accessible name`,
    );
  }
}

test("partial search recovery without changing result count distinguishes corroboration from new rows", () => {
  const partialState = searchStateFrom(
    "lint",
    [
      makeRow("skill:lint-one", "Lint Helper", ["Alpha"], {
        description: "Checks JavaScript files.",
        provider: "Alpha Org",
        trust: "Verified",
        scores: [{ source: "Alpha", label: "Installs", value: 120 }],
      }),
      makeRow("skill:lint-two", "Lint Helper", ["Alpha"], {
        description: "Checks TypeScript config.",
        provider: "Delta Org",
        trust: "Unverified",
      }),
      makeRow("skill:format-check", "Format Check", ["Alpha"]),
    ],
    [
      { source: "Beta", reason: "timeout", message: "Beta timed out" },
      {
        source: "Gamma",
        reason: "sign-in-needed",
        message: "Sign in to Gamma",
      },
    ],
    1,
  );
  partialState.selectedIds = ["skill:lint-two"];

  const recoveredState = searchStateFrom(
    "lint",
    [
      makeRow("skill:lint-one", "Lint Helper", ["Alpha", "Beta"], {
        description: "Checks JavaScript files.",
        provider: "Alpha Org",
        trust: "Verified",
        scores: [
          { source: "Alpha", label: "Installs", value: 120 },
          { source: "Beta", label: "Stars", value: 45 },
        ],
      }),
      makeRow("skill:lint-two", "Lint Helper", ["Alpha"], {
        description: "Checks TypeScript config.",
        provider: "Delta Org",
        trust: "Unverified",
      }),
      makeRow("skill:format-check", "Format Check", ["Alpha"]),
    ],
    [
      {
        source: "Gamma",
        reason: "sign-in-needed",
        message: "Sign in to Gamma",
      },
    ],
    2,
  );
  recoveredState.selectedIds = ["skill:lint-two"];

  const partialSummary = summarizeSearchSourceCoverage(partialState);
  const recoveredSummary = summarizeSearchSourceCoverage(recoveredState);
  assert.deepEqual(partialSummary, {
    displayedResults: 3,
    unattributedResults: 0,
    sources: [{ source: "Alpha", exclusiveResults: 3, sharedResults: 0 }],
    skipped: [
      { source: "Beta", reason: "timeout" },
      { source: "Gamma", reason: "sign-in-needed" },
    ],
  });
  assert.deepEqual(recoveredSummary, {
    displayedResults: 3,
    unattributedResults: 0,
    sources: [
      { source: "Alpha", exclusiveResults: 2, sharedResults: 1 },
      { source: "Beta", exclusiveResults: 0, sharedResults: 1 },
    ],
    skipped: [{ source: "Gamma", reason: "sign-in-needed" }],
  });

  const partialView = composeSearchWithCoverage(partialState);
  const recoveredView = composeSearchWithCoverage(recoveredState);
  assert.deepEqual(accessibilityProblems(partialView), []);
  assert.deepEqual(accessibilityProblems(recoveredView), []);
  assertUniqueLabeledControls(partialView, "partial");
  assertUniqueLabeledControls(recoveredView, "recovered");

  const partialUpdate = renderUpdate(partialView);
  const recoveredUpdate = renderUpdate(recoveredView);

  assert.equal(partialUpdate.announcement, "3 results, 2 skipped sources.");
  assert.equal(recoveredUpdate.announcement, "3 results, 1 skipped source.");
  assert.equal(announceResults(3, 2), "3 results found; 2 items skipped.");
  assert.equal(announceResults(3, 1), "3 results found; 1 item skipped.");

  assertInOrder(
    partialUpdate.main,
    [
      'for="search-text">Search</label>',
      "<h2>Partial results</h2>",
      'aria-label="Skipped sources"',
      "<h3>Skipped sources</h3>",
      "Beta: Timed out",
      "Gamma: Sign-in needed",
      'id="search-results"',
      'id="result-name-0">Lint Helper</h3>',
      'id="result-name-1">Lint Helper</h3>',
      'id="result-name-2">Format Check</h3>',
      'id="pick-items-submit">Choose selected</button>',
      'aria-label="Displayed result source coverage"',
      "<h2>Result sources</h2>",
      "Counts cover the 3 displayed rows only. A shared result appears in each source&#39;s shared count.",
      "Alpha: 3 exclusive, 0 shared",
      "0 displayed results have no source attribution.",
      "<h3>Skipped requests</h3>",
      "Beta: Timed out",
      "Gamma: Sign-in needed",
    ],
    "partial view order",
  );

  assertInOrder(
    recoveredUpdate.main,
    [
      'for="search-text">Search</label>',
      "<h2>Partial results</h2>",
      'aria-label="Skipped sources"',
      "Gamma: Sign-in needed",
      'id="search-results"',
      "Alpha, Beta",
      'id="result-item-0"',
      'id="result-item-1"',
      'id="pick-items-submit">Choose selected</button>',
      'aria-label="Displayed result source coverage"',
      "<h2>Result sources</h2>",
      "Counts cover the 3 displayed rows only. A shared result appears in each source&#39;s shared count.",
      "Alpha: 2 exclusive, 1 shared",
      "Beta: 0 exclusive, 1 shared",
      "0 displayed results have no source attribution.",
      "<h3>Skipped requests</h3>",
      "Gamma: Sign-in needed",
    ],
    "recovered view order",
  );

  assert.doesNotMatch(recoveredUpdate.main, /Beta: Timed out/);
  assert.doesNotMatch(recoveredUpdate.main, /Alpha: 3 exclusive, 0 shared/);

  const page = renderPage(recoveredView);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
  assert.match(page, /<main id="main">/);
  assert.match(page, /id="announcement"[^>]*aria-live="polite"/);
  assert.doesNotMatch(page, /\sstyle=/i);

  const checkboxes = findElements(
    recoveredView.body,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkboxes.length, 3);
  assert.equal(checkboxes[0].attrs.id, "result-item-0");
  assert.equal(checkboxes[0].attrs.value, "skill:lint-one");
  assert.equal(checkboxes[0].attrs.checked, undefined);
  assert.equal(checkboxes[1].attrs.id, "result-item-1");
  assert.equal(checkboxes[1].attrs.value, "skill:lint-two");
  assert.equal(checkboxes[1].attrs.checked, true);
  assert.equal(checkboxes[0].attrs.form, "pick-items-form");
  assert.equal(checkboxes[1].attrs.form, "pick-items-form");

  assert.deepEqual(
    readPicks({ item: ["skill:lint-two"] }, recoveredState.rows),
    { ok: true, ids: ["skill:lint-two"] },
  );
  assert.equal(
    readPicks(
      { item: ["skill:lint-two", "skill:lint-two"] },
      recoveredState.rows,
    ).ok,
    false,
  );
});

test("full recovery after partial search clears skipped source warnings while keeping displayed count stable", () => {
  const fullRecoveryState = searchStateFrom(
    "lint",
    [
      makeRow("skill:lint-one", "Lint Helper", ["Alpha", "Beta"]),
      makeRow("skill:lint-two", "Lint Helper", ["Alpha", "Gamma"]),
      makeRow("skill:format-check", "Format Check", ["Beta"]),
    ],
    [],
    3,
  );
  fullRecoveryState.selectedIds = ["skill:lint-two"];

  const view = composeSearchWithCoverage(fullRecoveryState);
  // searchView omits an h2 before the h3 result names when skipped is empty;
  // assert the exact existing heading problem and that the coverage section adds no others.
  assert.deepEqual(accessibilityProblems(view), [
    {
      rule: "heading",
      message:
        "View headings must start at h2, contain no h1, and not skip a level when descending.",
    },
  ]);
  const coverageOnlyView = {
    title: view.title,
    body: [searchSourceCoverageSection(fullRecoveryState)],
    announcement: view.announcement,
  };
  assert.deepEqual(accessibilityProblems(coverageOnlyView), []);
  assertUniqueLabeledControls(view, "full recovery");

  const update = renderUpdate(view);
  assert.equal(update.announcement, "3 results, 0 skipped sources.");
  assert.doesNotMatch(update.main, /Partial results/);
  assert.doesNotMatch(update.main, /Skipped sources/);
  assert.doesNotMatch(update.main, /Skipped requests/);
  assertInOrder(
    update.main,
    [
      "<h2>Result sources</h2>",
      "Counts cover the 3 displayed rows only.",
      "Alpha: 0 exclusive, 2 shared",
      "Beta: 1 exclusive, 1 shared",
      "Gamma: 0 exclusive, 1 shared",
      "0 displayed results have no source attribution.",
      "No source requests were skipped.",
    ],
    "full recovery coverage order",
  );
});

test("offline cached results keep source counts, readable skip reasons, and same-name selection", () => {
  const offlineState = searchStateFrom(
    "lint",
    [
      makeRow("skill:cached-one", "Lint Helper", ["Alpha"], {
        provider: "Alpha Org",
      }),
      makeRow("skill:cached-two", "Lint Helper", ["Alpha", "Beta"], {
        provider: "Beta Org",
      }),
      makeRow("skill:cached-local", "Local Lint", []),
    ],
    [
      { source: "Alpha", reason: "offline", message: "offline" },
      { source: "Beta", reason: "offline", message: "offline" },
    ],
    0,
  );
  offlineState.selectedIds = ["skill:cached-two"];

  assert.equal(offlineState.state, "offline");
  const view = composeSearchWithCoverage(offlineState);
  assert.deepEqual(accessibilityProblems(view), []);
  assertUniqueLabeledControls(view, "offline cached");

  const update = renderUpdate(view);
  assert.equal(update.announcement, "Offline. 3 results, 2 skipped sources.");

  assertInOrder(
    update.main,
    [
      "<h2>Offline</h2>",
      "You are offline. Showing saved results.",
      "<h3>Skipped sources</h3>",
      "Alpha: Offline",
      "Beta: Offline",
      'id="search-results"',
      'id="result-name-0">Lint Helper</h3>',
      'id="result-name-1">Lint Helper</h3>',
      'id="result-name-2">Local Lint</h3>',
      'id="pick-items-submit">Choose selected</button>',
      "<h2>Result sources</h2>",
      "Counts cover the 3 displayed rows only.",
      "Alpha: 1 exclusive, 1 shared",
      "Beta: 0 exclusive, 1 shared",
      "1 displayed result has no source attribution.",
      "<h3>Skipped requests</h3>",
      "Alpha: Offline",
      "Beta: Offline",
    ],
    "offline cached view order",
  );

  const checkboxes = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkboxes[0].attrs.checked, undefined);
  assert.equal(checkboxes[1].attrs.value, "skill:cached-two");
  assert.equal(checkboxes[1].attrs.checked, true);
  assert.deepEqual(
    readPicks({ item: ["skill:cached-two"] }, offlineState.rows),
    { ok: true, ids: ["skill:cached-two"] },
  );
});

test("every skipped reason renders a readable label and duplicate source tags stay deduplicated", () => {
  const expectedReasons = [
    ["offline", "Offline"],
    ["limit-reached", "Rate limit reached"],
    ["sign-in-needed", "Sign-in needed"],
    ["bad-response", "Invalid response"],
    ["not-installed", "Not installed"],
    ["timeout", "Timed out"],
    ["error", "Search failed"],
  ];

  const state = searchStateFrom(
    "lint",
    [
      makeRow("skill:dup-one", "Lint Helper", ["Alpha", "Alpha"]),
      makeRow("skill:dup-two", "Lint Helper", [
        "Alpha",
        "Alpha",
        "Beta",
        "Beta",
      ]),
    ],
    expectedReasons.map(([reason], index) => ({
      source: `Source-${index}`,
      reason,
      message: reason,
    })),
    2,
  );

  const view = composeSearchWithCoverage(state);
  assert.deepEqual(accessibilityProblems(view), []);
  const update = renderUpdate(view);

  assert.match(update.main, /Alpha: 1 exclusive, 1 shared/);
  assert.match(update.main, /Beta: 0 exclusive, 1 shared/);
  for (const [index, [raw, label]] of expectedReasons.entries()) {
    assert.ok(
      update.main.includes(`Source-${index}: ${label}`),
      `expected readable label "${label}" for "${raw}"`,
    );
    assert.doesNotMatch(update.main, new RegExp(`Source-${index}: ${raw}\\b`));
  }
});

test("omits coverage section outside completed search states and keeps those views accessible", () => {
  for (const state of [
    { state: "empty" },
    { state: "loading", text: "lint" },
    { state: "error", text: "lint", message: "failed" },
  ]) {
    assert.equal(searchSourceCoverageSection(state), null);
    assert.deepEqual(accessibilityProblems(searchView(state)), []);
  }
});
