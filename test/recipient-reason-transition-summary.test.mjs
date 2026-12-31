import assert from "node:assert/strict";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientReasonTransitionSummary } from "../packages/picker/src/recipient-reason-transition-summary.ts";

function skill(name, repo, path = name) {
  return {
    kind: "skill",
    name,
    repo: `github.com/example/${repo}`,
    path: `skills/${path}`,
    commit: "a".repeat(40),
  };
}

function server(name) {
  return {
    kind: "tool",
    server: name,
    tools: [{ name: "inspect", fingerprint: `sha256:${"b".repeat(64)}` }],
  };
}

function review(items, access = {}, presence = {}) {
  return reviewRecipientAvailability(
    { name: "review", version: "1.0.0", items },
    {
      repoAccess: (repo) => access[repo.split("/").at(-1)] ?? "readable",
      serverPresent(name) {
        if (presence[name] === "unknown") throw new Error("Check unavailable");
        return presence[name] ?? true;
      },
    },
  );
}

function summaryText(view) {
  function text(node) {
    return typeof node === "string" ? node : node.children.map(text).join("");
  }
  return view.body[0].children.map(text);
}

function forms(view) {
  return view.body
    .filter((node) => node.tag === "form")
    .map((form) =>
      Object.fromEntries(
        form.children
          .filter((node) => node.tag === "input")
          .map(({ attrs }) => [attrs.name, [attrs.value]]),
      ),
    );
}

test("a two-way exchange survives equal group totals, identical skill labels and reordered rows", () => {
  const items = [
    skill("audit", "north"),
    skill("audit", "south"),
    skill("format", "north"),
    skill("publish", "south"),
    skill("keep", "public"),
    skill("unchanged", "other"),
  ];
  const previous = review(items, {
    north: "no-access",
    south: "unknown",
    other: "no-access",
  });
  const current = review(items.toReversed(), {
    north: "unknown",
    south: "no-access",
    other: "no-access",
  });
  const before = structuredClone([previous, current]);
  const result = recipientReasonTransitionSummary(previous, current);

  assert.equal(result.previousGroups.summary, result.currentGroups.summary);
  assert.deepEqual(
    result.transitions.map(({ previousReason, currentReason, items }) => [
      previousReason,
      currentReason,
      items.map(({ label, identity }) => [label, identity.repo]),
    ]),
    [
      [
        "repo-no-access",
        "repo-not-checked",
        [
          ["format", "github.com/example/north"],
          ["audit", "github.com/example/north"],
        ],
      ],
      [
        "repo-not-checked",
        "repo-no-access",
        [
          ["publish", "github.com/example/south"],
          ["audit", "github.com/example/south"],
        ],
      ],
    ],
  );
  assert.deepEqual(result.diff.returned, []);
  assert.deepEqual(result.diff.newlyUnavailable, []);
  const [, heading, north, south] = summaryText(result.view);
  assert.match(heading, /Still unavailable/);
  assert.match(
    north,
    /From “Repository not accessible” to “Repository access could not be checked”/,
  );
  assert.ok(north.includes("format (github.com/example/north/skills/format)"));
  assert.ok(north.includes("audit (github.com/example/north/skills/audit)"));
  assert.match(
    south,
    /From “Repository access could not be checked” to “Repository not accessible”/,
  );
  assert.ok(
    south.includes("publish (github.com/example/south/skills/publish)"),
  );
  assert.ok(south.includes("audit (github.com/example/south/skills/audit)"));
  assert.ok(renderPage(result.view).includes("unchanged"));
  assert.match(result.view.announcement, /4 items .*different reason/i);
  assert.deepEqual([previous, current], before);
});

test("same-named tools stay with their servers across transitions, recoveries and new omissions", () => {
  const items = ["north", "south", "east", "west"].map(server);
  const previous = review(
    items,
    {},
    { north: false, south: "unknown", east: false },
  );
  const current = review(
    items.toReversed(),
    {},
    { north: "unknown", south: false, west: false },
  );
  const { transitions, diff, view } = recipientReasonTransitionSummary(
    previous,
    current,
  );
  assert.deepEqual(
    transitions.map(({ previousReason, currentReason, items }) => [
      previousReason,
      currentReason,
      items.map(({ label, tools }) => [label, tools]),
    ]),
    [
      [
        "server-without-address",
        "server-presence-not-checked",
        [["north", ["inspect"]]],
      ],
      [
        "server-presence-not-checked",
        "server-without-address",
        [["south", ["inspect"]]],
      ],
    ],
  );
  assert.deepEqual(
    diff.returned.map((entry) => entry.label),
    ["east"],
  );
  assert.deepEqual(
    diff.newlyUnavailable.map((entry) => entry.label),
    ["west"],
  );
  const [, , north, south, recovered, east, omitted, west] = summaryText(view);
  assert.ok(north.endsWith("north (inspect)"));
  assert.ok(south.endsWith("south (inspect)"));
  assert.equal(recovered, "Available again (1)");
  assert.ok(east.startsWith("east (inspect)"));
  assert.equal(omitted, "Newly unavailable (1)");
  assert.ok(west.startsWith("west (inspect)"));

  const [rest, cancel] = forms(view);
  assert.deepEqual(forms(view), forms(recipientChoiceView(current)));
  assert.deepEqual(readRecipientChoice(rest, current).items, [items[2]]);
  const cancelled = readRecipientChoice(cancel, current);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  const stale = readRecipientChoice(
    forms(recipientChoiceView(previous))[0],
    current,
  );
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
});

test("an unchanged retry has no transitions and keeps the cancel-only review", () => {
  const items = [server("offline")];
  const previous = review(items, {}, { offline: false });
  const current = review(items, {}, { offline: false });
  const { transitions, diff, view } = recipientReasonTransitionSummary(
    previous,
    current,
  );
  assert.deepEqual(transitions, []);
  assert.equal(diff.hasChanges, false);
  assert.match(renderPage(view), /No changes/i);
  assert.deepEqual(
    forms(view).map((form) => form.choice),
    [["cancel"]],
  );
});

test("a revised explanation alone does not create a reason transition", () => {
  const previous = review([skill("audit", "north")], { north: "unknown" });
  const current = structuredClone(previous);
  current.availability.unavailable[0].message = "The check did not complete.";
  const result = recipientReasonTransitionSummary(previous, current);
  assert.equal(result.diff.changedReasons.length, 1);
  assert.deepEqual(result.transitions, []);
  assert.match(renderPage(result.view), /The check did not complete/);
});

test("the final recovery clears the groups and restores load-all and cancel", () => {
  const items = [skill("audit", "north"), server("local")];
  const previous = review(items, { north: "unknown" });
  const current = review(items);
  const { transitions, currentGroups, view } = recipientReasonTransitionSummary(
    previous,
    current,
  );
  assert.deepEqual(transitions, []);
  assert.deepEqual(currentGroups.unavailable, []);
  assert.match(
    renderPage(view),
    /Available again.*audit.*north\/skills\/audit/s,
  );
  assert.doesNotMatch(renderPage(view), /Still unavailable|Newly unavailable/);
  assert.deepEqual(
    forms(view).map((form) => form.choice),
    [["load-all"], ["cancel"]],
  );
  assert.deepEqual(readRecipientChoice(forms(view)[0], current).items, items);
});

test("different belts, revisions, pins and ambiguous identities cannot be paired", () => {
  const folder = skill("audit", "north");
  const local = server("local");
  const previous = review(
    [folder, local],
    { north: "unknown" },
    { local: false },
  );
  const current = review(
    [folder, local],
    { north: "no-access" },
    { local: "unknown" },
  );
  const before = structuredClone(previous);
  for (const other of [
    { ...current, beltName: "another" },
    { ...current, beltVersion: "2.0.0" },
    review([{ ...folder, commit: "c".repeat(40) }, local]),
    review([skill("audit", "north", "other"), local]),
    review([
      folder,
      {
        ...local,
        tools: [{ name: "inspect", fingerprint: `sha256:${"d".repeat(64)}` }],
      },
    ]),
    review([folder, server("another")]),
    review([folder, folder]),
    review([folder]),
  ]) {
    assert.throws(
      () => recipientReasonTransitionSummary(previous, other),
      RangeError,
    );
  }
  assert.deepEqual(previous, before);
});
