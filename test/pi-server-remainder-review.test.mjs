import assert from "node:assert/strict";
import test from "node:test";
import { createPiServerRemainderReview } from "../packages/adapters/pi/src/server-remainder-review.ts";

const fp = `sha256:${"a".repeat(64)}`;
const skill = {
  kind: "skill",
  name: "local-skill",
  repo: "github.com/example/skills",
  path: "skills/local-skill",
  commit: "0123456789abcdef0123456789abcdef01234567",
};
function server(name, origin, tools) {
  return {
    kind: "tool",
    server: name,
    ...(origin.startsWith("https:") ? { url: origin } : { package: origin }),
    tools: tools.map((tool) => ({ name: tool, fingerprint: fp })),
  };
}
function inventory() {
  return {
    format_version: 1,
    name: "synthetic",
    version: "1.0.0",
    items: [
      skill,
      server("shared-a", "npm:@example/shared@1.2.3", ["lookup", "read"]),
      server("shared-b", "npm:@example/shared@1.2.3", ["lookup"]),
      server("remote", "https://tools.example.test/mcp", ["fetch"]),
    ],
  };
}
function action(screen, id, fromRows = false) {
  const actions = screen.view().actions;
  const index = actions.findIndex((entry) => entry.id === id);
  assert.notEqual(index, -1, `missing action ${id}`);
  if (fromRows) screen.handleInput("\t");
  for (let i = 0; i < index; i++) screen.handleInput("\x1b[B");
  screen.handleInput("\r");
}
function select(screen, rowId, fromQuery = true) {
  const rows = screen.view().rows;
  const index = rows.findIndex((row) => row.id === rowId);
  assert.notEqual(index, -1);
  if (fromQuery) {
    screen.handleInput("\t");
    for (let i = 0; i < index; i++) screen.handleInput("\x1b[B");
  } else {
    screen.handleInput("\x1b[Z");
    for (let i = index; i < rows.length; i++) screen.handleInput("\x1b[A");
  }
  screen.handleInput(" ");
}

test("previews a refusal with package/version, address, affected tools, and unanswered offers", () => {
  const screen = createPiServerRemainderReview({
    belt: inventory(),
    known: [{ server: "shared-a", package: "npm:@example/shared@1.2.3" }],
  });
  select(screen, "offer:shared-b");
  action(screen, "preview-refusal", true);
  const view = screen.view();
  assert.equal(view.page, "preview");
  assert.ok(
    view.lines.some((line) => line.includes("npm:@example/shared@1.2.3")),
  );
  assert.ok(view.lines.some((line) => line.includes("lookup")));
  assert.ok(
    view.lines.some((line) => line.includes("https://tools.example.test/mcp")),
  );
  assert.ok(view.lines.some((line) => line.includes("fetch")));
  assert.ok(view.lines.some((line) => line.includes("unanswered")));
  assert.ok(view.lines.some((line) => line.includes("local-skill")));
  assert.deepEqual(
    view.preview.choices.map((choice) => choice.decision),
    ["refuse", "unanswered"],
  );
});

test("returns to inventory and compares a second refusal without merging equal tool names", () => {
  const screen = createPiServerRemainderReview({
    belt: inventory(),
    known: [],
  });
  select(screen, "offer:shared-a");
  action(screen, "preview-refusal", true);
  action(screen, "save-comparison");
  assert.equal(screen.view().page, "inventory");
  select(screen, "offer:shared-b", false);
  action(screen, "compare-refusal", true);
  const view = screen.view();
  assert.equal(view.page, "comparison");
  assert.match(view.lines.join("\n"), /shared-a.*lookup/);
  assert.match(view.lines.join("\n"), /shared-b.*lookup/);
  assert.equal(view.comparison.first.preview.excluded.length, 1);
  assert.equal(view.comparison.second.preview.excluded.length, 1);
  assert.deepEqual(
    view.comparison.second.preview.pending.map((entry) => entry.server),
    ["shared-a", "remote"],
  );
  assert.deepEqual(view.comparison.second.preview.excluded[0].tools, [
    "lookup",
  ]);
});

test("shows an empty remainder and refresh clears obsolete comparisons and selections", () => {
  const belt = {
    format_version: 1,
    name: "empty-case",
    version: "1.0.0",
    items: [server("only", "npm:@example/only@2.0.0", ["run"])],
  };
  const screen = createPiServerRemainderReview({ belt, known: [] });
  select(screen, "offer:only");
  action(screen, "preview-refusal", true);
  assert.ok(screen.view().lines.some((line) => /no belt items/i.test(line)));
  action(screen, "save-comparison");
  screen.refresh({ belt: inventory(), known: [] });
  assert.equal(screen.view().comparison, null);
  assert.ok(screen.view().rows.every((row) => !row.selected));
});
