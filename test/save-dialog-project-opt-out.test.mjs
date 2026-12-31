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
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

function skill(name) {
  return {
    ref: { kind: "skill", id: name },
    item: {
      kind: "skill",
      name,
      repo: "github.com/example/skills",
      path: `skills/${name}`,
      commit: "a".repeat(40),
    },
  };
}

const used = skill("check-links");
const unused = skill("inspect-images");
const original = [used, unused];
const changed = [used, skill("review-copy")];
const editedName = "image-review";

function controls(nodes) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    if (node.tag === "input" || node.tag === "button") return [node];
    return controls(node.children);
  });
}

function editForm(view, choice) {
  const fields = controls(view.body);
  const named = (name) => fields.filter(({ attrs }) => attrs.name === name);
  const [action] = named("action");
  assert.equal(action.attrs.value, SAVE_QUESTION_ACTION);
  assert.equal(named("name")[0].attrs.value, "review-site");
  const boxes = named("selected");
  assert.deepEqual(
    boxes.map(({ attrs }) => [attrs.type, attrs.value, !!attrs.checked]),
    [
      ["checkbox", "0", true],
      ["checkbox", "1", false],
    ],
  );
  const labels = {
    save: "Save",
    "not-now": "Not now",
    "never-in-project": "Don’t ask in this project",
  };
  const button = named("choice").find(({ children }) =>
    children.includes(labels[choice]),
  );
  assert.ok(button, `Missing button for ${labels[choice]}`);
  assert.equal(button.tag, "button");
  assert.equal(button.attrs.type, "submit");
  assert.equal(button.attrs.value, choice);

  // Replace the suggestion and switch from the used skill to the unused one.
  return {
    action: [action.attrs.value],
    choice: [button.attrs.value],
    name: [editedName],
    selected: [boxes[1].attrs.value],
  };
}

async function freshHistory(t, platform = process.platform) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "save-dialog-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = () => new Date("2026-12-30T12:00:00Z");
  const openLibrary = () =>
    openBeltLibrary({
      root: join(root, "library"),
      read: (text) => readBelt(text, "local"),
      now,
    });
  const library = openLibrary();
  const put = t.mock.method(library, "put");
  const files = nodeEventFiles(undefined, platform);
  if (platform === "win32") {
    // Windows cannot verify POSIX modes. Only create the temporary event
    // directory here, keeping the real event I/O and locking.
    files.mkdir = async (directory) => {
      await mkdir(directory, { recursive: true });
    };
  }
  let session = 0;

  async function check(project, candidates, choice) {
    // Each visit starts with fresh events and reopens the same memory file.
    const events = await openSessionEvents({
      root: join(root, "events"),
      sessionId: String(++session),
      files,
      now,
    });
    const items = candidates.map(({ ref }) => ref);
    for (const item of items) {
      await events.record({ type: "load", cause: "user", item });
    }
    await events.record({ type: "use", item: used.ref });
    await events.record({ type: "round-end" });
    await events.record({ type: "round-end" });

    const writesBefore = put.mock.callCount();
    let prompts = 0;
    const dialog = createRoundSaveDialog({
      library,
      prompt(view, question, eligible) {
        assert.ok(choice, "a skipped question must never open the picker");
        assert.equal(++prompts, 1, "unexpected repeat prompt");
        assert.equal(put.mock.callCount(), writesBefore);
        assert.deepEqual(eligible, items);
        assert.deepEqual(
          question.items.map(({ ref, checked }) => [ref, checked]),
          [
            [used.ref, true],
            [items[1], false],
          ],
        );
        assert.equal(question.suggestedName, "review-site");
        return editForm(view, choice);
      },
    });
    const onAnswer = t.mock.fn(dialog.onAnswer);
    const coordinator = createRoundSaveCoordinator({
      project,
      events,
      memory: openSaveMemory(nodeCacheFile(join(root, "memory.json"))),
      beltItems: () => [],
      candidates: () => candidates,
      job: () => "Review site",
      present: dialog.present,
      onAnswer,
    });

    const outcome = await coordinator.check();
    assert.equal(prompts, choice ? 1 : 0);
    assert.equal(onAnswer.mock.callCount(), choice ? 1 : 0);
    assert.equal(
      put.mock.callCount() - writesBefore,
      choice === "save" ? 1 : 0,
    );
    if (choice) {
      assert.deepEqual(outcome, {
        status: "presented",
        items,
        optedOut: choice === "never-in-project",
      });
      assert.deepEqual(
        onAnswer.mock.calls[0].arguments[1],
        choice === "save"
          ? { choice, name: editedName, selected: [items[1]] }
          : { choice },
      );
    }
    return outcome;
  }

  async function expectLibrary(expected) {
    const { entries, unreadable } = await openLibrary().list();
    assert.deepEqual(unreadable, []);
    assert.equal(put.mock.callCount(), expected.length);
    assert.deepEqual(
      entries.map(({ origin, name, text }) => {
        const parsed = readBelt(text, "local");
        assert.equal(parsed.ok, true);
        return { origin, name, items: parsed.belt.items };
      }),
      expected,
    );
  }

  return { check, expectLibrary };
}

test("Don’t ask in this project persists across item changes and leaves another project eligible", async (t) => {
  const { check, expectLibrary } = await freshHistory(t);
  await check("first", original, "never-in-project");
  await expectLibrary([]);
  assert.deepEqual(await check("first", changed), {
    status: "skipped",
    reason: "opted-out",
  });
  await check("second", changed, "not-now");
  await check("second", original, "not-now");
  assert.deepEqual(await check("first", original), {
    status: "skipped",
    reason: "opted-out",
  });
  await expectLibrary([]);
});

test("Not now suppresses only the original set and discards both edits", async (t) => {
  const { check, expectLibrary } = await freshHistory(t);
  await check("first", original, "not-now");
  await expectLibrary([]);
  assert.deepEqual(await check("first", original), {
    status: "skipped",
    reason: "already-asked",
  });
  await check("first", changed, "not-now");
  await expectLibrary([]);
});

test("Save writes the edited name and only the newly checked skill once", async (t) => {
  const { check, expectLibrary } = await freshHistory(t);
  await check("first", original, "save");
  const saved = [{ origin: "saved", name: editedName, items: [unused.item] }];
  await expectLibrary(saved);
  assert.deepEqual(await check("first", original), {
    status: "skipped",
    reason: "already-asked",
  });
  await check("first", changed, "not-now");
  await expectLibrary(saved);
});

test("Windows event files allow Save in a second project after the first opts out", async (t) => {
  const { check, expectLibrary } = await freshHistory(t, "win32");
  await check("first", original, "never-in-project");
  await check("second", original, "save");
  assert.deepEqual(await check("first", changed), {
    status: "skipped",
    reason: "opted-out",
  });
  await expectLibrary([
    { origin: "saved", name: editedName, items: [unused.item] },
  ]);
});
