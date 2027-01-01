import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createPickerScorePreviewOrder } from "../packages/picker/src/picker-score-preview-order.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setup() {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Skill result",
            listingUrl: "https://skills.sh/example/skill",
            repo: "github.com/example/skill",
            path: "skill",
            scores: [],
          },
        ],
      },
    ],
    skipped: [],
  });
  const belt = {
    source: "saved",
    entry: {
      id: "belt-result",
      name: "Belt result",
      kind: { value: "belt", origin: "stated" },
      tasks: { value: [{ verb: "check", object: "things" }], origin: "stated" },
      provider: { value: "Example", origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
  const snapshot = buildSearchSelection({
    text: "check things",
    combined,
    belts: {
      matches: rankBelts(["check things"], [belt]),
      next: "offer-belt",
      message: "Found belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
  });
  const preview = (tokens, warningLabel) => ({
    score: calculateLoadScore({
      items: [{ kind: "skill", tokens, loaded: true }],
      totalContext: 1000,
    }),
    estimate: false,
    personPresent: true,
    contextBasis: warningLabel,
  });
  const resolveItems = (target) => ({
    ok: true,
    value: {
      name: target.kind === "belt" ? "Belt result" : "Skill result",
      items: [
        {
          id: target.kind === "belt" ? "belt-item" : "skill-item",
          kind: "skill",
          name: target.kind === "belt" ? "Belt item" : "Skill item",
          provider: null,
          trust: "Known",
          tokens: 10,
        },
      ],
    },
  });
  const selection = (requestId, kind) =>
    kind === "belt"
      ? {
          requestId,
          values: { action: ["view-belt"], belt: ["belt-result"] },
          snapshot,
          resolveItems,
        }
      : {
          requestId,
          values: {
            action: ["pick-items"],
            item: [snapshot.rows.find((row) => row.kind === "skill").id],
          },
          snapshot,
          resolveItems,
        };
  return { preview, selection };
}

function assertPublishedTogether(current, identity, score, label) {
  assert.equal(current.target.kind, identity === "belt" ? "belt" : "items");
  assert.deepEqual(
    current.target.kind === "belt"
      ? [current.target.id]
      : current.target.rows.map((row) => row.name),
    identity === "belt" ? ["belt-result"] : ["Skill result"],
  );
  assert.equal(
    current.beltInput.name,
    identity === "belt" ? "Belt result" : "Skill result",
  );
  assert.equal(current.beltInput.warning.score, score);
  assert.equal(current.beltInput.warning.label, label);
  const html = renderNodes(current.view.body);
  assert.ok(html.includes(current.beltInput.name));
  assert.ok(html.includes(current.beltInput.warning.score));
  assert.ok(html.includes(current.beltInput.warning.label));
}

test("slow belt then fast skill publishes only the current choice", async () => {
  const { preview, selection } = setup();
  const belt = deferred();
  const skill = deferred();
  const coordinator = createPickerScorePreviewOrder({
    previewScore: ({ target }) =>
      target.kind === "belt" ? belt.promise : skill.promise,
  });
  const first = coordinator.select(selection("same-request", "belt"));
  const second = coordinator.select(selection("same-request", "skill"));
  skill.resolve(preview(10, "free-space"));
  const current = await second;
  assertPublishedTogether(current, "items", "3", "Good");
  belt.resolve(preview(100, "total-window"));
  assert.equal(await first, null);
  assert.equal(coordinator.current(), current);
  assertPublishedTogether(coordinator.current(), "items", "3", "Good");
});

test("slow skill then fast belt publishes only the current choice", async () => {
  const { preview, selection } = setup();
  const skill = deferred();
  const belt = deferred();
  const coordinator = createPickerScorePreviewOrder({
    previewScore: ({ target }) =>
      target.kind === "belt" ? belt.promise : skill.promise,
  });
  const first = coordinator.select(selection("same-request", "skill"));
  const second = coordinator.select(selection("same-request", "belt"));
  belt.resolve(preview(100, "total-window"));
  const current = await second;
  assertPublishedTogether(current, "belt", "25.5", "Warning");
  skill.resolve(preview(10, "free-space"));
  assert.equal(await first, null);
  assertPublishedTogether(coordinator.current(), "belt", "25.5", "Warning");
});

test("clearing invalidates preview work and a repeated first row has a new identity", async () => {
  const { preview, selection } = setup();
  const pending = deferred();
  let calls = 0;
  const coordinator = createPickerScorePreviewOrder({
    previewScore: () =>
      ++calls === 1
        ? pending.promise
        : Promise.resolve(preview(10, "free-space")),
  });
  const original = coordinator.select(selection("reused", "skill"));
  coordinator.clear();
  assert.equal(coordinator.current(), null);
  const repeated = await coordinator.select(selection("reused", "skill"));
  assertPublishedTogether(repeated, "items", "3", "Good");
  pending.reject(new Error("superseded failure"));
  assert.equal(await original, null);
  assert.equal(coordinator.current(), repeated);
});

test("current preview errors are reported while superseded errors are suppressed", async () => {
  const { selection } = setup();
  const slow = deferred();
  const coordinator = createPickerScorePreviewOrder({
    previewScore: ({ target }) =>
      target.kind === "belt"
        ? slow.promise
        : Promise.reject(new Error("current failure")),
  });
  const older = coordinator.select(selection("duplicate", "belt"));
  const latest = await coordinator.select(selection("duplicate", "skill"));
  assert.deepEqual(latest, {
    ok: false,
    message: "Could not calculate load score preview.",
  });
  slow.reject(new Error("old failure"));
  assert.equal(await older, null);
  assert.deepEqual(coordinator.current(), latest);
});
