import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { recipientTaskCoverageCaveatView } from "../packages/picker/src/recipient-task-coverage-caveat.ts";

const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "0123456789abcdef0123456789abcdef01234567",
});
const tool = (server, names) => ({
  kind: "tool",
  server,
  tools: names.map((name) => ({
    name,
    fingerprint:
      "sha256:1111111111111111111111111111111111111111111111111111111111111111",
  })),
});
const facts = (repoAccess = () => "readable", serverPresent = () => true) => ({
  repoAccess,
  serverPresent,
});
const belt = (
  items,
  tasks = ["publish a reliable report", "review the data"],
) => ({
  name: "sample-belt",
  version: "1.2.3",
  tasks,
  items,
});
const viewFor = (sourceBelt, recipientFacts, choice) => {
  const availability = checkAvailability(sourceBelt.items, recipientFacts);
  const selection = chooseItems(
    availability,
    choice ??
      (availability.choices.includes("load-rest") ? "load-rest" : "load-all"),
  );
  return renderPage(
    recipientTaskCoverageCaveatView(sourceBelt, availability, selection),
  );
};

test("shows stated whole-belt tasks and preserves each omission reason for unavailable multi-tool servers and unreadable repositories", () => {
  const html = viewFor(
    belt([
      skill("private-skill", "github.com/example/private", "skills/private"),
      tool("missing-local", ["read", "write"]),
      skill("available-skill", "github.com/example/public", "skills/public"),
    ]),
    facts(
      (repo) =>
        repo === "github.com/example/private" ? "no-access" : "readable",
      () => false,
    ),
  );

  assert.match(html, /Tasks stated for the original belt/);
  assert.match(html, /publish a reliable report/);
  assert.match(html, /review the data/);
  assert.match(html, /Coverage of the original tasks is unconfirmed/);
  assert.match(html, /Tasks belong to the belt as a whole/);
  assert.ok(!html.includes("private-skill is for"));
  assert.ok(!html.includes("read is for"));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("Local server not present and has no address"));
  assert.ok(html.includes("missing-local / read"));
  assert.ok(html.includes("missing-local / write"));
  assert.ok(html.includes("available-skill"));
});

test("labels absent task metadata and keeps the original belt membership visible", () => {
  const sourceBelt = belt([
    skill("one", "github.com/example/one", "skills/one"),
    skill("missing", "github.com/example/missing", "skills/missing"),
  ]);
  delete sourceBelt.tasks;
  const html = viewFor(
    sourceBelt,
    facts((repo) => (repo.includes("missing") ? "no-access" : "readable")),
  );

  assert.match(html, /No tasks were stated in the original belt/);
  assert.match(html, /Coverage of the original tasks is unconfirmed/);
  assert.match(html, /Retained/);
  assert.match(html, /one/);
});

test("cancellation is shown as cancellation and does not label all members as omitted", () => {
  const html = viewFor(
    belt([skill("one", "github.com/example/one", "skills/one")]),
    facts(),
    "cancel",
  );

  assert.match(html, /Loading was cancelled/);
  assert.match(html, /Omitted \(0\)/);
  assert.doesNotMatch(html, /Coverage of the original tasks is unconfirmed/);
});

test("fully available belt shows tasks without an omission caveat", () => {
  const html = viewFor(
    belt([
      skill("one", "github.com/example/one", "skills/one"),
      tool("local", ["query"]),
    ]),
    facts(),
  );

  assert.match(html, /Tasks stated for the original belt/);
  assert.match(html, /Retained \(2\)/);
  assert.match(html, /Omitted \(0\)/);
  assert.doesNotMatch(html, /Coverage of the original tasks is unconfirmed/);
});
