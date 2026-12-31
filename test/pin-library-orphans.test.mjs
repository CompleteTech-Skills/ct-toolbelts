import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { checkPinnedBeltsAgainstLibrary } from "../packages/core/src/pin-library-orphans.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

const projectA = resolve("/work/project-a");
const projectB = resolve("/work/project-b");

function entry(origin, name, version = "1.0.0", id = `${origin}-${name}`) {
  return {
    id,
    origin,
    storedAt: "2026-12-30T12:00:00.000Z",
    name,
    version,
    text: `format_version: 1\nname: ${name}\nversion: ${version}\n`,
  };
}

test("retains all agent and global/project scopes without multiplying library entries", () => {
  const saved = entry("saved", "shared-belt", "1.2.0", "a".repeat(64));
  const pins = [
    { belt: "shared-belt", agent: "codex", project: projectB },
    { belt: "shared-belt", agent: "claude-code", project: null },
    { belt: "shared-belt", agent: "codex", project: null },
    { belt: "shared-belt", agent: "codex", project: projectA },
    { belt: "shared-belt", agent: "pi", project: projectA },
    // Duplicate scope should not be duplicated in output.
    { belt: "shared-belt", agent: "codex", project: projectA },
  ];

  const report = checkPinnedBeltsAgainstLibrary(pins, {
    entries: [saved],
    unreadable: [],
  });

  assert.deepEqual(report, {
    found: [
      {
        belt: "shared-belt",
        scopes: [
          { agent: "claude-code", project: null },
          { agent: "codex", project: null },
          { agent: "codex", project: projectA },
          { agent: "codex", project: projectB },
          { agent: "pi", project: projectA },
        ],
        entries: [
          {
            id: "a".repeat(64),
            origin: "saved",
            name: "shared-belt",
            version: "1.2.0",
          },
        ],
      },
    ],
    unmatched: [],
    inconclusive: [],
    unreadable: [],
  });
});

test("matches an imported belt by exact name without multiplying entries when both origins exist", () => {
  const imported = entry("imported", "only-imported", "2.0.0", "b".repeat(64));
  const bothSaved = entry("saved", "dual-belt", "1.0.0", "c".repeat(64));
  const bothImported = entry("imported", "dual-belt", "1.1.0", "d".repeat(64));
  const pins = [
    { belt: "only-imported", agent: "antigravity", project: null },
    { belt: "only-imported", agent: "codex", project: projectA },
    { belt: "dual-belt", agent: "codex", project: null },
    { belt: "dual-belt", agent: "claude-code", project: projectB },
  ];

  const report = checkPinnedBeltsAgainstLibrary(pins, {
    entries: [imported, bothSaved, bothImported, bothSaved],
    unreadable: [],
  });

  assert.deepEqual(report, {
    found: [
      {
        belt: "dual-belt",
        scopes: [
          { agent: "claude-code", project: projectB },
          { agent: "codex", project: null },
        ],
        entries: [
          {
            id: "d".repeat(64),
            origin: "imported",
            name: "dual-belt",
            version: "1.1.0",
          },
          {
            id: "c".repeat(64),
            origin: "saved",
            name: "dual-belt",
            version: "1.0.0",
          },
        ],
      },
      {
        belt: "only-imported",
        scopes: [
          { agent: "antigravity", project: null },
          { agent: "codex", project: projectA },
        ],
        entries: [
          {
            id: "b".repeat(64),
            origin: "imported",
            name: "only-imported",
            version: "2.0.0",
          },
        ],
      },
    ],
    unmatched: [],
    inconclusive: [],
    unreadable: [],
  });
});

test("reports unmatched names without guessing from similar names", () => {
  const pins = [
    { belt: "site-check", agent: "codex", project: projectA },
    { belt: "Site-Check", agent: "claude-code", project: null },
  ];
  const report = checkPinnedBeltsAgainstLibrary(pins, {
    entries: [
      entry("saved", "site_check", "1.0.0", "1".repeat(64)),
      entry("saved", "site-checks", "1.0.0", "2".repeat(64)),
      entry("saved", "site-check-v2", "1.0.0", "3".repeat(64)),
    ],
    unreadable: [],
  });

  assert.deepEqual(report, {
    found: [],
    unmatched: [
      {
        belt: "Site-Check",
        scopes: [{ agent: "claude-code", project: null }],
      },
      {
        belt: "site-check",
        scopes: [{ agent: "codex", project: projectA }],
      },
    ],
    inconclusive: [],
    unreadable: [],
  });
});

test("marks absences as inconclusive when unreadable records exist and clears warnings after restore", async () => {
  const rawTemp = await mkdtemp(join(tmpdir(), "ct-toolbelts-pin-orphans-"));
  const temp = await realpath(rawTemp);
  try {
    const store = openPinStore(nodePinFile(join(temp, "settings"), projectA));
    await store.pin({
      belt: "present-belt",
      project: null,
      madeIn: "codex",
    });
    await store.pin({
      belt: "missing-belt",
      project: projectA,
      madeIn: "codex",
      alsoIn: ["claude-code"],
    });
    await store.pin({
      belt: "missing-belt",
      project: null,
      madeIn: "pi",
    });

    const beforePins = await store.list();
    const inconclusiveReport = checkPinnedBeltsAgainstLibrary(beforePins, {
      entries: [entry("saved", "present-belt", "1.0.0", "e".repeat(64))],
      unreadable: ["corrupt-z.json", "corrupt-a.json", "corrupt-a.json"],
    });

    assert.deepEqual(inconclusiveReport, {
      found: [
        {
          belt: "present-belt",
          scopes: [{ agent: "codex", project: null }],
          entries: [
            {
              id: "e".repeat(64),
              origin: "saved",
              name: "present-belt",
              version: "1.0.0",
            },
          ],
        },
      ],
      unmatched: [],
      inconclusive: [
        {
          belt: "missing-belt",
          scopes: [
            { agent: "claude-code", project: projectA },
            { agent: "codex", project: projectA },
            { agent: "pi", project: null },
          ],
          unreadable: ["corrupt-a.json", "corrupt-z.json"],
        },
      ],
      unreadable: ["corrupt-a.json", "corrupt-z.json"],
    });

    // Refresh after the missing belt is restored and unreadable records are gone.
    const refreshedReport = checkPinnedBeltsAgainstLibrary(await store.list(), {
      entries: [
        entry("saved", "present-belt", "1.0.0", "e".repeat(64)),
        entry("imported", "missing-belt", "1.0.1", "f".repeat(64)),
      ],
      unreadable: [],
    });

    assert.deepEqual(refreshedReport, {
      found: [
        {
          belt: "missing-belt",
          scopes: [
            { agent: "claude-code", project: projectA },
            { agent: "codex", project: projectA },
            { agent: "pi", project: null },
          ],
          entries: [
            {
              id: "f".repeat(64),
              origin: "imported",
              name: "missing-belt",
              version: "1.0.1",
            },
          ],
        },
        {
          belt: "present-belt",
          scopes: [{ agent: "codex", project: null }],
          entries: [
            {
              id: "e".repeat(64),
              origin: "saved",
              name: "present-belt",
              version: "1.0.0",
            },
          ],
        },
      ],
      unmatched: [],
      inconclusive: [],
      unreadable: [],
    });

    // Ensure no pin was deleted or modified by reviewing/refreshing.
    assert.deepEqual(await store.list(), beforePins);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("returns empty report cleanly when no pins exist and rejects relative project paths", () => {
  assert.deepEqual(
    checkPinnedBeltsAgainstLibrary([], {
      entries: [],
      unreadable: ["damaged.json"],
    }),
    {
      found: [],
      unmatched: [],
      inconclusive: [],
      unreadable: ["damaged.json"],
    },
  );

  assert.throws(
    () =>
      checkPinnedBeltsAgainstLibrary(
        [{ belt: "bad", agent: "codex", project: "relative/path" }],
        { entries: [], unreadable: [] },
      ),
    TypeError,
  );
});
