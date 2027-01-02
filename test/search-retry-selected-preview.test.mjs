import assert from "node:assert/strict";
import test from "node:test";
import { createSearchRetrySelectedPreview } from "../packages/picker/src/search-retry-selected-preview.ts";

function listing(source, path, name = "Release audit") {
  return {
    source,
    name,
    listingUrl: `https://${source}.example.test/${path}`,
    repo: "github.com/example/audit",
    path: `skills/${path}`,
    description: `${source} description`,
    scores: [],
  };
}
function score() {
  return {
    score: {
      itemCount: 1,
      tokensUsed: 100,
      contextCapacity: 10000,
      percentUsed: 1,
      rawScore: 1,
      display: "1",
      level: "good",
    },
    estimate: false,
    personPresent: true,
  };
}
function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (predicate(node)) return node;
    const found = node.children ? findNode(node.children, predicate) : null;
    if (found) return found;
  }
  return null;
}
function isActionForm(node, name) {
  return (
    node.tag === "form" &&
    node.children?.some(
      (child) =>
        child.tag === "input" &&
        child.attrs.name === "action" &&
        child.attrs.value === name,
    )
  );
}

test("retrying a skipped source preserves exact picks, refreshes evidence and preview, and keeps namesakes distinct", async () => {
  let betaCalls = 0;
  let previewCalls = 0;
  const sources = [
    {
      source: "alpha",
      async search() {
        return {
          ok: true,
          results: [
            listing("alpha", "release-audit"),
            listing("alpha", "other-audit"),
          ],
        };
      },
    },
    {
      source: "beta",
      async search() {
        betaCalls += 1;
        return betaCalls <= 2
          ? { ok: false, kind: "offline", message: "offline" }
          : {
              ok: true,
              results: [
                listing("beta", "release-audit"),
                listing("beta", "namesake", "Release audit"),
              ],
            };
      },
    },
  ];
  const controller = createSearchRetrySelectedPreview({
    sources,
    timeLimitMs: 100,
    now: () => 0,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: "Selection",
        items:
          target.kind === "items"
            ? target.listings.map((item) => ({
                id: item.id,
                kind: "skill",
                name: item.name,
                provider: "example",
                trust: "Trust not known",
                tokens: 100,
              }))
            : [],
      },
    }),
    previewScore: () => {
      previewCalls += 1;
      return score();
    },
  });

  const initial = await controller.actions.search({ text: ["audit"] });
  assert.match(initial.main, /beta: Offline/);
  const chosenId = [...controller.currentSnapshot().skillsById.entries()].find(
    ([, item]) => item.origin?.path === "skills/release-audit",
  )[0];
  const selectResult = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: [chosenId],
  });
  assert.match(selectResult.main, /checked/);
  assert.equal(previewCalls, 1);

  const retryForm = findNode(controller.currentView().body, (node) =>
    isActionForm(node, "retry-source"),
  );
  assert.ok(retryForm);
  const hidden = Object.fromEntries(
    retryForm.children
      .filter((node) => node.tag === "input")
      .map((node) => [node.attrs.name, node.attrs.value]),
  );
  const action = {
    action: ["retry-source"],
    query: [hidden.query],
    page: [hidden.page],
    generation: [hidden.generation],
    source: [hidden.source],
  };
  const secondFailure = await controller.actions["retry-source"](action);
  assert.match(secondFailure.main, /Still skipped|Offline/);
  assert.match(secondFailure.main, /Retry beta: offline/);
  assert.deepEqual(controller.currentSnapshot().state.selectedIds, [chosenId]);
  const nextForm = findNode(controller.currentView().body, (node) =>
    isActionForm(node, "retry-source"),
  );
  const nextHidden = Object.fromEntries(
    nextForm.children
      .filter((node) => node.tag === "input")
      .map((node) => [node.attrs.name, node.attrs.value]),
  );
  const recovered = await controller.actions["retry-source"]({
    action: ["retry-source"],
    query: [nextHidden.query],
    page: [nextHidden.page],
    generation: [nextHidden.generation],
    source: [nextHidden.source],
  });
  const selectedAfterRecovery = controller.currentSnapshot().state.selectedIds;
  assert.equal(selectedAfterRecovery.length, 1);
  assert.deepEqual(
    controller
      .currentSnapshot()
      .rows.find((row) => row.id === selectedAfterRecovery[0]).sources,
    ["alpha", "beta"],
  );
  assert.match(recovered.main, /gained source information from beta/);
  assert.match(recovered.main, /Release audit/);
  assert.equal(previewCalls, 2);
  assert.equal(controller.currentSnapshot().rows.length, 3);
  assert.equal(
    controller
      .currentSnapshot()
      .rows.filter((row) => row.name === "Release audit").length,
    3,
  );

  const back = await controller.actions["retry-preview-back"]({});
  assert.match(back.main, /Selected results/);
  assert.match(back.main, /1 selected result/);
});
