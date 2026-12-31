import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

test("nested projects keep distinct pins across agents and store reopen", async () => {
  const parent = resolve("/synthetic/pin-scope/app");
  const child = join(parent, "nested");
  const sibling = resolve("/synthetic/pin-scope/application");
  const file = memoryFile();
  const pins = openPinStore(file);

  await pins.pin({ belt: "global", project: null, madeIn: "antigravity" });
  const parentPins = await pins.pin({
    belt: "parent",
    project: parent,
    madeIn: "codex",
    alsoIn: ["claude-code"],
  });
  await pins.pin({ belt: "child", project: child, madeIn: "claude-code" });
  await pins.pin({ belt: "sibling", project: sibling, madeIn: "pi" });

  const expected = {
    "claude-code": {
      [parent]: ["parent"],
      [child]: ["child"],
      [sibling]: [],
      null: [],
    },
    codex: {
      [parent]: ["parent"],
      [child]: [],
      [sibling]: [],
      null: [],
    },
    antigravity: {
      [parent]: ["global"],
      [child]: ["global"],
      [sibling]: ["global"],
      null: ["global"],
    },
    pi: {
      [parent]: [],
      [child]: [],
      [sibling]: ["sibling"],
      null: [],
    },
  };

  for (const [agent, projects] of Object.entries(expected)) {
    for (const [project, belts] of Object.entries(projects)) {
      const projectPath = project === "null" ? null : project;
      assert.deepEqual(await pins.forSession(agent, projectPath), belts);
    }
  }

  assert.equal(await pins.unpin(parentPins[0]), true);
  const reopened = openPinStore(file);
  assert.deepEqual(await reopened.forSession("codex", parent), []);
  assert.deepEqual(await reopened.forSession("claude-code", parent), [
    "parent",
  ]);
  assert.deepEqual(await reopened.forSession("claude-code", child), ["child"]);
  assert.deepEqual(await reopened.forSession("antigravity", child), ["global"]);
  assert.deepEqual(await reopened.forSession("antigravity", null), ["global"]);
});
