import test from "node:test";
import assert from "node:assert/strict";
import { readBeltApproval } from "../packages/picker/src/belt-approval.ts";
import {
  BELT_REVIEW_NAME_FOCUS_ACTION,
  BELT_REVIEW_NAME_NEXT_ACTION,
  BELT_REVIEW_NAME_PREVIOUS_ACTION,
  createBeltReviewNameDirectory,
  deriveBeltReviewNameGroups,
  locateBeltReviewNameOccurrences,
} from "../packages/picker/src/belt-review-name-directory.ts";
import {
  PICKER_SCRIPT,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function makeItem(overrides) {
  const decision = overrides.decision ?? {
    outcome: "approval-required",
    reason: "New item needs approval",
    requiresHumanApproval: true,
  };
  return {
    id: overrides.id,
    kind: overrides.kind ?? "skill",
    name: overrides.name ?? "search",
    version: overrides.version ?? "a".repeat(40),
    provider: overrides.provider === undefined ? "Acme" : overrides.provider,
    trust: overrides.trust ?? "Verified publisher",
    flags: overrides.flags ?? [],
    decision,
    ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
  };
}

function makeRequest(items, requestId = "req-1", belt = "dev-belt") {
  return { requestId, belt, items };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("indexes equal displayed names split across providers and navigates between occurrences", () => {
  const acmeItem = makeItem({
    id: "skill-acme",
    kind: "skill",
    name: "search",
    provider: "Acme",
    version: "1".repeat(40),
    trust: "Verified",
    flags: ["network"],
    origin: {
      kind: "skill",
      repo: "github.com/acme/skills",
      path: "skills/search",
    },
  });
  const betaItem = makeItem({
    id: "skill-beta",
    kind: "skill",
    name: "search",
    provider: "Beta",
    version: "2".repeat(40),
    trust: "Community",
    flags: ["filesystem"],
    origin: {
      kind: "skill",
      repo: "github.com/beta/skills",
      path: "tools/search",
    },
  });
  const request = makeRequest([betaItem, acmeItem]);
  const directory = createBeltReviewNameDirectory(request);
  const state = directory.state();

  assert.equal(state.readOnly, true);
  assert.equal(state.groups.length, 1);
  assert.equal(state.groups[0].name, "search");
  assert.equal(state.groups[0].count, 2);
  assert.equal(state.groups[0].hasMultipleProviders, true);
  assert.deepEqual(state.groups[0].providers, ["Acme", "Beta"]);
  assert.deepEqual(state.questionIds, ["skill-acme", "skill-beta"]);
  assert.equal(state.focusedOccurrence.id, "skill-acme");
  assert.equal(
    state.focusedOccurrence.identityLabel,
    "github.com/acme/skills · skills/search",
  );

  // Move to next occurrence via keyboard navigation action.
  const nextHtml = renderNodes(
    directory.handle({
      action: [BELT_REVIEW_NAME_NEXT_ACTION],
      request: ["req-1"],
    }).body,
  );
  assert.equal(directory.state().focusedOccurrence.id, "skill-beta");
  assert.equal(directory.state().lastStatus, "selected");
  assert.match(nextHtml, /github\.com\/acme\/skills/);
  assert.match(nextHtml, /skills\/search/);
  assert.match(nextHtml, /github\.com\/beta\/skills/);
  assert.match(nextHtml, /tools\/search/);
  assert.match(nextHtml, /network/);
  assert.match(nextHtml, /filesystem/);
  assert.match(nextHtml, /Verified/);
  assert.match(nextHtml, /Community/);
  assert.match(nextHtml, /Needs approval/);

  // Move back to previous occurrence.
  directory.handle({
    action: [BELT_REVIEW_NAME_PREVIOUS_ACTION],
    request: ["req-1"],
  });
  assert.equal(directory.state().focusedOccurrence.id, "skill-acme");
});

function threeProviders(middleProvider = "Beta") {
  return createBeltReviewNameDirectory(
    makeRequest(
      ["Acme", middleProvider, "Gamma"].map((provider, index) =>
        makeItem({ id: `row-${index}`, provider }),
      ),
    ),
  );
}

test("directory actions have unique IDs alongside the complete approval form", () => {
  const directory = threeProviders();
  directory.handle({
    action: [BELT_REVIEW_NAME_NEXT_ACTION],
    request: ["req-1"],
  });
  const html = renderPage(directory.reviewView());
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const buttons = [
    ...html.matchAll(/<button\b[^>]*>(?:Focus |Previous |Next )/g),
  ];
  assert.equal(buttons.length, 5);
  for (const [button] of buttons) assert.match(button, / id="[^"]+"/);
  for (const row of directory.state().occurrences) {
    assert.ok(ids.includes(row.targetId));
  }
  assert.equal(countOccurrences(html, 'value="approve-belt"'), 1);
});

test("the picker restores keyboard focus inside the selected occurrence, even at group boundaries", async () => {
  await checkKeyboardFocus("Beta");
});

test("picker focus survives line breaks in rendered provider labels", async () => {
  await checkKeyboardFocus("Beta\r\nTools");
  await checkKeyboardFocus("Beta\nTools");
});

async function checkKeyboardFocus(middleProvider) {
  const directory = threeProviders(middleProvider);
  // Run the actual submit listener against the focusable elements in each rendered update.
  class Element {
    constructor(id) {
      this.id = id;
    }
    focus() {
      document.activeElement = this;
    }
  }
  class Form extends URLSearchParams {}
  const heading = new Element("");
  const main = {
    set innerHTML(html) {
      this.html = html;
      document.activeElement = null;
      this.controls = new Map();
      for (const [tag] of html.matchAll(/<[a-z]+\b[^>]*>/g)) {
        const id = tag.match(/ id="([^"]+)"/)?.[1];
        if (
          id &&
          (tag.startsWith("<button ") || tag.includes('tabindex="-1"'))
        ) {
          this.controls.set(id, new Element(id));
        }
      }
    },
  };
  const document = {
    addEventListener(type, listener) {
      this[type] = listener;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
    getElementById(id) {
      return id === "main" ? main : main.controls.get(id);
    },
  };
  const fetch = async (_, { body }) => {
    const values = Object.fromEntries(
      [...body].map(([name, value]) => [name, [value]]),
    );
    return { ok: true, json: () => renderUpdate(directory.handle(values)) };
  };
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, Form, Element, URLSearchParams, fetch);
  main.innerHTML = renderUpdate(directory.view()).main;

  async function activate(label, expectedProvider) {
    const form = [...main.html.matchAll(/<form\b[^>]*>(.*?)<\/form>/gs)].find(
      ([, content]) => content.includes(">" + label),
    )?.[1];
    assert.ok(form, label);
    const values = new Form();
    for (const [, name, value] of form.matchAll(
      /name="([^"]+)" value="([^"]+)"/g,
    )) {
      values.set(name, value.replaceAll("&quot;", '"'));
    }
    const id = form.match(/<button\b[^>]* id="([^"]+)"/)?.[1];
    const button = main.controls.get(id);
    assert.ok(button, label);
    button.focus();
    await document.submit({
      target: values,
      submitter: button,
      preventDefault() {},
    });
    const { focusedOccurrence, focusedTargetId } = directory.state();
    assert.equal(focusedOccurrence.provider, expectedProvider);
    const current = [...main.html.matchAll(/<li\b[^>]*>.*?<\/li>/gs)].find(
      ([row]) => row.includes('aria-current="true"'),
    )?.[0];
    assert.ok(current, "Expected a row marked as current");
    assert.ok(current.includes(`id="${focusedTargetId}"`));
    assert.notEqual(document.activeElement, heading);
    assert.ok(current.includes(`id="${document.activeElement.id}"`));
  }

  await activate("Focus skill search (2 of 3)", middleProvider);
  await activate("Next occurrence", "Gamma");
  await activate("Previous occurrence", middleProvider);
  await activate("Previous occurrence", "Acme");
  await activate("Next occurrence", middleProvider);
}

test("keeps a skill and a tool with matching displayed labels distinct with full identities", () => {
  const skillItem = makeItem({
    id: "skill-row",
    kind: "skill",
    name: "lint",
    provider: "Acme",
    version: "a".repeat(40),
    origin: {
      kind: "skill",
      repo: "github.com/acme/repo",
      path: "skills/lint",
    },
  });
  const toolItem = makeItem({
    id: "tool-row",
    kind: "tool",
    name: "lint",
    provider: "Acme",
    version: "sha256:" + "b".repeat(64),
    origin: {
      kind: "tool",
      server: "acme-lint-server",
    },
  });
  const request = makeRequest([toolItem, skillItem]);
  const groups = deriveBeltReviewNameGroups(request);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].hasMultipleKinds, true);
  assert.equal(groups[0].hasMultipleProviders, false);
  assert.deepEqual(
    groups[0].occurrences.map((occ) => [occ.kind, occ.identityLabel]),
    [
      ["skill", "github.com/acme/repo · skills/lint"],
      ["tool", "acme-lint-server · lint"],
    ],
  );

  const located = locateBeltReviewNameOccurrences(request, "lint");
  assert.equal(located.length, 2);
  assert.notEqual(located[0].key, located[1].key);
  assert.notEqual(located[0].targetId, located[1].targetId);
  assert.deepEqual(located[0].identity, {
    kind: "skill",
    repo: "github.com/acme/repo",
    path: "skills/lint",
  });
  assert.deepEqual(located[1].identity, {
    kind: "tool",
    server: "acme-lint-server",
    name: "lint",
  });
});

test("handles unknown provider and avoids colliding with a provider named 'Provider not known'", () => {
  const unknownItem = makeItem({
    id: "unknown-row",
    name: "audit",
    provider: null,
    origin: { kind: "tool", server: "mystery-server" },
    kind: "tool",
    version: "sha256:" + "c".repeat(64),
  });
  const literalNamedProvider = makeItem({
    id: "named-row",
    name: "audit",
    provider: "Provider not known",
    origin: { kind: "tool", server: "literal-server" },
    kind: "tool",
    version: "sha256:" + "d".repeat(64),
  });

  const directory = createBeltReviewNameDirectory(
    makeRequest([unknownItem, literalNamedProvider]),
  );
  const group = directory.state().groups[0];

  assert.equal(group.count, 2);
  assert.equal(group.hasMultipleProviders, true);
  // Named provider comes before unknown provider (null).
  assert.equal(group.occurrences[0].id, "named-row");
  assert.equal(group.occurrences[1].id, "unknown-row");
  assert.notEqual(
    group.occurrences[0].providerLabel,
    group.occurrences[1].providerLabel,
  );
  assert.match(group.occurrences[0].providerLabel, /named provider/);
  assert.match(group.occurrences[1].providerLabel, /unknown publisher/);
});

test("keeps previously covered items informational and retains one complete approval form", () => {
  const covered = makeItem({
    id: "covered-row",
    name: "format",
    provider: "Acme",
    trust: "Previously approved",
    flags: ["legacy-flag"],
    decision: {
      outcome: "allowed",
      reason: "Already approved",
      requiresHumanApproval: false,
    },
    origin: {
      kind: "skill",
      repo: "github.com/acme/repo",
      path: "skills/format-old",
    },
  });
  const pending = makeItem({
    id: "pending-row",
    name: "format",
    provider: "Beta",
    version: "f".repeat(40),
    trust: "New publisher",
    flags: ["exec"],
    origin: {
      kind: "skill",
      repo: "github.com/beta/repo",
      path: "skills/format-new",
    },
  });
  const blocked = makeItem({
    id: "blocked-row",
    name: "format",
    provider: "Gamma",
    decision: {
      outcome: "paused",
      reason: "Paused by publisher",
      requiresHumanApproval: true,
    },
    origin: {
      kind: "skill",
      repo: "github.com/gamma/repo",
      path: "skills/format-paused",
    },
  });

  const request = makeRequest([covered, pending, blocked]);
  const directory = createBeltReviewNameDirectory(request);
  const state = directory.state();

  assert.equal(state.occurrences.length, 3);
  assert.deepEqual(state.questionIds, ["pending-row"]);
  const statuses = Object.fromEntries(
    state.occurrences.map((occ) => [occ.id, occ.questionStatus]),
  );
  assert.deepEqual(statuses, {
    "covered-row": "covered",
    "pending-row": "needs-approval",
    "blocked-row": "blocked",
  });

  // Render combined review view: exactly one approve-belt form, zero extra questions.
  const html = renderNodes(directory.reviewView().body);
  assert.equal(countOccurrences(html, 'value="approve-belt"'), 1);
  assert.equal(countOccurrences(html, 'value="refuse-belt"'), 1);
  assert.match(html, /Already covered \(informational\)/);
  assert.match(html, /Blocked \(not asked\)/);
  assert.match(html, /Needs approval/);

  // Navigation actions never submit choices, grant permissions, or match readBeltApproval.
  const navBefore = directory.state().questionIds;
  directory.handle({
    action: [BELT_REVIEW_NAME_FOCUS_ACTION],
    request: ["req-1"],
    occurrence: [state.occurrences[1].key],
  });
  assert.deepEqual(directory.state().questionIds, navBefore);
  const approvalAttempt = readBeltApproval(
    {
      action: [BELT_REVIEW_NAME_FOCUS_ACTION],
      request: ["req-1"],
      occurrence: [state.occurrences[1].key],
    },
    request,
  );
  assert.equal(approvalAttempt.ok, false);
});

test("detects changed version and removed occurrence on refresh and rejects stale keys", () => {
  const first = makeItem({
    id: "occ-1",
    name: "deploy",
    provider: "Acme",
    version: "1".repeat(40),
    origin: {
      kind: "skill",
      repo: "github.com/acme/repo",
      path: "skills/deploy-1",
    },
  });
  const second = makeItem({
    id: "occ-2",
    name: "deploy",
    provider: "Beta",
    version: "2".repeat(40),
    origin: {
      kind: "skill",
      repo: "github.com/beta/repo",
      path: "skills/deploy-2",
    },
  });

  const directory = createBeltReviewNameDirectory(
    makeRequest([first, second], "req-1"),
  );
  const oldFirstKey = directory.state().occurrences[0].key;

  // Refresh with changed version on occ-1.
  const changedFirst = makeItem({
    id: "occ-1",
    name: "deploy",
    provider: "Acme",
    version: "3".repeat(40),
    origin: {
      kind: "skill",
      repo: "github.com/acme/repo",
      path: "skills/deploy-1",
    },
  });
  directory.refresh(makeRequest([changedFirst, second], "req-2"));
  assert.equal(directory.state().lastStatus, "stale");
  assert.equal(directory.state().focusedOccurrence.id, "occ-1");
  assert.equal(directory.state().focusedOccurrence.version, "3".repeat(40));

  // Old key from req-1 must be rejected as stale without changing focus.
  directory.handle({
    action: [BELT_REVIEW_NAME_FOCUS_ACTION],
    request: ["req-2"],
    occurrence: [oldFirstKey],
  });
  assert.equal(directory.state().lastStatus, "stale");
  assert.equal(directory.state().focusedOccurrence.version, "3".repeat(40));

  // Refresh with occ-1 removed completely; focus moves cleanly to remaining occurrence.
  directory.refresh(makeRequest([second], "req-3"));
  assert.equal(directory.state().lastStatus, "stale");
  assert.equal(directory.state().occurrences.length, 1);
  assert.equal(directory.state().focusedOccurrence.id, "occ-2");

  // Wrong request ID is ignored as stale without changing focus.
  directory.handle({
    action: [BELT_REVIEW_NAME_NEXT_ACTION],
    request: ["req-1"],
  });
  assert.equal(directory.state().lastStatus, "stale");
  assert.equal(directory.state().focusedOccurrence.id, "occ-2");

  // Refresh with all occurrences removed.
  directory.refresh(makeRequest([], "req-4"));
  assert.equal(directory.state().lastStatus, "empty");
  assert.equal(directory.state().focusedOccurrence, null);
});

test("rejects duplicate row identities and does not mutate caller-owned request items", () => {
  const duplicate = makeItem({
    id: "dup",
    origin: { kind: "skill", repo: "github.com/acme/r", path: "p" },
  });
  assert.throws(
    () => createBeltReviewNameDirectory(makeRequest([duplicate, duplicate])),
    TypeError,
  );

  const flags = ["network"];
  const item = makeItem({
    id: "owned",
    flags,
    origin: { kind: "skill", repo: "github.com/acme/r", path: "p" },
  });
  const directory = createBeltReviewNameDirectory(makeRequest([item]));
  flags.push("mutated-after-create");
  assert.deepEqual(directory.state().occurrences[0].flags, ["network"]);
});
