import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  buildRecipientImportRowStatus,
  recheckRecipientImportRowStatusAction,
} from "../packages/picker/src/recipient-import-row-status.ts";
import {
  groupRecipientOmittedRevisions,
  recipientOmittedRevisionsView,
} from "../packages/picker/src/recipient-omitted-revisions.ts";

const shared = "github.com/example/shared";
const other = "github.com/example/other";
const first = "a".repeat(39) + "2";
const second = "a".repeat(39) + "1";
const long = first + "b".repeat(24);

function skill(name, path, commit, repo = shared) {
  return { kind: "skill", name, path, repo, commit };
}

const server = {
  kind: "tool",
  server: "local-checks",
  tools: ["check_links", "check_images"].map((name) => ({
    name,
    fingerprint: "sha256:" + "1".repeat(64),
  })),
};

function preview(items) {
  const belt = { format_version: 1, name: "sample", version: "1.0.0", items };
  return {
    status: "preview",
    belt,
    description: null,
    text: JSON.stringify(belt),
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

test("full pins group folders within each access reason and repository in belt order", () => {
  const input = preview([
    skill("ready", ".", second, "github.com/example/public"),
    skill("guide", "one/guide", first),
    server,
    skill("guide", "two/guide", second),
    skill("also", ".", first, other),
    skill("check", "nested/check", first),
    skill("extended", "extended", long),
    skill("uncertain", "uncertain", first),
  ]);
  let calls = 0;
  const review = buildRecipientImportRowStatus(input, {
    repoAccess() {
      calls++;
      if (calls === 1) return "readable";
      if (calls === 7) throw new Error("Access check interrupted");
      return "no-access";
    },
    serverPresent: () => false,
  });
  const before = structuredClone(review);
  const groups = groupRecipientOmittedRevisions(review);
  assert.deepEqual(groups, [
    {
      reason: "repo-no-access",
      repositories: [
        {
          repo: shared,
          revisions: [
            {
              commit: first,
              folders: [
                { itemIndex: 1, name: "guide", path: "one/guide" },
                { itemIndex: 5, name: "check", path: "nested/check" },
              ],
            },
            {
              commit: second,
              folders: [{ itemIndex: 3, name: "guide", path: "two/guide" }],
            },
            {
              commit: long,
              folders: [{ itemIndex: 6, name: "extended", path: "extended" }],
            },
          ],
        },
        {
          repo: other,
          revisions: [
            {
              commit: first,
              folders: [{ itemIndex: 4, name: "also", path: "." }],
            },
          ],
        },
      ],
    },
    {
      reason: "repo-not-checked",
      repositories: [
        {
          repo: shared,
          revisions: [
            {
              commit: first,
              folders: [{ itemIndex: 7, name: "uncertain", path: "uncertain" }],
            },
          ],
        },
      ],
    },
  ]);

  const base = recipientChoiceView(review.choiceReview);
  const view = recipientOmittedRevisionsView(review);
  const detail = view.body.find(
    (node) => node.children?.[0]?.children?.[0] === "Omitted skill revisions",
  );
  assert.ok(detail);
  assert.deepEqual(
    view.body.filter((node) => node !== detail),
    base.body,
  );
  const html = renderNodes([detail]);
  assert.match(html, /Repository access unavailable/);
  assert.match(html, /Repository access unknown/);
  assert.ok(html.includes(shared));
  const text = html.replace(/<[^>]+>/g, "");
  assert.ok(text.includes(first));
  assert.ok(text.includes(long));
  assert.match(
    text,
    new RegExp(
      first +
        ".*Item 2.*guide.*one/guide.*Item 6.*check.*nested/check.*" +
        second +
        ".*Item 4.*two/guide",
    ),
  );
  assert.doesNotMatch(html, /ready|local-checks|<form/);
  assert.deepEqual(review, before);
  assert.equal(calls, 7);
});

test("cleaned repository headings keep every omitted folder under its full commit", () => {
  const review = buildRecipientImportRowStatus(
    preview([
      skill("pending", "docs/pending", second, other + "\t"),
      skill("guide", "docs/guide", first, shared + "\u200e"),
      skill("check", "tools/check", first, shared),
    ]),
    {
      repoAccess: (repo) => (repo.startsWith(other) ? "unknown" : "no-access"),
      serverPresent: () => false,
    },
  );

  const groups = groupRecipientOmittedRevisions(review);
  assert.deepEqual(
    groups.map(({ reason, repositories }) => [
      reason,
      repositories.map(({ repo }) => repo),
    ]),
    [
      ["repo-no-access", [shared]],
      ["repo-not-checked", [other]],
    ],
  );
  const html = renderNodes(recipientOmittedRevisionsView(review).body);
  assert.doesNotMatch(html, /[\u200e\t]/);
  assert.ok(html.includes("<h4>" + shared + "</h4>"));
  assert.ok(html.includes("<h4>" + other + "</h4>"));
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.ok(
    text.includes(
      `Commit ${first} Item 2 — guide in docs/guide Item 3 — check in tools/check`,
    ),
  );
  assert.ok(text.includes(`Commit ${second} Item 1 — pending in docs/pending`));
});

test("a successful access recheck leaves only the missing server and requires a current choice", () => {
  const ready = skill("ready", ".", second, other);
  const alpha = skill("alpha", "alpha", first);
  const beta = skill("beta", "beta", second);
  const input = preview([alpha, server, ready, beta]);
  const shown = buildRecipientImportRowStatus(input, {
    repoAccess: (repo) => (repo === shared ? "unknown" : "readable"),
    serverPresent: () => false,
  });
  const view = recipientOmittedRevisionsView(shown);
  assert.deepEqual(forms(view), forms(recipientChoiceView(shown.choiceReview)));
  const [oldRest, oldCancel] = forms(view);
  assert.deepEqual(readRecipientChoice(oldRest, shown.choiceReview).items, [
    ready,
  ]);
  assert.equal(
    readRecipientChoice(oldCancel, shown.choiceReview).status,
    "cancelled",
  );
  const refreshed = recheckRecipientImportRowStatusAction(
    oldRest,
    shown,
    input,
    {
      repoAccess: () => "readable",
      serverPresent: () => false,
    },
  );
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.reason, "availability-changed");
  assert.deepEqual(refreshed.items, []);

  const current = refreshed.review;
  assert.deepEqual(groupRecipientOmittedRevisions(current), []);
  const updated = recipientOmittedRevisionsView(current);
  assert.deepEqual(updated, recipientChoiceView(current.choiceReview));
  assert.match(
    renderNodes(updated.body),
    /local-checks.*no address.*check_links.*check_images/,
  );
  const stale = readRecipientChoice(oldRest, current.choiceReview);
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  const [rest, cancel] = forms(updated);
  const cancelled = readRecipientChoice(cancel, current.choiceReview);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.deepEqual(readRecipientChoice(rest, current.choiceReview), {
    status: "continue",
    reviewId: current.choiceReview.reviewId,
    choice: "load-rest",
    items: [alpha, ready, beta],
  });
});

test("when every item is omitted only cancellation is offered", () => {
  const review = buildRecipientImportRowStatus(
    preview([server, skill("guide", ".", first)]),
    {
      repoAccess: () => "no-access",
      serverPresent() {
        throw new Error("No inventory");
      },
    },
  );
  const view = recipientOmittedRevisionsView(review);
  assert.match(
    renderNodes(view.body),
    /Local server presence could not be checked/,
  );
  const actions = forms(view);
  assert.deepEqual(
    actions.map((action) => action.choice),
    [["cancel"]],
  );
  const refused = readRecipientChoice(
    { ...actions[0], choice: ["load-rest"] },
    review.choiceReview,
  );
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("an all-available review keeps its notice, binding and load-all choice", () => {
  const input = preview([skill("guide", ".", long), server]);
  const review = buildRecipientImportRowStatus(input, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const options = { notice: "Review updated.", reviewId: "current-review" };
  const view = recipientOmittedRevisionsView(review, options);
  assert.deepEqual(view, recipientChoiceView(review.choiceReview, options));
  const [all] = forms(view);
  assert.deepEqual(readRecipientChoice(all, review.choiceReview, options), {
    status: "continue",
    reviewId: options.reviewId,
    choice: "load-all",
    items: input.belt.items,
  });
});
