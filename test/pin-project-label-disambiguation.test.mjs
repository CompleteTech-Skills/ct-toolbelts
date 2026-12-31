import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve, sep } from "node:path";
import { presentPinProjectLabels } from "../packages/picker/src/pin-project-label-disambiguation.ts";

const project = (...parts) => resolve(sep, ...parts);
const savedPin = (belt, agent, projectPath) => ({
  belt,
  agent,
  project: projectPath,
});

test("uses shortest unambiguous trailing paths and retains full paths", () => {
  const firstPath = project("workspace", "alpha", "checkout");
  const secondPath = project("workspace", "beta", "checkout");
  const first = savedPin("review", "codex", firstPath);
  const second = savedPin("build", "pi", secondPath);

  const rows = presentPinProjectLabels([first, second]);

  assert.equal(rows[0].scopeLabel, `project: alpha${sep}checkout`);
  assert.equal(rows[1].scopeLabel, `project: beta${sep}checkout`);
  assert.equal(rows[0].fullProjectPath, firstPath);
  assert.equal(rows[1].fullProjectPath, secondPath);
  assert.equal(rows[0].pin, first);
  assert.equal(rows[0].agent, "codex");
  assert.equal(rows[0].belt, "review");
});

test("keeps the root separator when disambiguation reaches the full path", () => {
  const firstPath = project("a", "b");
  const secondPath = project("c", "a", "b");
  const rows = presentPinProjectLabels([
    savedPin("first", "codex", firstPath),
    savedPin("second", "pi", secondPath),
  ]);

  assert.equal(rows[0].scopeLabel, `project: ${firstPath}`);
  assert.equal(rows[1].scopeLabel, `project: c${sep}a${sep}b`);
});

test("distinguishes a pinned parent from a child with the same final segment", () => {
  const parentPath = project("workspace", "checkout");
  const childPath = join(parentPath, "checkout");
  const rows = presentPinProjectLabels([
    savedPin("parent", "codex", parentPath),
    savedPin("child", "codex", childPath),
  ]);

  assert.equal(rows[0].scopeLabel, `project: workspace${sep}checkout`);
  assert.equal(rows[1].scopeLabel, `project: checkout${sep}checkout`);
});

test("keeps a project named every session distinct from the global scope", () => {
  const namedProject = project("workspace", "every session");
  const global = savedPin("global-belt", "codex", null);
  const local = savedPin("local-belt", "codex", namedProject);
  const rows = presentPinProjectLabels([global, local]);

  assert.equal(rows[0].scopeLabel, "every session");
  assert.equal(rows[0].fullProjectPath, null);
  assert.equal(rows[1].scopeLabel, `project: every session`);
  assert.equal(rows[1].fullProjectPath, namedProject);
});

test("shows one project's path for separate agents and belts", () => {
  const path = project("workspace", "shared");
  const codex = savedPin("review", "codex", path);
  const pi = savedPin("format", "pi", path);
  const rows = presentPinProjectLabels([codex, pi]);

  assert.equal(rows[0].scopeLabel, rows[1].scopeLabel);
  assert.equal(rows[0].agent, "codex");
  assert.equal(rows[0].belt, "review");
  assert.equal(rows[1].agent, "pi");
  assert.equal(rows[1].belt, "format");
  assert.equal(rows[0].pin, codex);
  assert.equal(rows[1].pin, pi);
});

test("recomputes labels after removal without changing surviving selection", () => {
  const shortPath = project("workspace", "alpha", "checkout");
  const longPath = project("workspace", "alpha", "nested", "checkout");
  const removed = savedPin("removed", "codex", shortPath);
  const selected = savedPin("selected", "pi", longPath);
  const initial = presentPinProjectLabels([removed, selected]);
  assert.equal(initial[0].scopeLabel, `project: alpha${sep}checkout`);
  assert.equal(initial[1].scopeLabel, `project: nested${sep}checkout`);

  const remaining = presentPinProjectLabels([selected]);

  assert.equal(remaining[0].scopeLabel, "project: checkout");
  assert.equal(remaining[0].pin, selected);
  assert.deepEqual(selected, {
    belt: "selected",
    agent: "pi",
    project: longPath,
  });
});
