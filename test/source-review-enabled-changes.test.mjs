import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewEnabledChangesView } from "../packages/picker/src/source-review-enabled-changes.ts";

const source = (id, name, enabled, connector = "skills.sh") => ({
  id,
  name,
  connector,
  baseUrl: `https://${id}.example`,
  enabled,
  saveResults: false,
});

const state = (revision, sources, waiting = [], lobehubAvailability) => ({
  list: { format: 1, revision, sources },
  waiting,
  ...(lobehubAvailability ? { lobehubAvailability } : {}),
});

const render = (input) =>
  renderNodes(sourceReviewEnabledChangesView(input).body);

test("shows simultaneous enabled changes by id when the active count stays constant", () => {
  const before = state(4, [
    source("north", "North catalog", true),
    source("south", "South catalog", false),
    source("east", "East catalog", true),
    source("west", "West catalog", false),
  ]);
  const after = state(5, [
    source("north", "North catalog", false),
    source("south", "South catalog", true),
    source("east", "East catalog", true),
    source("west", "West catalog", false),
  ]);
  const html = render({ before, after });

  assert.match(html, /2 sources are enabled in revision 5/);
  assert.match(html, /Became disabled[\s\S]*north/);
  assert.match(html, /Became enabled[\s\S]*south/);
  assert.doesNotMatch(html, /Available again/);
  assert.match(
    sourceReviewEnabledChangesView({ before, after }).announcement,
    /2 availability or enabled status changes/,
  );
});

test("a rename by itself does not look like an enabled change", () => {
  const before = state(2, [
    source("north", "Old label", true),
    source("south", "South", true),
    source("east", "East", false),
    source("west", "West", false),
  ]);
  const after = state(3, [
    source("north", "New label", true),
    source("south", "South", true),
    source("east", "East", false),
    source("west", "West", false),
  ]);
  const html = render({ before, after });

  assert.match(html, /No enabled status or availability changes/);
  assert.doesNotMatch(html, /Became disabled|Became enabled|Available again/);
});

test("keeps a pending address change separate from a removed source", () => {
  const before = state(7, [
    source("north", "North", true),
    source("south", "South", true),
    source("east", "East", false),
    source("west", "West", false),
  ]);
  const after = state(8, before.list.sources, [
    { ...source("north", "North", true), baseUrl: "https://new.example" },
  ]);
  const html = render({
    before,
    after,
    notices: [{ kind: "removed", id: "gone", message: "Source was removed." }],
  });

  assert.match(html, /Waiting proposals \(not active\)[\s\S]*north/);
  assert.match(html, /https:\/\/new\.example/);
  assert.match(html, /Removals[\s\S]*gone/);
  assert.doesNotMatch(html, /Became disabled|Became enabled/);
});

test("shows the last good active set after a failed refresh", () => {
  const lastGood = state(9, [
    source("north", "North", true),
    source("south", "South", true),
    source("east", "East", false),
    source("west", "West", false),
  ]);
  const html = render({
    before: lastGood,
    after: structuredClone(lastGood),
    notices: [
      {
        kind: "update-failed",
        message:
          "The source update could not be loaded; the last good list is in use.",
      },
    ],
  });

  assert.match(
    html,
    /Current active set after refresh: 2 sources are enabled in revision 9/,
  );
  assert.match(html, /Refresh failed; current active set retained/);
  assert.match(html, /The source update could not be loaded/);
});

test("reports remote availability recovery separately when local opt in keeps it disabled", () => {
  const before = state(
    3,
    [
      source("north", "North", true),
      source("south", "South", true),
      source("market", "Market", false, "lobehub"),
      source("west", "West", false),
    ],
    [],
    { market: false },
  );
  const after = state(4, before.list.sources, [], { market: true });
  const html = render({ before, after });

  assert.match(
    html,
    /Available again[\s\S]*market[\s\S]*still disabled locally/,
  );
  assert.match(html, /2 sources are enabled/);
  assert.doesNotMatch(html, /Became disabled|Became enabled/);
});
