import test from "node:test";
import assert from "node:assert/strict";
import { buildNoticeFolderChangeRecurrence } from "../packages/core/src/notice-folder-change-recurrence.ts";

const repository = "github.com/example-org/skills";
const folder = "skills/helper";
const commit = (digit) => digit.repeat(40);

function comparison(from, to, changes = {}, complete = true) {
  const identities = {
    from: { repository, folder, commit: from },
    to: { repository, folder, commit: to },
  };
  if (!complete)
    return { complete: false, identities, missing: [identities.to] };
  return {
    complete: true,
    identities,
    added: changes.added ?? [],
    removed: changes.removed ?? [],
    byteChanged: changes.byteChanged ?? [],
    executableOnly: changes.executableOnly ?? [],
    executableChanged: changes.executableChanged ?? [],
  };
}

function step(from, to, previousVersion, currentVersion, result) {
  return {
    previousVersion,
    currentVersion,
    comparison: result ?? comparison(from, to),
  };
}

test("reports repeated edits even when the first and last contents match", () => {
  const recurrence = buildNoticeFolderChangeRecurrence({
    repository,
    folder,
    steps: [
      step(
        commit("1"),
        commit("2"),
        "1.0",
        "1.1",
        comparison(commit("1"), commit("2"), { byteChanged: ["SKILL.md"] }),
      ),
      step(
        commit("2"),
        commit("3"),
        "1.1",
        "1.2",
        comparison(commit("2"), commit("3"), { byteChanged: ["SKILL.md"] }),
      ),
    ],
  });

  assert.deepEqual(recurrence.paths, [
    {
      path: "SKILL.md",
      changes: [
        {
          previousVersion: "1.0",
          currentVersion: "1.1",
          kinds: ["byteChanged"],
        },
        {
          previousVersion: "1.1",
          currentVersion: "1.2",
          kinds: ["byteChanged"],
        },
      ],
    },
  ]);
});

test("keeps removal followed by reappearance distinct and carries mode and content kinds", () => {
  const recurrence = buildNoticeFolderChangeRecurrence({
    repository,
    folder,
    steps: [
      step(
        commit("1"),
        commit("2"),
        "v1",
        "v2",
        comparison(commit("1"), commit("2"), { removed: ["tool.sh"] }),
      ),
      step(
        commit("2"),
        commit("3"),
        "v2",
        "v3",
        comparison(commit("2"), commit("3"), { added: ["tool.sh"] }),
      ),
      step(
        commit("3"),
        commit("4"),
        "v3",
        "v4",
        comparison(commit("3"), commit("4"), { executableOnly: ["mode.sh"] }),
      ),
      step(
        commit("4"),
        commit("5"),
        "v4",
        "v5",
        comparison(commit("4"), commit("5"), {
          byteChanged: ["mode.sh"],
          executableChanged: ["mode.sh"],
        }),
      ),
    ],
  });

  assert.deepEqual(recurrence.paths, [
    {
      path: "mode.sh",
      changes: [
        {
          previousVersion: "v3",
          currentVersion: "v4",
          kinds: ["executableOnly"],
        },
        {
          previousVersion: "v4",
          currentVersion: "v5",
          kinds: ["byteChanged", "executableChanged"],
        },
      ],
    },
    {
      path: "tool.sh",
      changes: [
        { previousVersion: "v1", currentVersion: "v2", kinds: ["removed"] },
        { previousVersion: "v2", currentVersion: "v3", kinds: ["added"] },
      ],
    },
  ]);
});

test("an unchanged middle comparison preserves adjacency for later changes", () => {
  const recurrence = buildNoticeFolderChangeRecurrence({
    repository,
    folder,
    steps: [
      step(
        commit("1"),
        commit("2"),
        "a",
        "b",
        comparison(commit("1"), commit("2"), { byteChanged: ["file"] }),
      ),
      step(
        commit("2"),
        commit("3"),
        "b",
        "c",
        comparison(commit("2"), commit("3")),
      ),
      step(
        commit("3"),
        commit("4"),
        "c",
        "d",
        comparison(commit("3"), commit("4"), { byteChanged: ["file"] }),
      ),
    ],
  });
  assert.deepEqual(recurrence.paths[0]?.changes, [
    { previousVersion: "a", currentVersion: "b", kinds: ["byteChanged"] },
    { previousVersion: "c", currentVersion: "d", kinds: ["byteChanged"] },
  ]);
  assert.deepEqual(recurrence.breaks, []);
});

test("breaks continuity on missing pins and mismatched endpoints", () => {
  const recurrence = buildNoticeFolderChangeRecurrence({
    repository,
    folder,
    steps: [
      step(
        commit("1"),
        commit("2"),
        "a",
        "b",
        comparison(commit("1"), commit("2"), { byteChanged: ["file"] }),
      ),
      step(
        commit("2"),
        commit("3"),
        "b",
        "c",
        comparison(commit("2"), commit("3"), {}, false),
      ),
      step(
        commit("3"),
        commit("4"),
        "c",
        "d",
        comparison(commit("8"), commit("4"), { byteChanged: ["file"] }),
      ),
      step(
        commit("4"),
        commit("5"),
        "d",
        "e",
        comparison(commit("5"), commit("6"), { byteChanged: ["file"] }),
      ),
      step(
        commit("5"),
        commit("6"),
        "e",
        "f",
        comparison(commit("6"), commit("7"), { byteChanged: ["file"] }),
      ),
    ],
  });
  assert.deepEqual(
    recurrence.breaks.map(({ step: index, reason }) => [index, reason]),
    [
      [2, "incomplete"],
      [4, "mismatched-endpoint"],
    ],
  );
  assert.deepEqual(
    recurrence.paths[0]?.changes.map(({ previousVersion, currentVersion }) => [
      previousVersion,
      currentVersion,
    ]),
    [
      ["a", "b"],
      ["c", "d"],
      ["d", "e"],
      ["e", "f"],
    ],
  );
});
