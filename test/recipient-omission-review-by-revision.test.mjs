import assert from "node:assert/strict";
import test from "node:test";
import { projectImportRows } from "../packages/core/src/import-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildRecipientImportRowStatus,
  recipientImportRowStatusView,
} from "../packages/picker/src/recipient-import-row-status.ts";
import {
  recipientOmissionReviewByRevisionView,
  recheckRecipientOmissionReviewByRevision,
} from "../packages/picker/src/recipient-omission-review-by-revision.ts";

const repo = "github.com/example/guides";
const other = "github.com/example/manuals";
const first = "a".repeat(39) + "2";
const second = "a".repeat(39) + "1";

function skill(path, commit, repository = repo) {
  return {
    kind: "skill",
    name: path.split("/").at(-1),
    repo: repository,
    path,
    commit,
  };
}

const server = {
  kind: "tool",
  server: "local-checks",
  tools: ["links", "images"].map((name) => ({
    name,
    fingerprint: "sha256:" + "1".repeat(64),
  })),
};

function preview(items) {
  const belt = { format_version: 1, name: "example", version: "1.0.0", items };
  return {
    status: "preview",
    belt,
    rows: projectImportRows(belt),
    text: JSON.stringify(belt),
    description: null,
  };
}

const input = preview([
  skill("docs/start", first),
  server,
  skill("docs/start", second),
  skill("docs/start", first, other),
  skill("docs/finish", first),
  skill("extra/start", first),
]);

// RecipientFacts checks each skill in belt order, including repeated repositories.
function facts(secondAccess = "no-access") {
  const access = ["no-access", secondAccess, "readable", "readable", "unknown"];
  return {
    repoAccess: () => access.shift(),
    serverPresent: () => false,
  };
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

function detail(view) {
  return view.body.find(
    (node) => node.attrs?.["aria-label"] === "Skill folders by revision",
  );
}

function sections(node) {
  return node.children.filter((child) => child.tag === "section");
}

function text(node) {
  return renderNodes([node])
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

test("each full commit shows its omitted folders, reasons and available siblings in preview order", () => {
  const review = buildRecipientImportRowStatus(input, facts());
  const before = structuredClone(review);
  const base = recipientImportRowStatusView(review);
  const view = recipientOmissionReviewByRevisionView(review);
  const summary = detail(view);
  assert.deepEqual(
    view.body.filter((node) => node !== summary),
    base.body,
  );
  assert.doesNotMatch(
    renderNodes([summary]),
    /local-checks|links|images|<form/,
  );
  assert.match(
    renderNodes(view.body),
    /links.*Local server not present and has no address.*images/,
  );

  const repositories = sections(summary);
  assert.equal(repositories.length, 2);
  assert.ok(text(repositories[0]).startsWith(repo));
  assert.ok(text(repositories[1]).startsWith(other));
  const revisions = sections(repositories[0]);
  assert.equal(revisions.length, 2);
  assert.ok(text(revisions[0]).includes(first));
  assert.match(text(revisions[0]), /2 left out, 1 available/);
  const folders = revisions[0].children.find((node) => node.tag === "ul");
  assert.deepEqual(folders.children.map(text), [
    "Row 1 — start in docs/start — Left out. Access unavailable for this pin.",
    "Row 6 — finish in docs/finish — Available",
    "Row 7 — start in extra/start — Left out. Access could not be checked for this pin.",
  ]);
  assert.ok(text(revisions[1]).includes(second));
  assert.match(
    text(revisions[1]),
    /1 left out, 0 available.*Row 4 .*docs\/start .*Left out/,
  );
  assert.ok(text(repositories[1]).includes(first));
  assert.match(
    text(repositories[1]),
    /0 left out, 1 available.*Row 5 .*docs\/start .*Available/,
  );
  assert.deepEqual(review, before);
});

test("a change at just one commit requires a fresh choice and preserves the other groups", () => {
  const shown = buildRecipientImportRowStatus(input, facts());
  const view = recipientOmissionReviewByRevisionView(shown);
  const [rest] = forms(view);
  const result = recheckRecipientOmissionReviewByRevision(
    rest,
    shown,
    input,
    facts("readable"),
  );
  assert.equal(result.status, "refreshed");
  assert.equal(result.reason, "availability-changed");
  assert.deepEqual(result.items, []);
  assert.ok(renderNodes(result.view.body).includes(result.message));
  const [original, otherRepo] = sections(detail(view));
  const [updated, unchanged] = sections(detail(result.view));
  assert.deepEqual(unchanged, otherRepo);
  assert.deepEqual(sections(updated)[0], sections(original)[0]);
  assert.match(
    text(sections(updated)[1]),
    /0 left out, 1 available.*Row 4 .*docs\/start .*Available/,
  );
  assert.doesNotMatch(text(sections(updated)[1]), /Access unavailable/);

  const [current, cancel] = forms(result.view);
  assert.deepEqual(current.choice, ["load-rest"]);
  assert.deepEqual(cancel.choice, ["cancel"]);
  let checks = 0;
  const unused = { repoAccess: () => checks++, serverPresent: () => checks++ };
  const stale = recheckRecipientOmissionReviewByRevision(
    rest,
    result.review,
    input,
    unused,
  );
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.deepEqual(detail(stale.view), detail(result.view));
  const cancelled = recheckRecipientOmissionReviewByRevision(
    cancel,
    result.review,
    input,
    unused,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.equal(checks, 0);

  const selected = recheckRecipientOmissionReviewByRevision(
    current,
    result.review,
    input,
    facts("readable"),
  );
  assert.equal(selected.status, "continue");
  assert.equal(selected.choice, "load-rest");
  assert.deepEqual(
    selected.items,
    [2, 3, 4].map((index) => input.belt.items[index]),
  );
});

test("a failed check leaves the pin unchecked and a fully unavailable belt only offers cancellation", () => {
  const single = preview([skill(".", first), server]);
  const review = buildRecipientImportRowStatus(single, {
    repoAccess() {
      throw new Error("Offline");
    },
    serverPresent: () => false,
  });
  const view = recipientOmissionReviewByRevisionView(review);
  assert.match(
    text(detail(view)),
    /1 left out, 0 available.*could not be checked/,
  );
  assert.deepEqual(
    forms(view).map((form) => form.choice),
    [["cancel"]],
  );
  const refused = recheckRecipientOmissionReviewByRevision(
    { ...forms(view)[0], choice: ["load-rest"] },
    review,
    single,
    facts(),
  );
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("without skill omissions the original review handles missing tools and all-available belts", () => {
  for (const present of [false, true]) {
    const review = buildRecipientImportRowStatus(input, {
      repoAccess: () => "readable",
      serverPresent: () => present,
    });
    assert.deepEqual(
      recipientOmissionReviewByRevisionView(review),
      recipientImportRowStatusView(review),
    );
  }
});
