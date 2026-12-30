import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptSource,
  applySourceUpdate,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceUpdateEffectiveDestinationsView } from "../packages/picker/src/source-update-effective-destinations.ts";

const source = (id, name, baseUrl, overrides = {}) => ({
  id,
  name,
  connector: "skillsmp",
  baseUrl,
  enabled: true,
  saveResults: false,
  ...overrides,
});

test("shows the effective list across an unanswered update, offline fallback, and review", async () => {
  const initial = {
    list: {
      format: 1,
      revision: 1,
      sources: [
        source("steady", "Shared name", "https://steady.example"),
        source("changing", "Shared name", "https://old.example"),
        source("removed", "Removed site", "https://removed.example"),
        source("disabled", "Disabled site", "https://disabled.example", {
          enabled: false,
        }),
      ],
    },
    waiting: [],
  };
  const update = {
    format: 1,
    revision: 2,
    sources: [
      source("steady", "Shared name", "https://steady.example"),
      source("changing", "Shared name", "https://new.example"),
      source("added", "Shared name", "https://added.example"),
      source("disabled", "Disabled site", "https://disabled.example", {
        enabled: false,
      }),
    ],
  };
  const result = applySourceUpdate(initial, update);
  assert.deepEqual(
    result.state.list.sources.map((entry) => entry.id),
    ["steady", "changing", "disabled"],
  );

  const saved = JSON.stringify(result.state);
  const fallback = await loadSources({
    readSaved: async () => saved,
    save: async () => {},
    fetchText: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(fallback.state.list.revision, 2);
  assert.equal(fallback.state.waiting.length, 2);

  const pendingView = sourceUpdateEffectiveDestinationsView(fallback.state);
  const pendingText = renderNodes(pendingView.body);
  assert.equal(pendingView.title, "Effective source destinations");
  assert.match(pendingText, /Active search destinations/);
  assert.match(pendingText, /https:\/\/steady\.example/);
  assert.match(pendingText, /https:\/\/old\.example/);
  assert.doesNotMatch(pendingText, /https:\/\/removed\.example/);
  assert.match(pendingText, /Disabled sources/);
  assert.match(pendingText, /https:\/\/disabled\.example/);
  assert.match(pendingText, /Proposed replacements/);
  assert.match(pendingText, /changing/);
  assert.match(pendingText, /https:\/\/new\.example/);
  assert.match(pendingText, /Proposed additions/);
  assert.match(pendingText, /added/);
  assert.match(pendingText, /https:\/\/added\.example/);
  assert.match(
    pendingView.announcement,
    /2 active, 1 disabled, 1 proposed replacements, 1 proposed additions/,
  );
  assert.match(pendingView.announcement, /not active until approved/);

  const reviewed = acceptSource(
    acceptSource(fallback.state, "changing"),
    "added",
  );
  const reviewedView = sourceUpdateEffectiveDestinationsView(reviewed);
  const reviewedText = renderNodes(reviewedView.body);
  assert.match(reviewedText, /https:\/\/new\.example/);
  assert.match(reviewedText, /https:\/\/added\.example/);
  assert.doesNotMatch(reviewedText, /https:\/\/old\.example/);
  assert.doesNotMatch(reviewedText, /Proposed replacements/);
  assert.doesNotMatch(reviewedText, /Proposed additions/);
  assert.match(
    reviewedView.announcement,
    /3 active, 1 disabled, 0 proposed replacements, 0 proposed additions/,
  );
});
