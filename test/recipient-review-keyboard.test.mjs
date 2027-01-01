import test from "node:test";
import assert from "node:assert/strict";
import { createRecipientReviewKeyboard } from "../packages/adapters/pi/src/recipient-review-keyboard.ts";
import { reviewRecipientAvailability } from "../packages/picker/src/recipient-choice-screen.ts";

const fp = "sha256:" + "1".repeat(64);

function review(available, unavailable, choices, reviewId = "review-1") {
  return {
    beltName: "keyboard-belt",
    beltVersion: "1.0.0",
    reviewId,
    availability: { available, unavailable, choices },
  };
}

function press(screen, data) {
  screen.handleInput(data);
}

test("shows a missing local server, every affected tool and reason; load-rest emits available items only", () => {
  const skill = {
    kind: "skill",
    name: "open",
    repo: "github.com/org/open",
    path: "skills/open",
    commit: "a".repeat(40),
  };
  const tools = {
    kind: "tool",
    server: "local-index",
    tools: [
      { name: "find_docs", fingerprint: fp },
      { name: "read_page", fingerprint: fp },
    ],
  };
  const r = review(
    [skill],
    [
      {
        item: tools,
        label: "local-index",
        tools: ["find_docs", "read_page"],
        reason: "server-without-address",
        message: "Server local-index is missing and has no address.",
      },
    ],
    ["load-rest", "cancel"],
  );
  const intents = [];
  const screen = createRecipientReviewKeyboard(r, (intent) =>
    intents.push(intent),
  );
  const lines = screen.render(24).join("").replace(/\s+/g, " ");
  assert.match(lines, /local-index/);
  assert.match(lines, /find_docs/);
  assert.match(lines, /read_page/);
  assert.match(lines, /missing and has no address/);
  assert.match(lines, /Load remaining items/);
  assert.match(lines, /Cancel/);

  press(screen, "\t"); // rows
  press(screen, "\t"); // actions
  press(screen, "\r"); // focus starts on offered remainder choice
  assert.deepEqual(intents, []);
  press(screen, "\r");
  assert.equal(intents[0].type, "continue");
  assert.equal(intents[0].choice, "load-rest");
  assert.deepEqual(intents[0].items, [skill]);
});

test("identically named unavailable folders have distinct rows and remain inspectable", () => {
  const one = {
    kind: "skill",
    name: "same",
    repo: "github.com/org/one",
    path: "skills/same",
    commit: "a".repeat(40),
  };
  const two = {
    kind: "skill",
    name: "same",
    repo: "github.com/org/two",
    path: "skills/same",
    commit: "b".repeat(40),
  };
  const r = review(
    [],
    [
      {
        item: one,
        label: "same",
        tools: [],
        reason: "repo-no-access",
        message: "No access to github.com/org/one.",
      },
      {
        item: two,
        label: "same",
        tools: [],
        reason: "repo-not-checked",
        message: "Could not check github.com/org/two.",
      },
    ],
    ["cancel"],
  );
  const screen = createRecipientReviewKeyboard(r, () => {});
  const snapshot = screen.snapshot();
  assert.notEqual(snapshot.rows[0].id, snapshot.rows[1].id);
  const lines = screen.render(18).join("").replace(/\s+/g, " ");
  assert.match(lines, /No access to github.com\/org\/one/);
  assert.match(lines, /Could not check github.com\/org\/two/);
  assert.match(lines, /Cancel/);
});

test("shows which same-name folders are omitted and which remain before confirmation", () => {
  const frontend = {
    kind: "skill",
    name: "lint-check",
    repo: "github.com/org/private",
    path: "skills/frontend/lint-check",
    commit: "1".repeat(40),
  };
  const backend = {
    ...frontend,
    path: "skills/backend/lint-check",
    commit: "2".repeat(40),
  };
  const remaining = {
    ...frontend,
    repo: "github.com/org/open",
    path: "skills/shared/lint-check",
    commit: "3".repeat(40),
  };
  const r = reviewRecipientAvailability(
    { name: "checks", version: "1.0.0", items: [frontend, backend, remaining] },
    {
      repoAccess: (repo) =>
        repo === remaining.repo ? "readable" : "no-access",
      serverPresent: () => false,
    },
  );
  const intents = [];
  const screen = createRecipientReviewKeyboard(r, (intent) =>
    intents.push(intent),
  );
  const { rows } = screen.snapshot();
  const rendered = screen.render(18).join("");
  assert.notEqual(rows[0].text, rows[1].text);
  for (const [index, skill] of [frontend, backend, remaining].entries()) {
    const { text, detail } = rows[index];
    assert.ok(text.includes(skill.name));
    assert.ok(detail.includes(skill.repo));
    assert.ok(detail.includes(skill.path));
    assert.ok(detail.includes(skill.commit));
    assert.ok(rendered.includes(detail));
  }
  for (const entry of r.availability.unavailable) {
    assert.ok(rendered.includes(entry.message));
  }

  for (const key of ["\t", "\t", "\r"]) press(screen, key);
  assert.deepEqual(intents, []);
  press(screen, "\r");
  assert.deepEqual(intents, [
    {
      type: "continue",
      reviewId: r.reviewId,
      choice: "load-rest",
      items: [remaining],
    },
  ]);
});

test("cleans skill identity even when the reason omits the repository", () => {
  const item = {
    kind: "skill",
    name: "lint",
    repo: "github.com/org/checks\u202e",
    path: "\u001b[32mskills/lint\u001b[0m",
    commit: "a".repeat(40) + "\n",
  };
  const r = review(
    [],
    [
      {
        item,
        label: item.name,
        tools: [],
        reason: "repo-not-checked",
        message: "Could not check access.",
      },
    ],
    ["cancel"],
  );
  const screen = createRecipientReviewKeyboard(r, () => {});
  const { detail } = screen.snapshot().rows[0];
  assert.ok(detail.includes("github.com/org/checks"));
  assert.ok(detail.includes("skills/lint"));
  assert.ok(detail.includes("a".repeat(40)));
  assert.doesNotMatch(detail, /[\p{Cc}\p{Cf}]/u);
});

test("a completely unavailable belt offers cancellation only", () => {
  const r = review(
    [],
    [
      {
        item: {
          kind: "skill",
          name: "private",
          repo: "github.com/org/private",
          path: "skills/private",
          commit: "a".repeat(40),
        },
        label: "private",
        tools: [],
        reason: "repo-no-access",
        message: "Repository cannot be accessed.",
      },
    ],
    ["cancel"],
  );
  const intents = [];
  const screen = createRecipientReviewKeyboard(r, (intent) =>
    intents.push(intent),
  );
  const lines = screen.render(80).join("\n");
  assert.match(lines, /Cancel/);
  assert.doesNotMatch(lines, /Load all|Load remaining/);
  press(screen, "\t");
  press(screen, "\t");
  press(screen, "\r");
  assert.deepEqual(intents, [{ type: "cancel", reviewId: "review-1" }]);
});

test("review refresh replaces rows, clears pending confirmation, and requires a new current review choice", () => {
  const oldItem = {
    kind: "skill",
    name: "alpha",
    repo: "github.com/org/alpha",
    path: "skills/alpha",
    commit: "a".repeat(40),
  };
  const nextItem = {
    kind: "skill",
    name: "beta",
    repo: "github.com/org/beta",
    path: "skills/beta",
    commit: "b".repeat(40),
  };
  const first = review([oldItem], [], ["load-all", "cancel"], "old-id");
  const next = review(
    [nextItem],
    [
      {
        item: oldItem,
        label: "alpha",
        tools: [],
        reason: "repo-no-access",
        message: "No access now.",
      },
    ],
    ["load-rest", "cancel"],
    "new-id",
  );
  const intents = [];
  const screen = createRecipientReviewKeyboard(first, (intent) =>
    intents.push(intent),
  );
  press(screen, "\t");
  press(screen, "\t");
  press(screen, "\r"); // pending load-all confirmation
  screen.refresh(next);
  assert.match(screen.render(80).join("\n"), /beta/);
  assert.doesNotMatch(screen.render(80).join("\n"), /Confirm Load all/);
  press(screen, "\r"); // a new confirmation is required for the refreshed review
  assert.deepEqual(intents, []);
  press(screen, "\r");
  // Explicit confirmation uses the new review ID and only its available items.
  assert.equal(intents.length, 1);
  assert.equal(intents[0].reviewId, "new-id");
  assert.equal(intents[0].choice, "load-rest");
  assert.deepEqual(intents[0].items, [nextItem]);
});

test("navigation and row toggles alone cannot continue; Escape always cancels", () => {
  const item = {
    kind: "skill",
    name: "available",
    repo: "github.com/org/open",
    path: "skills/open",
    commit: "a".repeat(40),
  };
  const r = review([item], [], ["load-all", "cancel"]);
  const intents = [];
  const screen = createRecipientReviewKeyboard(r, (intent) =>
    intents.push(intent),
  );
  for (const key of ["\t", "\u001b[B", " ", "\t", "\u001b[B", "\u001b[Z"])
    press(screen, key);
  assert.deepEqual(intents, []);
  press(screen, "\u001b");
  assert.deepEqual(intents, [{ type: "cancel", reviewId: "review-1" }]);
});
