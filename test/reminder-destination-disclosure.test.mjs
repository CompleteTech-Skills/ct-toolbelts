import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  mayShowReminder,
  readReminderAnswer,
  repoPage,
  starReminderView,
} from "../packages/picker/src/star-reminder-view.ts";

const showMoment = {
  agentWorking: false,
  presence: "present",
  turnedOff: false,
};

const sharedText = "If this helped, consider starring the repository.";

function findElements(nodes, tag) {
  const found = [];
  for (const node of nodes) {
    if (typeof node === "object" && node !== null) {
      if (node.tag === tag) found.push(node);
      found.push(...findElements(node.children, tag));
    }
  }
  return found;
}

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

test("identical reminder text for different authors discloses distinct owner/name destinations", () => {
  const first = { id: "msg-a", text: sharedText, repo: "alice/tool-alpha" };
  const second = { id: "msg-b", text: sharedText, repo: "bob/tool-beta" };

  const firstView = starReminderView(first);
  const secondView = starReminderView(second);

  const firstHtml = renderNodes(firstView.body);
  const secondHtml = renderNodes(secondView.body);

  assert.notEqual(firstHtml, secondHtml);

  for (const [message, view, html] of [
    [first, firstView, firstHtml],
    [second, secondView, secondHtml],
  ]) {
    const links = findElements(view.body, "a");
    assert.equal(links.length, 1);
    const link = links[0];
    assert.equal(link.attrs.href, repoPage(message.repo));
    assert.ok(textContent(link).includes("Star"));
    assert.ok(textContent(link).includes(message.repo));
    const ariaLabel = String(link.attrs["aria-label"] ?? "");
    assert.ok(ariaLabel.includes("Star"));
    assert.ok(ariaLabel.includes(message.repo));
    assert.match(html, /rel="noopener noreferrer"/);
    assert.match(html, /target="_blank"/);
    assert.match(html, /opens separately/i);
  }

  assert.ok(!firstHtml.includes("bob/tool-beta"));
  assert.ok(!secondHtml.includes("alice/tool-alpha"));
});

test("project repository itself is disclosed with matching destination and accessible name", () => {
  const message = {
    id: "msg-self",
    text: sharedText,
    repo: "CompleteTech-Skills/ct-toolbelts",
  };
  const view = starReminderView(message);
  const html = renderNodes(view.body);

  assert.ok(html.includes("CompleteTech-Skills/ct-toolbelts"));
  assert.match(html, /opens separately/i);

  const [link] = findElements(view.body, "a");
  assert.equal(
    link.attrs.href,
    "https://github.com/CompleteTech-Skills/ct-toolbelts",
  );
  assert.equal(
    textContent(link),
    "Star CompleteTech-Skills/ct-toolbelts on GitHub",
  );
  assert.equal(
    link.attrs["aria-label"],
    "Star CompleteTech-Skills/ct-toolbelts on GitHub (opens in a new tab)",
  );
});

test("long repository name is displayed intact without truncation", () => {
  const longOwner = `org-${"a".repeat(35)}`;
  const longName = `repo-${"b".repeat(80)}`;
  const fullRepo = `${longOwner}/${longName}`;
  const message = {
    id: "msg-long",
    text: sharedText,
    repo: fullRepo,
  };

  const view = starReminderView(message);
  const html = renderNodes(view.body);
  const [link] = findElements(view.body, "a");

  assert.equal(link.attrs.href, `https://github.com/${fullRepo}`);
  assert.ok(html.includes(`<code>${fullRepo}</code>`));
  assert.ok(textContent(link).includes(fullRepo));
  assert.ok(String(link.attrs["aria-label"]).includes(fullRepo));
});

test("invalid targets are refused without producing markup", () => {
  const invalidRepos = [
    "",
    "only-owner",
    "a/b/c",
    "/repo",
    "owner/",
    "./repo",
    "../repo",
    "owner/.",
    "owner/..",
    "owner/repo?tab=stars",
    "owner/repo#readme",
    "owner/repo name",
    "https://github.com/owner/repo",
    "owner\\repo",
    123,
    null,
    undefined,
  ];

  for (const repo of invalidRepos) {
    const message = { id: "msg-bad", text: sharedText, repo };
    assert.throws(() => starReminderView(message), TypeError);
    assert.equal(mayShowReminder(message, showMoment), false);
  }
});

test("both dismissal forms preserve the exact message identifier and valid answer reading", () => {
  const message = {
    id: "msg-dismiss-42",
    text: sharedText,
    repo: "CompleteTech-Skills/ct-toolbelts",
  };
  const view = starReminderView(message);
  const forms = findElements(view.body, "form");
  assert.equal(forms.length, 2);

  const [notNowForm, neverForm] = forms;
  const notNowInputs = findElements(notNowForm.children, "input").map((el) => [
    el.attrs.name,
    el.attrs.value,
  ]);
  assert.deepEqual(notNowInputs, [
    ["action", "reminder-not-now"],
    ["message", "msg-dismiss-42"],
    ["answer", "not-now"],
  ]);

  const neverInputs = findElements(neverForm.children, "input").map((el) => [
    el.attrs.name,
    el.attrs.value,
  ]);
  assert.deepEqual(neverInputs, [
    ["action", "reminder-never"],
    ["message", "msg-dismiss-42"],
    ["answer", "never"],
  ]);

  assert.equal(
    readReminderAnswer(
      { message: ["msg-dismiss-42"], answer: ["not-now"] },
      message,
    ),
    "not-now",
  );
  assert.equal(
    readReminderAnswer(
      { message: ["msg-dismiss-42"], answer: ["never"] },
      message,
    ),
    "never",
  );
  assert.equal(
    readReminderAnswer(
      { message: ["msg-other"], answer: ["not-now"] },
      message,
    ),
    null,
  );
});

test("absence, unknown presence, active work, or opt-out still suppresses the reminder", () => {
  const message = {
    id: "msg-gated",
    text: sharedText,
    repo: "CompleteTech-Skills/ct-toolbelts",
  };
  assert.equal(mayShowReminder(message, showMoment), true);
  assert.equal(
    mayShowReminder(message, { ...showMoment, presence: "absent" }),
    false,
  );
  assert.equal(
    mayShowReminder(message, { ...showMoment, presence: "unknown" }),
    false,
  );
  assert.equal(
    mayShowReminder(message, { ...showMoment, agentWorking: true }),
    false,
  );
  assert.equal(
    mayShowReminder(message, { ...showMoment, turnedOff: true }),
    false,
  );
  assert.equal(mayShowReminder(null, showMoment), false);
});
