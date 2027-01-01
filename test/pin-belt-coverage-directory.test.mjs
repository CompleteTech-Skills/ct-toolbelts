import test from "node:test";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { createPinBeltCoverageDirectory } from "../packages/picker/src/pin-belt-coverage-directory.ts";

const project = (...parts) => resolve(sep, ...parts);
const entry = (id, name, version = "1.0.0") => ({ id, name, version });
const pin = (belt, agent, scope = null) => ({ belt, agent, project: scope });

test("lists actual scopes per library identity, agent, and project with wider coverage", () => {
  const alpha = project("org", "alpha", "app");
  const beta = project("org", "beta", "app");
  const pins = [
    pin("shared", "codex", null),
    pin("shared", "codex", alpha),
    pin("shared", "pi", beta),
    pin("only-alpha", "claude-code", alpha),
    pin("shared", "antigravity", beta),
  ];
  const directory = createPinBeltCoverageDirectory({
    entries: [entry("id-shared", "shared"), entry("id-alpha", "only-alpha")],
    pins,
  });

  assert.deepEqual(directory.belts, [
    {
      id: "id-alpha",
      name: "only-alpha",
      version: "1.0.0",
      missingLibraryRecord: false,
      agents: [
        {
          agent: "claude-code",
          everySession: false,
          projects: [
            {
              project: alpha,
              label: `project: alpha${sep}app`,
              coveredByEverySession: false,
            },
          ],
        },
      ],
    },
    {
      id: "id-shared",
      name: "shared",
      version: "1.0.0",
      missingLibraryRecord: false,
      agents: [
        {
          agent: "codex",
          everySession: true,
          projects: [
            {
              project: alpha,
              label: `project: alpha${sep}app`,
              coveredByEverySession: true,
            },
          ],
        },
        {
          agent: "antigravity",
          everySession: false,
          projects: [
            {
              project: beta,
              label: `project: beta${sep}app`,
              coveredByEverySession: false,
            },
          ],
        },
        {
          agent: "pi",
          everySession: false,
          projects: [
            {
              project: beta,
              label: `project: beta${sep}app`,
              coveredByEverySession: false,
            },
          ],
        },
      ],
    },
  ]);
});

test("keeps equal names distinct by library identity and exposes pins whose records are missing", () => {
  const path = project("work", "app");
  const directory = createPinBeltCoverageDirectory({
    entries: [entry("saved-id", "same"), entry("imported-id", "same", "2.0.0")],
    pins: [pin("same", "codex", path), pin("orphan", "pi", path)],
  });

  assert.deepEqual(
    directory.belts.map(({ id, name, missingLibraryRecord, agents }) => ({
      id,
      name,
      missingLibraryRecord,
      agents,
    })),
    [
      {
        id: "missing:orphan",
        name: "orphan",
        missingLibraryRecord: true,
        agents: [
          {
            agent: "pi",
            everySession: false,
            projects: [
              {
                project: path,
                label: "project: app",
                coveredByEverySession: false,
              },
            ],
          },
        ],
      },
      {
        id: "imported-id",
        name: "same",
        missingLibraryRecord: false,
        agents: [
          {
            agent: "codex",
            everySession: false,
            projects: [
              {
                project: path,
                label: "project: app",
                coveredByEverySession: false,
              },
            ],
          },
        ],
      },
      {
        id: "saved-id",
        name: "same",
        missingLibraryRecord: false,
        agents: [
          {
            agent: "codex",
            everySession: false,
            projects: [
              {
                project: path,
                label: "project: app",
                coveredByEverySession: false,
              },
            ],
          },
        ],
      },
    ],
  );
});

test("uses unique directory labels and a fresh snapshot reflects removal", () => {
  const first = project("org", "one", "packages", "api");
  const second = project("org", "two", "packages", "api");
  const pins = [pin("kit", "codex", first), pin("kit", "codex", second)];
  const before = createPinBeltCoverageDirectory({
    entries: [entry("kit-id", "kit")],
    pins,
  });
  assert.deepEqual(
    before.belts[0].agents[0].projects.map((row) => row.label),
    [
      `project: one${sep}packages${sep}api`,
      `project: two${sep}packages${sep}api`,
    ],
  );

  const after = createPinBeltCoverageDirectory({
    entries: [entry("kit-id", "kit")],
    pins: pins.filter((item) => item.project !== first),
  });
  assert.deepEqual(after.belts[0].agents[0].projects, [
    { project: second, label: "project: api", coveredByEverySession: false },
  ]);
});

test("empty inputs produce an empty directory", () => {
  assert.deepEqual(createPinBeltCoverageDirectory({ entries: [], pins: [] }), {
    belts: [],
  });
});
