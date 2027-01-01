import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalSurvivingScopeReasons } from "../packages/picker/src/pin-removal-surviving-scope-reasons.ts";

const first = resolve("/synthetic/one/project");
const second = resolve("/synthetic/two/project");
const pin = (belt, agent, project) => ({ belt, agent, project });

function fixture(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  let writes = 0;
  return {
    store: openPinStore({
      async read() {
        return contents;
      },
      async replace(next) {
        writes += 1;
        contents = next;
      },
    }),
    writes: () => writes,
  };
}

test("explains every step with exact surviving agent and project pin scopes", async () => {
  const targetEverywhere = pin("kit", "codex", null);
  const targetFirst = pin("kit", "codex", first);
  const targetSecond = pin("kit", "codex", second);
  const otherAgent = pin("kit", "pi", null);
  const otherBelt = pin("unaffected", "codex", first);
  const initial = [
    targetEverywhere,
    targetFirst,
    targetSecond,
    otherAgent,
    otherBelt,
  ];
  const source = fixture(initial);
  const proposal = [
    targetEverywhere,
    targetFirst,
    targetFirst,
    targetSecond,
    pin("kit", "pi", null),
  ];

  const preview = await previewPinRemovalSurvivingScopeReasons({
    store: source.store,
    belt: "kit",
    agents: ["codex", "pi"],
    projects: [first, second],
    removals: proposal,
  });

  assert.deepEqual(
    preview.steps.map(({ sequence: { removed, redundant }, contexts }) => ({
      removed,
      redundant,
      contexts: contexts.map(
        ({ agent, project, beforeScopes, afterScopes, change }) => ({
          agent,
          project,
          beforeScopes,
          afterScopes,
          change,
        }),
      ),
    })),
    [
      {
        removed: true,
        redundant: false,
        contexts: [
          {
            agent: "codex",
            project: null,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [],
            change: "lost",
          },
          {
            agent: "codex",
            project: first,
            beforeScopes: [
              { kind: "every-session", project: null },
              { kind: "project", project: first },
            ],
            afterScopes: [{ kind: "project", project: first }],
            change: "every-session-to-project",
          },
          {
            agent: "codex",
            project: second,
            beforeScopes: [
              { kind: "every-session", project: null },
              { kind: "project", project: second },
            ],
            afterScopes: [{ kind: "project", project: second }],
            change: "every-session-to-project",
          },
          {
            agent: "pi",
            project: null,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: first,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: second,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
        ],
      },
      {
        removed: true,
        redundant: false,
        contexts: [
          {
            agent: "codex",
            project: null,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: first,
            beforeScopes: [{ kind: "project", project: first }],
            afterScopes: [],
            change: "lost",
          },
          {
            agent: "codex",
            project: second,
            beforeScopes: [{ kind: "project", project: second }],
            afterScopes: [{ kind: "project", project: second }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: null,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: first,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: second,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
        ],
      },
      {
        removed: false,
        redundant: true,
        contexts: [
          {
            agent: "codex",
            project: null,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: first,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: second,
            beforeScopes: [{ kind: "project", project: second }],
            afterScopes: [{ kind: "project", project: second }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: null,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: first,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: second,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
        ],
      },
      {
        removed: true,
        redundant: false,
        contexts: [
          {
            agent: "codex",
            project: null,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: first,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: second,
            beforeScopes: [{ kind: "project", project: second }],
            afterScopes: [],
            change: "lost",
          },
          {
            agent: "pi",
            project: null,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: first,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: second,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [{ kind: "every-session", project: null }],
            change: "unchanged",
          },
        ],
      },
      {
        removed: true,
        redundant: false,
        contexts: [
          {
            agent: "codex",
            project: null,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: first,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "codex",
            project: second,
            beforeScopes: [],
            afterScopes: [],
            change: "unchanged",
          },
          {
            agent: "pi",
            project: null,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [],
            change: "lost",
          },
          {
            agent: "pi",
            project: first,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [],
            change: "lost",
          },
          {
            agent: "pi",
            project: second,
            beforeScopes: [{ kind: "every-session", project: null }],
            afterScopes: [],
            change: "lost",
          },
        ],
      },
    ],
  );
  assert.deepEqual(await source.store.list(), initial);
  assert.equal(source.writes(), 0);
});

test("preserves full paths when project display names share a final component", async () => {
  const pins = [pin("kit", "codex", first), pin("kit", "codex", second)];
  const preview = await previewPinRemovalSurvivingScopeReasons({
    store: fixture(pins).store,
    belt: "kit",
    agents: ["codex"],
    projects: [first, second],
    removals: [pins[0]],
  });

  assert.deepEqual(
    preview.steps[0].contexts.map(({ agent, project, afterScopes }) => ({
      agent,
      project,
      afterScopes,
    })),
    [
      { agent: "codex", project: null, afterScopes: [] },
      { agent: "codex", project: first, afterScopes: [] },
      {
        agent: "codex",
        project: second,
        afterScopes: [{ kind: "project", project: second }],
      },
    ],
  );
});

test("shows a project pin taking over when it is removed before the every-session pin", async () => {
  const projectPin = pin("kit", "codex", first);
  const everySessionPin = pin("kit", "codex", null);
  const preview = await previewPinRemovalSurvivingScopeReasons({
    store: fixture([projectPin, everySessionPin]).store,
    belt: "kit",
    agents: ["codex"],
    projects: [first],
    removals: [projectPin],
  });

  assert.deepEqual(
    preview.steps[0].contexts.map(
      ({ agent, project, beforeScopes, afterScopes, change }) => ({
        agent,
        project,
        beforeScopes,
        afterScopes,
        change,
      }),
    ),
    [
      {
        agent: "codex",
        project: null,
        beforeScopes: [{ kind: "every-session", project: null }],
        afterScopes: [{ kind: "every-session", project: null }],
        change: "unchanged",
      },
      {
        agent: "codex",
        project: first,
        beforeScopes: [
          { kind: "project", project: first },
          { kind: "every-session", project: null },
        ],
        afterScopes: [{ kind: "every-session", project: null }],
        change: "project-to-every-session",
      },
    ],
  );
});
