import test from "node:test";
import assert from "node:assert/strict";
import {
  RETURN_TO_DESCRIPTION_MATCH_ACTION,
  createReturnToDescriptionMatchController,
} from "../packages/picker/src/return-to-description-match-from-score-preview.ts";
import {
  DESCRIPTION_FIND_ACTION,
  DESCRIPTION_FIND_NEXT_ACTION,
} from "../packages/picker/src/search-result-description-find.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";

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

function makeSnapshot(text, rows, skipped = [], stateKind = "results") {
  const state =
    stateKind === "offline"
      ? { state: "offline", text, rows, skipped }
      : { state: "results", text, rows, skipped };
  return {
    text,
    rows,
    skipped,
    state,
    view: { title: "Search", body: [], announcement: null },
    skillsById: new Map(),
    beltsById: new Map(),
  };
}

function makeSuppliedScorePreview(title = "Score preview") {
  return {
    title,
    announcement: "Estimated load score ready.",
    body: [
      el("h2", {}, "Estimated load score"),
      el("p", {}, "Low context use (supplied preview score: 120 tokens)."),
      el(
        "button",
        { type: "submit", name: "action", value: "load-items" },
        "Load items",
      ),
      el(
        "button",
        { type: "submit", name: "action", value: "score-items" },
        "Score items",
      ),
    ],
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

function collectActionValues(view) {
  return collectNodes(
    view.body,
    (node) =>
      (node.tag === "input" && node.attrs?.name === "action") ||
      (node.tag === "button" && node.attrs?.name === "action"),
  ).map((node) => node.attrs.value);
}

test("preserves repeated phrase occurrence across score preview and announces when that occurrence is gone", () => {
  const row = makeRow({
    id: "skill-repeat",
    name: "Multi lint",
    description:
      "First lint pass checks syntax; second lint pass checks imports.",
  });
  const sibling = makeRow({
    id: "skill-sibling",
    name: "Formatter",
    description: "Formats files cleanly.",
  });
  const controller = createReturnToDescriptionMatchController(
    makeSnapshot("lint", [row, sibling]),
  );

  // Find "lint" and move to the second occurrence in the same description.
  let out = controller.handleAction({
    action: [DESCRIPTION_FIND_ACTION],
    query: ["lint"],
  });
  assert.equal(out.status, "updated");
  assert.equal(out.state.activeMatch?.occurrenceIndex, 0);
  assert.equal(out.state.activeMatch?.occurrenceCount, 2);

  out = controller.handleAction({ action: [DESCRIPTION_FIND_NEXT_ACTION] });
  assert.equal(out.status, "updated");
  assert.equal(out.state.activeMatch?.resultId, row.id);
  assert.equal(out.state.activeMatch?.occurrenceIndex, 1);

  // Check items and open supplied score preview; load/score buttons must be stripped.
  out = controller.handleAction(
    { action: ["pick-items"], item: [row.id, sibling.id] },
    { previewView: makeSuppliedScorePreview() },
  );
  assert.equal(out.status, "preview");
  assert.equal(out.state.mode, "preview");
  const previewActions = collectActionValues(out.view);
  assert.ok(previewActions.includes(RETURN_TO_DESCRIPTION_MATCH_ACTION));
  assert.ok(!previewActions.includes("load-items"));
  assert.ok(!previewActions.includes("score-items"));

  // Return to unchanged results: query, second occurrence, and checks all return.
  out = controller.handleAction({
    action: [RETURN_TO_DESCRIPTION_MATCH_ACTION],
  });
  assert.equal(out.status, "returned");
  assert.equal(out.state.mode, "results");
  assert.equal(out.state.descriptionFind.query, "lint");
  assert.equal(out.state.activeMatch?.resultId, row.id);
  assert.equal(out.state.activeMatch?.occurrenceIndex, 1);
  assert.equal(out.state.descriptionFind.droppedMatch, false);
  assert.deepEqual(collectCheckedIds(out.view), [row.id, sibling.id]);

  // Now edit only the description so the second occurrence disappears while identity stays the same.
  const reducedDescription = makeRow({
    ...row,
    description: "Only one lint pass remains now.",
  });
  out = controller.openScorePreview(makeSuppliedScorePreview());
  assert.equal(out.status, "preview");

  out = controller.returnFromScorePreview(
    makeSnapshot("lint", [reducedDescription, sibling]),
  );
  assert.equal(out.status, "dropped");
  assert.equal(out.state.descriptionFind.query, "lint");
  assert.equal(out.state.descriptionFind.droppedMatch, true);
  assert.match(out.view.announcement ?? "", /no longer/i);
  assert.deepEqual(collectCheckedIds(out.view), [row.id, sibling.id]);
});

test("keeps duplicate names across providers distinct during preview and reorder", () => {
  const fromA = makeRow({
    id: "skill-a",
    name: "Lint helper",
    provider: "org-alpha",
    description: "Shared alpha rule check.",
  });
  const fromB = makeRow({
    id: "skill-b",
    name: "Lint helper",
    provider: "org-beta",
    description: "Shared beta rule check.",
  });
  const belt = makeRow({
    id: "belt-1",
    kind: "belt",
    name: "Quality belt",
    provider: "org-gamma",
    description: "Collection of checks.",
  });

  const controller = createReturnToDescriptionMatchController(
    makeSnapshot("helper", [fromA, fromB, belt]),
  );

  controller.handleAction({
    action: [DESCRIPTION_FIND_ACTION],
    query: ["rule check"],
  });
  let out = controller.handleAction({ action: [DESCRIPTION_FIND_NEXT_ACTION] });
  assert.equal(out.state.activeMatch?.resultId, fromB.id);
  assert.equal(out.state.activeMatch?.provider, "org-beta");

  // Save pick for org-alpha only, then preview a belt (must not replace item picks).
  controller.handleAction({ action: ["pick-items"], item: [fromA.id] });
  out = controller.handleAction(
    { action: ["view-belt"], belt: [belt.id] },
    { previewView: makeSuppliedScorePreview("Belt score preview") },
  );
  assert.equal(out.status, "preview");

  // Return with reordered results.
  out = controller.returnFromScorePreview(
    makeSnapshot("helper", [fromB, belt, fromA]),
  );
  assert.equal(out.status, "returned");
  assert.equal(out.state.activeMatch?.resultId, fromB.id);
  assert.equal(out.state.activeMatch?.resultIndex, 0);
  assert.equal(out.state.activeMatch?.provider, "org-beta");
  assert.deepEqual(collectCheckedIds(out.view), [fromA.id]);
});

test("reordered partial results keep skipped source details, match identity, and checks", () => {
  const skipped = [
    { source: "skillsmp", reason: "limit-reached", message: "Try later." },
  ];
  const first = makeRow({
    id: "s-1",
    name: "First",
    description: "Tracks schema drift cleanly.",
  });
  const second = makeRow({
    id: "s-2",
    name: "Second",
    description: "Tracks schema drift quickly.",
  });

  const controller = createReturnToDescriptionMatchController(
    makeSnapshot("drift", [first, second], skipped),
  );
  controller.handleAction({
    action: [DESCRIPTION_FIND_ACTION],
    query: ["schema drift"],
  });
  controller.handleAction({ action: [DESCRIPTION_FIND_NEXT_ACTION] });
  controller.handleAction({ action: ["pick-items"], item: [first.id] });

  controller.openScorePreview(makeSuppliedScorePreview());
  const out = controller.returnFromScorePreview(
    makeSnapshot("drift", [second, first], skipped),
  );

  assert.equal(out.status, "returned");
  assert.equal(out.state.activeMatch?.resultId, second.id);
  assert.equal(out.state.activeMatch?.resultIndex, 0);
  assert.deepEqual(collectCheckedIds(out.view), [first.id]);
  const html = renderNodes(out.view.body);
  assert.match(html, /Partial results/);
  assert.match(html, /skillsmp: Rate limit reached/);
});

test("removed active result announces missing occurrence while surviving checked sibling stays checked", () => {
  const removed = makeRow({
    id: "s-removed",
    name: "Removed skill",
    description: "Inspects token budget.",
  });
  const sibling = makeRow({
    id: "s-surviving",
    name: "Surviving sibling",
    description: "Checks links.",
  });

  const controller = createReturnToDescriptionMatchController(
    makeSnapshot("budget", [removed, sibling]),
  );
  controller.handleAction({
    action: [DESCRIPTION_FIND_ACTION],
    query: ["token budget"],
  });
  controller.handleAction({
    action: ["pick-items"],
    item: [removed.id, sibling.id],
  });

  controller.openScorePreview(makeSuppliedScorePreview());
  const out = controller.returnFromScorePreview(
    makeSnapshot("budget", [sibling]),
  );

  assert.equal(out.status, "dropped");
  assert.equal(out.state.descriptionFind.query, "token budget");
  assert.equal(out.state.descriptionFind.activeMatchIndex, null);
  assert.equal(out.state.descriptionFind.droppedMatch, true);
  assert.match(out.view.announcement ?? "", /no longer/i);
  assert.deepEqual(collectCheckedIds(out.view), [sibling.id]);
});

test("restores query, match position, and checked identities independently", () => {
  const item = makeRow({
    id: "s-independent",
    name: "Original name",
    provider: "org-one",
    description: "Contains unique marker phrase.",
  });

  const controller = createReturnToDescriptionMatchController(
    makeSnapshot("marker", [item]),
  );
  controller.handleAction({
    action: [DESCRIPTION_FIND_ACTION],
    query: ["unique marker"],
  });
  controller.handleAction({ action: ["pick-items"], item: [item.id] });

  // Provider change invalidates checked identity while description match stays intact.
  const changedProvider = makeRow({ ...item, provider: "org-two" });
  let out = controller.returnFromScorePreview(
    makeSnapshot("marker", [changedProvider]),
  );
  assert.equal(out.status, "returned");
  assert.equal(out.state.descriptionFind.query, "unique marker");
  assert.equal(out.state.activeMatch?.resultId, item.id);
  assert.deepEqual(collectCheckedIds(out.view), []);

  // Re-check, then clear picks explicitly: query and active match remain.
  controller.handleAction({ action: ["pick-items"], item: [item.id] });
  out = controller.handleAction({ action: ["pick-items"] });
  assert.equal(out.status, "updated");
  assert.equal(out.state.descriptionFind.query, "unique marker");
  assert.equal(out.state.activeMatch?.resultId, item.id);
  assert.deepEqual(collectCheckedIds(out.view), []);

  // Search query change clears checked picks while description find reconciles independently.
  controller.handleAction({ action: ["pick-items"], item: [item.id] });
  out = controller.returnFromScorePreview(
    makeSnapshot("different-search", [changedProvider]),
  );
  assert.equal(out.status, "returned");
  assert.equal(out.state.descriptionFind.query, "unique marker");
  assert.equal(out.state.activeMatch?.resultId, item.id);
  assert.deepEqual(collectCheckedIds(out.view), []);
});

test("keeps descriptions plain text and refuses invalid actions without side effects", () => {
  const unsafe = makeRow({
    id: "s-plain",
    name: "Plain check",
    description:
      'Before <script>alert("xss")</script> <img src=x onerror=alert(1)> after',
  });
  const controller = createReturnToDescriptionMatchController(
    makeSnapshot("xss", [unsafe]),
  );

  let out = controller.handleAction({
    action: [DESCRIPTION_FIND_ACTION],
    query: ['<script>alert("xss")</script>'],
  });
  assert.equal(out.status, "updated");
  assert.equal(out.state.activeMatch?.resultId, unsafe.id);

  const html = renderNodes(out.view.body);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);

  const before = controller.currentState();
  const invalid = controller.handleAction({ action: ["not-a-real-action"] });
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(controller.currentState(), before);

  const badType = controller.handleAction(null);
  assert.equal(badType.status, "invalid");
  assert.deepEqual(controller.currentState(), before);

  const badPreviewPick = controller.openScorePreview(
    makeSuppliedScorePreview(),
    [],
  );
  assert.equal(badPreviewPick.status, "invalid");
  assert.equal(controller.currentState().mode, "results");
});
