import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createPinProjectDirectory } from "../packages/picker/src/pin-project-directory.ts";

const projectA = resolve("/workspace/team-a/app");
const nestedProject = resolve("/workspace/team-a/app/packages/web");
const sameNameProject = resolve("/workspace/team-b/app");

function pin(belt, agent, project) {
  return { belt, agent, project };
}

test("groups nested project pins by exact identity and keeps every-session pins separate", () => {
  const directory = createPinProjectDirectory([
    pin("common", "codex", null),
    pin("shared", "codex", projectA),
    pin("shared", "pi", projectA),
    pin("nested-only", "pi", nestedProject),
    pin("other-app", "claude-code", sameNameProject),
    pin("common", "pi", null),
  ]);

  assert.deepEqual(directory, {
    projects: [
      {
        scope: { kind: "project", project: projectA },
        agents: [
          { agent: "codex", belts: ["shared"] },
          { agent: "pi", belts: ["shared"] },
        ],
      },
      {
        scope: { kind: "project", project: nestedProject },
        agents: [{ agent: "pi", belts: ["nested-only"] }],
      },
      {
        scope: { kind: "project", project: sameNameProject },
        agents: [{ agent: "claude-code", belts: ["other-app"] }],
      },
    ],
    everySession: [
      { agent: "codex", belts: ["common"] },
      { agent: "pi", belts: ["common"] },
    ],
  });
});

test("agent narrowing preserves project and every-session scope labels", () => {
  const directory = createPinProjectDirectory(
    [
      pin("global-kit", "codex", null),
      pin("local-kit", "codex", projectA),
      pin("other-agent-kit", "pi", projectA),
    ],
    "codex",
  );

  assert.deepEqual(directory, {
    projects: [
      {
        scope: { kind: "project", project: projectA },
        agents: [{ agent: "codex", belts: ["local-kit"] }],
      },
    ],
    everySession: [{ agent: "codex", belts: ["global-kit"] }],
  });
});

test("overlapping global and local pins remain visible in their separate scopes", () => {
  const directory = createPinProjectDirectory([
    pin("overlap", "codex", null),
    pin("overlap", "codex", projectA),
  ]);

  assert.deepEqual(directory.projects, [
    {
      scope: { kind: "project", project: projectA },
      agents: [{ agent: "codex", belts: ["overlap"] }],
    },
  ]);
  assert.deepEqual(directory.everySession, [
    { agent: "codex", belts: ["overlap"] },
  ]);
});

test("empty and post-unpin fixture views have no stale project or belt entries", () => {
  assert.deepEqual(createPinProjectDirectory([]), {
    projects: [],
    everySession: [],
  });

  const before = [
    pin("keep", "codex", projectA),
    pin("remove", "codex", projectA),
    pin("remove", "codex", null),
  ];
  const after = before.filter(
    (item) => !(item.belt === "remove" && item.project === projectA),
  );
  const directory = createPinProjectDirectory(after);

  assert.deepEqual(directory, {
    projects: [
      {
        scope: { kind: "project", project: projectA },
        agents: [{ agent: "codex", belts: ["keep"] }],
      },
    ],
    everySession: [{ agent: "codex", belts: ["remove"] }],
  });
});
