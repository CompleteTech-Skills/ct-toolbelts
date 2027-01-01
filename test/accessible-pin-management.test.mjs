import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

function memoryStore(initial = []) {
  const pins = initial.map((pin) => ({ ...pin }));
  return {
    async list() {
      return pins.map((pin) => ({ ...pin }));
    },
    async pin({ belt, project, madeIn, alsoIn = [] }) {
      for (const agent of [madeIn, ...alsoIn]) {
        const pin = { belt, agent, project };
        if (
          !pins.some((entry) => JSON.stringify(entry) === JSON.stringify(pin))
        ) {
          pins.push(pin);
        }
      }
      return [];
    },
    async unpin(target) {
      const index = pins.findIndex(
        (pin) =>
          pin.belt === target.belt &&
          pin.agent === target.agent &&
          pin.project === target.project,
      );
      if (index < 0) return false;
      pins.splice(index, 1);
      return true;
    },
  };
}

function decodeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function viewFromHtml(html) {
  const root = { tag: "root", attrs: {}, children: [] };
  const stack = [root];
  const tokens = html.match(/<!--[\s\S]*?-->|<[^>]*>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith("<!--") || token.startsWith("<!")) continue;
    if (token.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (!token.startsWith("<")) {
      const text = decodeHtml(token);
      if (text.trim()) stack.at(-1).children.push(text);
      continue;
    }
    const match = token.match(/^<([\w-]+)([\s\S]*?)\s*\/?>$/);
    if (!match) continue;
    const tag = match[1].toLowerCase();
    const attrs = {};
    for (const attr of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      attrs[attr[1]] = attr[2] === undefined ? true : decodeHtml(attr[2]);
    }
    const node = { tag, attrs, children: [] };
    stack.at(-1).children.push(node);
    if (!new Set(["input", "br", "hr", "meta", "link"]).has(tag)) {
      stack.push(node);
    }
  }
  const findMain = (nodes) => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag === "main") return node;
      const nested = findMain(node.children);
      if (nested) return nested;
    }
    return undefined;
  };
  const main = findMain(root.children);
  return {
    title: "Manage pinned belts",
    body: main?.children ?? [],
    announcement: null,
  };
}

function namedButtons(view) {
  const found = [];
  const visit = (nodes) => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag === "button") found.push(node);
      visit(node.children);
    }
  };
  visit(view.body);
  return found;
}

test("pin management stays accessible through save, refusal, removal, and revisit", async () => {
  const project = resolve("/temporary/pin-management-project");
  const store = memoryStore();
  const screen = createPinManagementScreen(store, {
    belt: "shared-kit",
    madeIn: "codex",
    project,
  });

  const emptyHtml = await screen.page();
  const emptyView = viewFromHtml(emptyHtml);
  assert.deepEqual(accessibilityProblems(emptyView), []);
  assert.match(emptyHtml, /No pins saved\./);
  assert.deepEqual(
    namedButtons(emptyView).map((button) => button.children.join("")),
    ["Save pin", "Cancel"],
  );

  // Native form fields are submitted as the browser would submit them.
  const projectSaved = await screen.actions["pin-save"]({ scope: ["project"] });
  assert.match(projectSaved.announcement, /Pin saved\./);
  const everySaved = await screen.actions["pin-save"]({
    scope: ["every-session"],
  });
  assert.match(everySaved.announcement, /Pin saved\./);

  const populatedHtml = await screen.page();
  const populatedView = viewFromHtml(populatedHtml);
  assert.deepEqual(accessibilityProblems(populatedView), []);
  assert.match(populatedHtml, /shared-kit — codex — this project/);
  assert.match(populatedHtml, /shared-kit — codex — every session/);
  const buttons = namedButtons(populatedView);
  assert.deepEqual(
    buttons.map(
      (button) => button.attrs["aria-label"] ?? button.children.join(""),
    ),
    [
      "Save pin",
      `Unpin shared-kit — codex — this project (${project})`,
      "Unpin shared-kit — codex — every session",
      "Cancel",
    ],
  );
  assert.ok(buttons.every((button) => button.attrs.tabindex === undefined));

  const refused = await screen.actions["pin-save"]({ scope: ["unknown"] });
  assert.match(refused.announcement, /Choose a pin scope\./);
  assert.match(refused.main, /Choose a pin scope\./);
  assert.deepEqual(await store.list(), [
    { belt: "shared-kit", agent: "codex", project },
    { belt: "shared-kit", agent: "codex", project: null },
  ]);

  const removeEveryPin = JSON.stringify(["shared-kit", "codex", null]);
  const removed = await screen.actions["pin-remove"]({ pin: [removeEveryPin] });
  assert.match(
    removed.announcement,
    /Unpinned shared-kit — codex — every session\./,
  );
  const revisitedHtml = await screen.page();
  const revisitedView = viewFromHtml(revisitedHtml);
  assert.deepEqual(accessibilityProblems(revisitedView), []);
  assert.match(revisitedHtml, /shared-kit — codex — this project/);
  assert.doesNotMatch(revisitedHtml, /shared-kit — codex — every session/);
  assert.deepEqual(await store.list(), [
    { belt: "shared-kit", agent: "codex", project },
  ]);
});
