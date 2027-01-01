import assert from "node:assert/strict";
import test from "node:test";
import { createPiRecipientAvailability } from "../packages/adapters/pi/src/pi-recipient-availability.ts";
import { reviewRecipientAvailability } from "../packages/picker/src/recipient-choice-screen.ts";

const tab = "\t";
const enter = "\r";
const down = "\x1b[B";
const esc = "\x1b";

function skill(folder, pin = "a") {
  return {
    kind: "skill",
    name: "check",
    repo: "github.com/example-org/checks",
    path: `skills/${folder}/check`,
    commit: pin.repeat(40),
  };
}

function server(name, pin = "1") {
  return {
    kind: "tool",
    server: name,
    tools: ["find", "read"].map((tool) => ({
      name: tool,
      fingerprint: "sha256:" + pin.repeat(64),
    })),
  };
}

function review(items, facts = {}) {
  return reviewRecipientAvailability(
    { name: "check-site", version: "1.0.0", items },
    { repoAccess: () => "readable", serverPresent: () => true, ...facts },
  );
}

function open(input) {
  const results = [];
  const screen = createPiRecipientAvailability(input, (result) =>
    results.push(result),
  );
  return {
    results,
    refresh: screen.refresh,
    text: (width = 120) => screen.render(width).join(""),
    press(...keys) {
      for (const key of keys) screen.handleInput(key);
    },
  };
}

test("all available offers only all or cancel and returns the reviewed items once", () => {
  const items = [
    skill("public"),
    { ...server("package-tools"), package: "npm:site-tools@1.2.3" },
    { ...server("web-tools"), url: "https://tools.example.org/mcp" },
  ];
  const input = review(items);
  const ui = open(input);
  assert.match(ui.text(), /Load all items/);
  assert.match(ui.text(), /Cancel import/);
  assert.doesNotMatch(ui.text(), /Load remaining/);
  assert.match(ui.text(), /separate setup/i);
  ui.press(tab, down, " ");
  assert.ok(ui.text().includes(items[1].package));
  ui.press(esc, down, " ");
  assert.ok(ui.text().includes(items[2].url));
  ui.press(esc, tab, enter);
  assert.match(ui.text(), /Confirm Load all/);
  assert.deepEqual(ui.results, []);
  ui.press(enter, enter, enter, esc);
  assert.deepEqual(ui.results, [
    { status: "continue", choice: "load-all", reviewId: input.reviewId, items },
  ]);
  assert.notEqual(
    ui.results[0].items[1].tools,
    input.availability.available[1].tools,
  );
});

test("mixed review keeps namesakes distinct, shows every reason and proposes only the remainder", () => {
  const first = skill("first");
  const second = skill("second", "b");
  const local = server("local");
  const missing = server("missing", "2");
  const unknown = server("unknown", "3");
  const kept = { ...skill("shared"), repo: "github.com/example-org/shared" };
  const input = review([first, local, second, missing, kept, unknown], {
    repoAccess: (repo) => (repo === kept.repo ? "readable" : "no-access"),
    serverPresent(name) {
      if (name === unknown.server) throw new Error("offline");
      return name === local.server;
    },
  });
  const ui = open(input);
  const list = ui.text(24);
  for (const entry of input.availability.unavailable) {
    assert.ok(list.includes(entry.message));
    for (const tool of entry.tools) assert.ok(list.includes(tool));
  }
  assert.match(list, /Load remaining items/);
  assert.match(list, /Cancel import/);
  assert.doesNotMatch(list, /Load all/);

  ui.press(tab);
  for (const item of [first, second, missing, unknown, local, kept]) {
    ui.press(" ");
    const details = ui.text(240);
    assert.match(details, /Row details/);
    if (item.kind === "skill") {
      for (const value of [item.name, item.repo, item.path, item.commit])
        assert.ok(details.includes(value), value);
    } else {
      assert.ok(details.includes(item.server));
      for (const tool of item.tools) {
        assert.ok(details.includes(tool.name));
        assert.ok(details.includes(tool.fingerprint));
      }
    }
    ui.press(esc, down);
  }
  ui.press(tab, enter, esc);
  assert.deepEqual(ui.results, []);
  ui.press(enter, enter);
  assert.deepEqual(ui.results, [
    {
      status: "continue",
      choice: "load-rest",
      reviewId: input.reviewId,
      items: [local, kept],
    },
  ]);
});

test("none available gives reasons and only cancellation, including after a failed check", () => {
  const input = review([skill("unknown"), server("missing")], {
    repoAccess: () => "unknown",
    serverPresent: () => false,
  });
  const ui = open(input);
  assert.match(ui.text(), /Repository access could not be checked/);
  assert.match(ui.text(), /missing.*no package or URL/);
  assert.doesNotMatch(ui.text(), /Load all|Load remaining/);
  assert.match(ui.text(), /Cancel import/);
  ui.press(tab, tab, enter, esc);
  assert.deepEqual(ui.results, [
    { status: "cancelled", reviewId: input.reviewId, items: [] },
  ]);
});

test("Escape and the explicit cancel action both end a mixed review without a proposal", () => {
  const input = review([skill("public"), server("missing")], {
    serverPresent: () => false,
  });
  for (const keys of [[esc], [tab, tab, down, enter]]) {
    const ui = open(input);
    ui.press(...keys);
    ui.refresh(input);
    ui.press(tab, tab, enter, enter);
    assert.deepEqual(ui.results, [
      { status: "cancelled", reviewId: input.reviewId, items: [] },
    ]);
  }
});

test("an equal-count swap discards pending confirmation and requires a fresh choice", () => {
  const items = [server("one"), server("two")];
  const first = review(items, { serverPresent: (name) => name === "one" });
  const next = review(items, { serverPresent: (name) => name === "two" });
  const ui = open(first);
  ui.press(tab, tab, enter);
  assert.match(ui.text(), /Confirm Load remaining/);
  ui.refresh(next);
  assert.doesNotMatch(ui.text(), /Confirm Load/);
  assert.match(ui.text(), /changed/i);
  assert.ok(ui.text().includes(next.availability.unavailable[0].message));
  ui.press(enter, enter);
  assert.deepEqual(ui.results, []);
  ui.press(tab, tab, enter);
  assert.deepEqual(ui.results, []);
  ui.press(enter);
  assert.deepEqual(ui.results, [
    {
      status: "continue",
      choice: "load-rest",
      reviewId: next.reviewId,
      items: [items[1]],
    },
  ]);
});

test("a refresh drops open details and old choices even if a caller reuses the review ID", () => {
  const input = review([skill("old")]);
  const ui = open(input);
  ui.press(tab, " ");
  assert.match(ui.text(), /skills\/old/);
  const next = review([server("missing")], { serverPresent: () => false });
  ui.refresh({ ...next, reviewId: input.reviewId });
  assert.doesNotMatch(
    ui.text(),
    /Row details|skills\/old|Load all|Load remaining/,
  );
  assert.match(ui.text(), /missing/);
  ui.press(enter);
  assert.deepEqual(ui.results, []);
  ui.press(esc);
  assert.equal(ui.results[0].status, "cancelled");
});

test("editing the supplied review during confirmation cannot substitute items or pins", () => {
  const items = [server("original")];
  const input = review(items);
  const ui = open(input);
  ui.press(tab, tab, enter);
  input.availability.available[0].tools[0].fingerprint =
    "sha256:" + "9".repeat(64);
  input.availability.available.push(skill("extra"));
  ui.press(enter);
  assert.deepEqual(ui.results[0].items, items);
});

test("the picker rejects a missing review binding even for an offered choice", () => {
  const ui = open({ ...review([skill("public")]), reviewId: " " });
  ui.press(tab, tab, enter, enter);
  assert.deepEqual(ui.results, []);
  assert.match(ui.text(), /does not match the current availability review/);
});

test("list and detail text stay safe to display without changing the proposal", () => {
  const item = {
    ...skill("public"),
    name: "check\u202e",
    path: "skills/\ncheck",
  };
  const input = review([item]);
  const ui = open(input);
  assert.doesNotMatch(ui.text(), /[\p{Cc}\p{Cf}]/u);
  ui.press(tab, " ");
  assert.doesNotMatch(ui.text(), /[\p{Cc}\p{Cf}]/u);
  ui.press(esc, tab, enter, enter);
  assert.deepEqual(ui.results[0].items, [item]);
});

test("parallel screens respect their own offered choices even with matching counts", () => {
  const first = review([skill("one")]);
  const second = review([skill("two")]);
  second.availability.choices = ["cancel"];
  const pending = open(first);
  const restricted = open(second);
  pending.press(tab, tab, enter);
  assert.doesNotMatch(restricted.text(), /Load all|Load remaining/);
  restricted.press(tab, tab, enter, enter);
  assert.deepEqual(restricted.results, [
    { status: "cancelled", reviewId: second.reviewId, items: [] },
  ]);
  assert.deepEqual(pending.results, []);
  pending.press(enter);
  assert.deepEqual(pending.results[0].items, first.availability.available);
});
