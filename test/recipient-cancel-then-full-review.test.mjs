import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientOmissionSummary } from "../packages/picker/src/recipient-omission-summary.ts";

const team = "github.com/example-org/team-skills";
const shared = "github.com/example-org/shared-skills";

function skill(name, repo, commit) {
  return { kind: "skill", name, repo, path: `skills/${name}`, commit };
}

const original = {
  format_version: 1,
  name: "release-review",
  version: "1.2.0",
  items: [
    skill("verify-build", team, "c".repeat(40)),
    {
      kind: "tool",
      server: "local-reports",
      tools: [
        { name: "write_report", fingerprint: `sha256:${"2".repeat(64)}` },
        { name: "read_report", fingerprint: `sha256:${"1".repeat(64)}` },
      ],
    },
    skill("audit-links", team, "a".repeat(64)),
    skill("read-guide", shared, "d".repeat(40)),
    skill("check-release", team, "b".repeat(40)),
  ],
};

const partialFacts = {
  repoAccess: (repo) => (repo === shared ? "readable" : "no-access"),
  serverPresent: () => false,
};

// Choose by the visible button and submit the fields from that same form.
function choiceForms(view) {
  const forms = {};
  for (const form of view.body.filter((node) => node.tag === "form")) {
    const button = form.children.find((node) => node.tag === "button");
    assert.equal(button.attrs.type, "submit");
    const values = {};
    for (const { tag, attrs } of form.children) {
      if (tag === "input" && !attrs.disabled) {
        (values[attrs.name] ??= []).push(attrs.value);
      }
    }
    forms[button.children.join("")] = values;
  }
  return forms;
}

function checkPartialReview(review) {
  const [build, reports, links, guide, release] = original.items;
  const { available, unavailable, choices } = review.availability;
  assert.deepEqual(choices, ["load-rest", "cancel"]);
  assert.deepEqual(available, [guide]);
  assert.deepEqual(
    unavailable.map(({ item }) => item),
    [build, reports, links, release],
  );
  assert.deepEqual(
    unavailable.map(({ reason }) => reason),
    [
      "repo-no-access",
      "server-without-address",
      "repo-no-access",
      "repo-no-access",
    ],
  );

  const view = recipientChoiceView(review);
  const section = view.body.find((node) => node.tag === "section");
  const rows = section.children.find((node) => node.tag === "ul").children;
  assert.equal(rows.length, unavailable.length);
  for (const [index, entry] of unavailable.entries()) {
    const { item, label, tools, message } = entry;
    const row = renderNodes([rows[index]]);
    assert.ok(row.includes(`<strong>${label}</strong>`), label);
    assert.ok(row.includes(message), message);
    if (item.kind === "skill") {
      assert.equal(label, item.name);
      assert.match(row, /Repository not accessible/);
      assert.match(message, /Repository access is unavailable/);
      for (const value of [item.repo, item.path, item.commit]) {
        assert.ok(row.includes(value), value);
      }
    } else {
      assert.equal(label, reports.server);
      assert.deepEqual(tools, ["write_report", "read_report"]);
      assert.match(row, /Local server not present and has no address/);
      assert.match(message, /not present and has no package or URL address/);
      for (const tool of tools)
        assert.ok(row.includes(`<li>${tool}</li>`), tool);
    }
  }
  const forms = choiceForms(view);
  assert.deepEqual(Object.keys(forms), [
    "Load remaining items",
    "Cancel import",
  ]);
  assert.ok(renderPage(view).includes(`<strong>${guide.name}</strong>`));
  return forms;
}

test("cancelling a partial import preserves the belt for a fresh full review", () => {
  const parsed = readBelt(JSON.stringify(original), "local");
  assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
  const { belt } = parsed;
  assert.deepEqual(belt, original);

  const partial = reviewRecipientAvailability(belt, partialFacts);
  const beforeCancel = structuredClone(partial);
  const forms = checkPartialReview(partial);
  const cancelled = readRecipientChoice(forms["Cancel import"], partial);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.match(
    renderPage(cancelled.view),
    /Import cancelled\. No items were loaded\./,
  );
  assert.equal(recipientOmissionSummary(partial, cancelled), null);
  assert.deepEqual(partial, beforeCancel);
  assert.deepEqual(belt, original);

  const full = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      [shared, team].includes(repo) ? "readable" : "unknown",
    serverPresent: (server) => server === "local-reports",
  });
  assert.notEqual(full.reviewId, partial.reviewId);
  assert.deepEqual(full.availability, {
    available: original.items,
    unavailable: [],
    choices: ["load-all", "cancel"],
  });
  const view = recipientChoiceView(full);
  const fullForms = choiceForms(view);
  assert.deepEqual(Object.keys(fullForms), ["Load all items", "Cancel import"]);
  const html = renderPage(view);
  assert.match(html, /All items are available/);
  assert.deepEqual(
    Array.from(
      html.matchAll(/<strong>([^<]+)<\/strong>/g),
      (match) => match[1],
    ),
    original.items.map((item) => item.name ?? item.server),
  );
  assert.match(html, /write_report.*read_report/s);
  assert.doesNotMatch(
    html,
    /Repository not accessible|Local server not present/,
  );
  for (const { message } of beforeCancel.availability.unavailable) {
    assert.ok(!html.includes(message));
  }

  const stale = readRecipientChoice(forms["Load remaining items"], full);
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  const all = readRecipientChoice(fullForms["Load all items"], full);
  assert.deepEqual(all, {
    status: "continue",
    reviewId: full.reviewId,
    choice: "load-all",
    items: original.items,
  });
  assert.equal(recipientOmissionSummary(full, all), null);
  assert.deepEqual(belt, original);
  assert.deepEqual(partial, beforeCancel);

  // A separate decision under the original facts still excludes the same items.
  const comparison = reviewRecipientAvailability(belt, partialFacts);
  const comparisonForms = checkPartialReview(comparison);
  const rest = readRecipientChoice(
    comparisonForms["Load remaining items"],
    comparison,
  );
  assert.deepEqual(rest, {
    status: "continue",
    reviewId: comparison.reviewId,
    choice: "load-rest",
    items: [original.items[3]],
  });
  assert.deepEqual(comparison.availability, beforeCancel.availability);
  assert.equal(
    recipientOmissionSummary(comparison, rest),
    [
      "Left out 3 skills and 2 tools.",
      "Skills:",
      `- ${team} — skills/verify-build`,
      `- ${team} — skills/audit-links`,
      `- ${team} — skills/check-release`,
      "Servers:",
      "- local-reports — write_report, read_report — The local server “local-reports” is not present and has no package or URL address.",
    ].join("\n"),
  );
  assert.deepEqual(belt, original);
});
