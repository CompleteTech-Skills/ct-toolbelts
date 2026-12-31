import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";

const retained = (id, kind, name, tokens) => ({ id, kind, name, tokens });

const sessionItem = (id, kind, name, tokens, overrides = {}) => ({
  id,
  kind,
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

function extractListItemStrongLabels(html) {
  return [...html.matchAll(/<li><strong>([\s\S]*?)<\/strong>/g)].map(
    (match) => match[1],
  );
}

test("distinguishes equal-size colliding items without showing internal ids", () => {
  const items = [
    retained("storage-key-alpha-91", "tool", "search", 120),
    retained("storage-key-beta-42", "tool", "search", 120),
  ];

  const html = renderNodes([retainedSection(items, { supported: true })]);
  const announcement = retainedAnnouncement(items);

  assert.deepEqual(extractListItemStrongLabels(html), [
    "tool: search (1 of 2)",
    "tool: search (2 of 2)",
  ]);
  assert.equal(
    announcement,
    "Still in the conversation: tool search (1 of 2), tool search (2 of 2). These unloaded items still use context and count in the load score.",
  );
  assert.doesNotMatch(html, /storage-key-alpha-91|storage-key-beta-42/);
  assert.doesNotMatch(announcement, /storage-key-alpha-91|storage-key-beta-42/);
});

test("distinguishes differing-size colliding items in descending token order", () => {
  const items = [
    retained("internal-small", "skill", "review", 40),
    retained("internal-large", "skill", "review", 250),
  ];

  const html = renderNodes([retainedSection(items, { supported: true })]);
  const announcement = retainedAnnouncement(items);

  assert.deepEqual(extractListItemStrongLabels(html), [
    "skill: review (1 of 2)",
    "skill: review (2 of 2)",
  ]);
  assert.match(
    html,
    /skill: review \(1 of 2\)<\/strong><p>about 250 tokens \(estimate\)<\/p>/,
  );
  assert.match(
    html,
    /skill: review \(2 of 2\)<\/strong><p>about 40 tokens \(estimate\)<\/p>/,
  );
  assert.equal(
    announcement,
    "Still in the conversation: skill review (1 of 2), skill review (2 of 2). These unloaded items still use context and count in the load score.",
  );
  assert.doesNotMatch(html, /internal-small|internal-large/);
  assert.doesNotMatch(announcement, /internal-small|internal-large/);
});

test("produces identical rows and announcements when input order is reversed", () => {
  const forward = [
    retained("key-a", "tool", "lookup", 80),
    retained("key-b", "tool", "lookup", 80),
    retained("key-c", "tool", "lookup", 150),
  ];
  const reversed = [...forward].reverse();

  const forwardHtml = renderNodes([
    retainedSection(forward, { supported: true }),
  ]);
  const reversedHtml = renderNodes([
    retainedSection(reversed, { supported: true }),
  ]);
  const forwardAnnouncement = retainedAnnouncement(forward);
  const reversedAnnouncement = retainedAnnouncement(reversed);

  assert.equal(forwardHtml, reversedHtml);
  assert.equal(forwardAnnouncement, reversedAnnouncement);
  assert.deepEqual(extractListItemStrongLabels(forwardHtml), [
    "tool: lookup (1 of 3)",
    "tool: lookup (2 of 3)",
    "tool: lookup (3 of 3)",
  ]);
  assert.doesNotMatch(forwardHtml, /key-a|key-b|key-c/);
  assert.doesNotMatch(forwardAnnouncement, /key-a|key-b|key-c/);
});

test("drops disambiguation on the next snapshot when one duplicate is removed", () => {
  const firstSnapshot = [
    retained("dup-1", "tool", "lint", 60),
    retained("dup-2", "tool", "lint", 60),
    retained("unique-1", "tool", "format", 30),
  ];
  const secondSnapshot = [
    retained("dup-2", "tool", "lint", 60),
    retained("unique-1", "tool", "format", 30),
  ];

  const firstHtml = renderNodes([
    retainedSection(firstSnapshot, { supported: true }),
  ]);
  const secondHtml = renderNodes([
    retainedSection(secondSnapshot, { supported: true }),
  ]);

  assert.deepEqual(extractListItemStrongLabels(firstHtml), [
    "tool: lint (1 of 2)",
    "tool: lint (2 of 2)",
    "tool: format",
  ]);
  assert.deepEqual(extractListItemStrongLabels(secondHtml), [
    "tool: lint",
    "tool: format",
  ]);
  assert.equal(
    retainedAnnouncement(secondSnapshot),
    "Still in the conversation: tool lint, tool format. These unloaded items still use context and count in the load score.",
  );
  assert.doesNotMatch(secondHtml, /\(1 of 1\)/);
  assert.doesNotMatch(secondHtml, /dup-1|dup-2|unique-1/);
});

test("keeps unique names and same names of different kinds concise", () => {
  const items = [
    retained("id-skill", "skill", "check", 90),
    retained("id-tool", "tool", "check", 90),
    retained("id-unique", "tool", "build", 50),
  ];

  const html = renderNodes([retainedSection(items, { supported: true })]);
  const announcement = retainedAnnouncement(items);

  assert.deepEqual(extractListItemStrongLabels(html), [
    "skill: check",
    "tool: check",
    "tool: build",
  ]);
  assert.equal(
    announcement,
    "Still in the conversation: skill check, tool check, tool build. These unloaded items still use context and count in the load score.",
  );
});

test("supported new-session guidance shows one offer for colliding items and no unload controls", () => {
  const items = [
    retained("secret-1", "tool", "query", 100),
    retained("secret-2", "tool", "query", 100),
  ];

  const html = renderNodes([retainedSection(items, { supported: true })]);
  const forms = html.match(/<form\b/g) ?? [];
  const actions = html.match(/name="action" value="new-session"/g) ?? [];
  const buttons = html.match(/<button\b/g) ?? [];

  assert.equal(forms.length, 1);
  assert.equal(actions.length, 1);
  assert.equal(buttons.length, 1);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*unload/i);
  assert.doesNotMatch(html, /name="action" value="unload"/i);
});

test("manual new-session guidance shows one explanation without buttons or unload controls", () => {
  const items = [
    retained("secret-1", "skill", "deploy", 75),
    retained("secret-2", "skill", "deploy", 75),
  ];

  const html = renderNodes([
    retainedSection(items, {
      supported: false,
      reason: "This agent requires a manual restart.",
    }),
  ]);
  const reasons = html.match(/This agent requires a manual restart\./g) ?? [];
  const instructions = html.match(/Start a new session in your agent\./g) ?? [];

  assert.equal(reasons.length, 1);
  assert.equal(instructions.length, 1);
  assert.doesNotMatch(html, /<form\b/);
  assert.doesNotMatch(html, /<button\b/);
  assert.doesNotMatch(html, /name="action"/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*unload/i);
  assert.doesNotMatch(html, /name="action" value="unload"/i);
  assert.deepEqual(extractListItemStrongLabels(html), [
    "skill: deploy (1 of 2)",
    "skill: deploy (2 of 2)",
  ]);
});

test("escapes colliding hostile names in HTML while keeping plain text in announcement", () => {
  const name = `<script>alert("x")</script>`;
  const items = [
    retained("raw-key-1", "tool", name, 10),
    retained("raw-key-2", "tool", name, 10),
  ];

  const html = renderNodes([
    retainedSection(items, { supported: false, reason: "Manual only." }),
  ]);
  const announcement = retainedAnnouncement(items);

  assert.doesNotMatch(html, /<script>/);
  assert.match(
    html,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; \(1 of 2\)/,
  );
  assert.match(
    html,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; \(2 of 2\)/,
  );
  assert.equal(
    announcement,
    `Still in the conversation: tool ${name} (1 of 2), tool ${name} (2 of 2). These unloaded items still use context and count in the load score.`,
  );
  assert.doesNotMatch(html, /raw-key-1|raw-key-2/);
  assert.doesNotMatch(announcement, /raw-key-1|raw-key-2/);
});

test("preserves retention eligibility, score inputs, and ordering", () => {
  const items = [
    sessionItem("b", "tool", "same", 50),
    sessionItem("loaded", "tool", "same", 900, { loaded: true }),
    sessionItem("gone", "tool", "same", 900, { inContext: false }),
    sessionItem("code-mode", "tool", "same", 900, {
      definitionInContext: false,
    }),
    sessionItem("a", "tool", "same", 50),
    sessionItem("big", "skill", "same", 100),
  ];
  const before = structuredClone(items);

  const found = findRetained(items);
  assert.deepEqual(found, [
    { id: "big", kind: "skill", name: "same", tokens: 100 },
    { id: "a", kind: "tool", name: "same", tokens: 50 },
    { id: "b", kind: "tool", name: "same", tokens: 50 },
  ]);
  assert.deepEqual(items, before);
  assert.throws(
    () =>
      retainedSection(
        [
          retained("dup-id", "tool", "same", 10),
          retained("dup-id", "tool", "same", 10),
        ],
        { supported: true },
      ),
    RangeError,
  );
});
