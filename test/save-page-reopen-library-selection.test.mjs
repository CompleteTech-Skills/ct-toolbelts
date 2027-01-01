import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import { createSaveQuestionPageLifecycle } from "../packages/picker/src/save-question-page-lifecycle.ts";

const now = () => new Date("2026-12-30T12:00:00Z");
const editedName = "review-site-layout";

function skill(name, digit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: digit.repeat(40),
  };
}

const copy = skill("check-copy", "a");
const layout = skill("check-layout", "b");
const server = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
};
const images = {
  name: "check_images",
  fingerprint: `sha256:${"1".repeat(64)}`,
};
const links = { name: "check_links", fingerprint: `sha256:${"2".repeat(64)}` };
const styles = {
  name: "check_styles",
  fingerprint: `sha256:${"3".repeat(64)}`,
};

const candidates = [
  ...[copy, layout].map((item) => ({
    ref: { kind: "skill", id: item.name },
    item,
  })),
  ...[images, links, styles].map((tool) => ({
    ref: { kind: "tool", id: tool.name },
    item: { ...server, tools: [tool] },
  })),
];

async function completedRound(root) {
  const files = nodeEventFiles();
  // The temporary event directory needs no POSIX mode check on Windows.
  if (process.platform === "win32")
    files.mkdir = (path) => mkdir(path, { recursive: true });
  const events = await openSessionEvents({
    root: join(root, "events"),
    sessionId: "site-review",
    files,
    now,
  });
  for (const { ref } of candidates) {
    await events.record({ type: "load", cause: "user", item: ref });
    if ([copy.name, images.name, links.name].includes(ref.id)) {
      await events.record({ type: "use", item: ref });
    }
  }
  await events.record({ type: "round-end" });
  return events;
}

async function editForm(page) {
  const html = await page.page();
  const form = html.match(/<form\b[^>]*>(.*?)<\/form>/s)?.[1];
  assert.ok(form, "expected a pending save form");
  assert.doesNotMatch(form, /<(?:input|button)\b[^>]*\sdisabled\b/);
  const controls = Array.from(
    form.matchAll(/<(?:input|button)\b([^>]*)>([^<]*)/g),
    ([, attrs, label]) => ({
      name: attrs.match(/\sname="([^"]+)"/)?.[1],
      type: attrs.match(/\stype="([^"]+)"/)?.[1],
      value: attrs.match(/\svalue="([^"]+)"/)?.[1],
      checked: /\schecked\b/.test(attrs),
      label: label.trim(),
    }),
  );
  const action = controls.find(
    (c) => c.type === "hidden" && c.name === "action",
  )?.value;
  const name = controls.find(
    (c) => c.type === "text" && c.name === "name",
  )?.value;
  assert.equal(action, SAVE_QUESTION_ACTION);
  assert.equal(name, "review-site");

  const boxes = controls.filter(
    (c) => c.type === "checkbox" && c.name === "selected",
  );
  assert.deepEqual(
    boxes.map(({ label, value, checked }) => [label, value, checked]),
    [
      ["check-copy", "0", true],
      ["check-layout", "1", false],
      ["site-tools/check_images", "2", true],
      ["site-tools/check_links", "3", true],
      ["site-tools/check_styles", "4", false],
    ],
  );
  const buttons = controls.filter(
    (c) => c.type === "submit" && c.name === "choice",
  );
  assert.deepEqual(
    buttons.map(({ label, value }) => [label, value]),
    [
      ["Save", "save"],
      ["Not now", "not-now"],
      ["Don’t ask in this project", "never-in-project"],
    ],
  );

  // Swap skills, drop images, keep links checked and add styles.
  const toggle = [
    "check-copy",
    "check-layout",
    "site-tools/check_images",
    "site-tools/check_styles",
  ];
  for (const box of boxes) {
    if (toggle.includes(box.label)) box.checked = !box.checked;
  }
  return (label) =>
    page.actions[action]({
      action: [action],
      name: [`${name}-layout`],
      selected: boxes.filter((box) => box.checked).map((box) => box.value),
      choice: [buttons.find((button) => button.label === label).value],
    });
}

async function review(t, choice, message) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "save-page-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const openLibrary = () =>
    openBeltLibrary({
      root: join(root, "library"),
      now,
      read: (text, origin) =>
        readBelt(text, origin === "imported" ? "portable" : "local"),
    });
  const library = openLibrary();
  const imported = await library.put(
    JSON.stringify({
      format_version: 1,
      name: editedName,
      version: "2.0.0",
      items: [skill("imported-review", "c")],
    }),
    "imported",
  );
  assert.equal(imported.status, "stored");
  const put = t.mock.method(library, "put");
  const page = createSaveQuestionPageLifecycle({ library });
  const coordinator = createRoundSaveCoordinator({
    project: "site-review",
    events: await completedRound(root),
    memory: openSaveMemory(nodeCacheFile(join(root, "memory.json"))),
    afterRounds: 1,
    beltItems: () => [],
    candidates: () => candidates,
    job: () => "Review site",
    async present(question, items) {
      const pending = page.present(question, items);
      const submit = await editForm(page);
      assert.equal(put.mock.callCount(), 0);
      assert.deepEqual(await openLibrary().list(), {
        entries: [imported.entry],
        unreadable: [],
      });

      if (choice === "Page closure") {
        page.close();
      } else {
        const update = await submit(choice);
        assert.match(update.main, message);
      }
      assert.match(await page.page(), message);
      // A stale Save from the dismissed form cannot change the answer.
      if (choice !== "Save") assert.match((await submit("Save")).main, message);
      return pending;
    },
    onAnswer: page.onAnswer,
  });
  const outcome = await coordinator.check();
  assert.equal(outcome.status, "presented");
  assert.equal(outcome.optedOut, choice === "Don’t ask in this project");
  assert.equal(put.mock.callCount(), choice === "Save" ? 1 : 0);

  const reopened = openLibrary();
  const { entries, unreadable } = await reopened.list();
  assert.deepEqual(unreadable, []);
  assert.deepEqual(
    entries.filter((entry) => entry.origin === "imported"),
    [imported.entry],
  );
  return entries.filter((entry) => entry.origin === "saved");
}

test("Save persists only the edited pins and groups the two selected tools after reopening", async (t) => {
  const entries = await review(t, "Save", /The belt was saved/);
  assert.equal(entries.length, 1);
  const [saved] = entries;
  assert.equal(saved.origin, "saved");
  assert.equal(saved.name, editedName);
  const parsed = readBelt(saved.text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt, {
    format_version: 1,
    name: editedName,
    version: "1.0.0",
    items: [layout, { ...server, tools: [links, styles] }],
  });
});

for (const [choice, message] of [
  ["Not now", /Nothing was saved/],
  ["Don’t ask in this project", /turned off for this project/],
  ["Page closure", /Nothing was saved/],
]) {
  test(`${choice} leaves only the imported namesake after reopening`, async (t) => {
    assert.deepEqual(await review(t, choice, message), []);
  });
}
