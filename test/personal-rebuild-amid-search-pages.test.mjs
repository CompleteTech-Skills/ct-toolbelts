import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";
import { ingestSearchBatch } from "../packages/core/src/index-search-batches.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const PUBLIC_SCOPE = "search:public";
const PRIVATE_SCOPE = "search:private";
const PUBLIC_PERMISSIONS = { mayBeSaved: true, private: false };
const PRIVATE_PERMISSIONS = { mayBeSaved: true, private: true };

const SERVER_NAME = "personal-tools";
const TOOL_INSPECT = "inspect-repo";
const TOOL_EXPORT = "export-notes";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const COMMIT_ZERO = "0".repeat(40);

const SAVED_BELT_NAME = "release-check";
const IMPORTED_BELT_NAME = "audit-notes";
const SAVED_BELT_ID = `belt:saved:${SAVED_BELT_NAME}`;
const IMPORTED_BELT_ID = `belt:imported:${IMPORTED_BELT_NAME}`;

const skillId = (repo, repoPath) =>
  `skill:${JSON.stringify(["repo", repo, repoPath])}`;

const compareId = (left, right) =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

function byIdentity(entries) {
  return [...entries].sort(compareId);
}

function idsOf(entries) {
  return byIdentity(entries).map((entry) => entry.id);
}

function makeListing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "",
    listingUrl,
    scores: [],
    ...overrides,
  };
}

function makeBelt(origin, name, version) {
  return {
    id: `belt:${origin}:${name}`,
    name,
    version,
    origin,
    text: [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${origin} belt ${name}`,
      "tasks:",
      `  - ${origin === "saved" ? "check saved release" : "review imported notes"}`,
      "items:",
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: "${COMMIT_ZERO}"`,
      "",
    ].join("\n"),
  };
}

function makeLibrary(entries, unreadable = []) {
  return {
    async list() {
      return {
        entries: entries.map((entry) => ({ ...entry })),
        unreadable: unreadable.map((item) => ({ ...item })),
      };
    },
  };
}

function completeServerInventory(tools) {
  return { status: "complete", tools };
}

function unavailableServerInventory(reason) {
  return { status: "unavailable", reason };
}

async function readStoredIds(filename) {
  const raw = await readFile(filename, "utf8");
  const parsed = JSON.parse(raw);
  return (parsed.records ?? []).map((record) => record.entry.id).sort();
}

async function withWorkspace(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "personal-amid-search-")),
  );
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("rebuilding personal scopes amid paged search matches a fresh rebuild and separates preservation from withdrawal", async (t) => {
  await withWorkspace(async (folder) => {
    const livePath = path.join(folder, "live-index.json");
    const freshPath = path.join(folder, "fresh-index.json");
    const liveFile = nodeIndexFile(livePath);
    const freshFile = nodeIndexFile(freshPath);

    const alphaRepo = "github.com/example-org/public-skills";
    const alphaPath = "skills/alpha-public";
    const gammaPath = "skills/gamma-public";
    const privateRepo = "github.com/example-org/private-skills";
    const betaPath = "skills/beta-private";
    const deltaPath = "skills/delta-private";

    const alphaId = skillId(alphaRepo, alphaPath);
    const gammaId = skillId(alphaRepo, gammaPath);
    const betaId = skillId(privateRepo, betaPath);
    const deltaId = skillId(privateRepo, deltaPath);
    const inspectId = toolEntryId(SERVER_NAME, TOOL_INSPECT);
    const exportId = toolEntryId(SERVER_NAME, TOOL_EXPORT);

    const firstPublicPage = combineSearchResults({
      found: [
        {
          source: "catalog-a",
          more: true,
          results: [
            makeListing("catalog-a", "https://catalog-a.example/alpha", {
              name: "Alpha public",
              repo: alphaRepo,
              path: alphaPath,
              description: "Public skill from the first search page.",
              sourceVersion: "1.0.0",
              tags: ["public", "first"],
              categories: ["testing-and-quality"],
            }),
          ],
        },
      ],
      skipped: [
        {
          source: "catalog-c",
          reason: "timeout",
          message: "offline fixture timeout",
        },
      ],
    });

    const firstPrivatePage = combineSearchResults({
      found: [
        {
          source: "internal-a",
          more: true,
          results: [
            makeListing("internal-a", "https://internal-a.example/beta", {
              name: "Beta private",
              repo: privateRepo,
              path: betaPath,
              description: "Private skill from the first search page.",
              sourceVersion: "1.0.0",
              tags: ["private", "first"],
              categories: ["security"],
            }),
          ],
        },
      ],
      skipped: [],
    });

    const lastPublicPage = combineSearchResults({
      found: [
        {
          source: "catalog-a",
          more: false,
          results: [
            makeListing("catalog-a", "https://catalog-a.example/gamma", {
              name: "Gamma public",
              repo: alphaRepo,
              path: gammaPath,
              description: "Public skill from the final search page.",
              sourceVersion: "2.0.0",
              tags: ["public", "last"],
              categories: ["documents-and-files"],
            }),
          ],
        },
      ],
      skipped: [],
    });

    const lastPrivatePage = combineSearchResults({
      found: [
        {
          source: "internal-a",
          more: false,
          results: [
            makeListing("internal-a", "https://internal-a.example/delta", {
              name: "Delta private",
              repo: privateRepo,
              path: deltaPath,
              description: "Private skill from the final search page.",
              sourceVersion: "1.5.0",
              tags: ["private", "last"],
              categories: ["security"],
            }),
          ],
        },
      ],
      skipped: [],
    });

    const initialBelts = [
      makeBelt("saved", SAVED_BELT_NAME, "1.0.0"),
      makeBelt("imported", IMPORTED_BELT_NAME, "1.0.0"),
    ];
    const finalBelts = [
      makeBelt("saved", SAVED_BELT_NAME, "1.1.0"),
      makeBelt("imported", IMPORTED_BELT_NAME, "1.0.0"),
    ];
    const initialTools = [
      {
        name: TOOL_INSPECT,
        description: "Inspect repository metadata.",
        fingerprint: FINGERPRINT_A,
      },
      {
        name: TOOL_EXPORT,
        description: "Export private notes.",
        fingerprint: FINGERPRINT_B,
      },
    ];

    let live = await openLocalIndex(liveFile);

    await t.test("stage 1: first search pages survive reopen", async () => {
      const publicResult = await ingestSearchBatch(
        live,
        PUBLIC_SCOPE,
        firstPublicPage,
        PUBLIC_PERMISSIONS,
      );
      assert.deepEqual(publicResult.moreSources, ["catalog-a"]);
      assert.equal(publicResult.skipped.length, 1);
      assert.deepEqual(publicResult.rejected, []);

      const privateResult = await ingestSearchBatch(
        live,
        PRIVATE_SCOPE,
        firstPrivatePage,
        PRIVATE_PERMISSIONS,
      );
      assert.deepEqual(privateResult.moreSources, ["internal-a"]);
      assert.deepEqual(privateResult.rejected, []);

      live = await openLocalIndex(liveFile);
      assert.deepEqual(idsOf(live.all()), [betaId, alphaId].sort());
      assert.deepEqual(idsOf(live.shareable()), [alphaId]);
      assert.equal(live.get(betaId)?.private, true);
      assert.equal(live.get(alphaId)?.private, false);
    });

    await t.test(
      "stage 2: personal rebuild between pages keeps unrelated search entries",
      async () => {
        const repopulate = await repopulatePersonalScopes({
          index: live,
          library: makeLibrary(initialBelts),
          servers: [
            {
              server: SERVER_NAME,
              inventory: completeServerInventory(initialTools),
              mayBeSaved: true,
            },
          ],
        });
        assert.deepEqual(
          repopulate.sources.map((item) => item.status),
          ["refreshed", "refreshed"],
        );

        assert.deepEqual(
          idsOf(live.all()),
          [
            alphaId,
            betaId,
            SAVED_BELT_ID,
            IMPORTED_BELT_ID,
            inspectId,
            exportId,
          ].sort(),
        );
        assert.deepEqual(idsOf(live.shareable()), [alphaId]);
        assert.equal(live.get(SAVED_BELT_ID)?.private, true);
        assert.equal(live.get(SAVED_BELT_ID)?.mayBeSaved, false);
        assert.equal(live.get(IMPORTED_BELT_ID)?.private, true);
        assert.equal(live.get(IMPORTED_BELT_ID)?.mayBeSaved, false);
        assert.equal(live.get(inspectId)?.private, true);
        assert.equal(live.get(inspectId)?.mayBeSaved, true);
        assert.equal(live.get(exportId)?.private, true);
        assert.equal(live.get(exportId)?.mayBeSaved, true);

        const storedIds = await readStoredIds(livePath);
        assert.deepEqual(
          storedIds,
          [alphaId, betaId, inspectId, exportId].sort(),
        );

        // Reopen: memory-only belts are gone until repopulated, while search
        // pages and saved server tools remain.
        live = await openLocalIndex(liveFile);
        assert.deepEqual(
          idsOf(live.all()),
          [alphaId, betaId, inspectId, exportId].sort(),
        );
        assert.equal(live.get(SAVED_BELT_ID), undefined);
        assert.equal(live.get(IMPORTED_BELT_ID), undefined);
        assert.deepEqual(idsOf(live.shareable()), [alphaId]);
      },
    );

    await t.test(
      "stage 3: final search pages append without dropping earlier pages or server tools",
      async () => {
        const publicResult = await ingestSearchBatch(
          live,
          PUBLIC_SCOPE,
          lastPublicPage,
          PUBLIC_PERMISSIONS,
        );
        assert.deepEqual(publicResult.moreSources, []);
        assert.deepEqual(publicResult.rejected, []);

        const privateResult = await ingestSearchBatch(
          live,
          PRIVATE_SCOPE,
          lastPrivatePage,
          PRIVATE_PERMISSIONS,
        );
        assert.deepEqual(privateResult.moreSources, []);
        assert.deepEqual(privateResult.rejected, []);

        live = await openLocalIndex(liveFile);
        assert.deepEqual(
          idsOf(live.all()),
          [alphaId, betaId, gammaId, deltaId, inspectId, exportId].sort(),
        );
        assert.deepEqual(idsOf(live.shareable()), [alphaId, gammaId].sort());
      },
    );

    await t.test(
      "stage 4: unavailable server preserves tools and never discards search pages",
      async () => {
        const repopulate = await repopulatePersonalScopes({
          index: live,
          library: makeLibrary(finalBelts),
          servers: [
            {
              server: SERVER_NAME,
              inventory: unavailableServerInventory("server offline"),
              mayBeSaved: true,
            },
          ],
        });
        assert.deepEqual(
          repopulate.sources.map((item) => item.status),
          ["refreshed", "preserved"],
        );
        assert.equal(repopulate.sources[1]?.source, "server");
        if (
          repopulate.sources[1]?.source === "server" &&
          repopulate.sources[1].status === "preserved"
        ) {
          assert.equal(repopulate.sources[1].result.reason, "server offline");
        }

        assert.equal(live.get(inspectId)?.version, FINGERPRINT_A);
        assert.equal(live.get(exportId)?.version, FINGERPRINT_B);
        assert.equal(live.get(SAVED_BELT_ID)?.version, "1.1.0");
        assert.equal(live.get(IMPORTED_BELT_ID)?.version, "1.0.0");
        assert.deepEqual(idsOf(live.shareable()), [alphaId, gammaId].sort());

        live = await openLocalIndex(liveFile);
        assert.deepEqual(
          idsOf(live.all()),
          [alphaId, betaId, gammaId, deltaId, inspectId, exportId].sort(),
        );
        assert.deepEqual(idsOf(live.shareable()), [alphaId, gammaId].sort());
      },
    );

    await t.test(
      "stage 5: complete empty inventory withdraws tools without discarding search pages",
      async () => {
        const repopulate = await repopulatePersonalScopes({
          index: live,
          library: makeLibrary(finalBelts),
          servers: [
            {
              server: SERVER_NAME,
              inventory: completeServerInventory([]),
              mayBeSaved: true,
            },
          ],
        });
        assert.deepEqual(
          repopulate.sources.map((item) => item.status),
          ["refreshed", "refreshed"],
        );
        assert.equal(live.get(inspectId), undefined);
        assert.equal(live.get(exportId), undefined);
        assert.equal(live.get(SAVED_BELT_ID)?.version, "1.1.0");
        assert.equal(live.get(IMPORTED_BELT_ID)?.version, "1.0.0");
        assert.deepEqual(
          idsOf(live.all()),
          [
            alphaId,
            betaId,
            gammaId,
            deltaId,
            SAVED_BELT_ID,
            IMPORTED_BELT_ID,
          ].sort(),
        );
        assert.deepEqual(idsOf(live.shareable()), [alphaId, gammaId].sort());

        live = await openLocalIndex(liveFile);
        assert.equal(live.get(inspectId), undefined);
        assert.equal(live.get(exportId), undefined);
        assert.deepEqual(
          idsOf(live.all()),
          [alphaId, betaId, gammaId, deltaId].sort(),
        );
        assert.deepEqual(
          await readStoredIds(livePath),
          [alphaId, betaId, gammaId, deltaId].sort(),
        );
      },
    );

    await t.test(
      "stage 6: reopened live index matches a fresh empty index rebuilt from final evidence",
      async () => {
        const liveFinal = await repopulatePersonalScopes({
          index: live,
          library: makeLibrary(finalBelts),
          servers: [
            {
              server: SERVER_NAME,
              inventory: completeServerInventory([]),
              mayBeSaved: true,
            },
          ],
        });
        assert.deepEqual(
          liveFinal.sources.map((item) => item.status),
          ["refreshed", "refreshed"],
        );

        const fresh = await openLocalIndex(freshFile);
        assert.deepEqual(fresh.all(), []);
        await ingestSearchBatch(
          fresh,
          PUBLIC_SCOPE,
          firstPublicPage,
          PUBLIC_PERMISSIONS,
        );
        await ingestSearchBatch(
          fresh,
          PRIVATE_SCOPE,
          firstPrivatePage,
          PRIVATE_PERMISSIONS,
        );
        await ingestSearchBatch(
          fresh,
          PUBLIC_SCOPE,
          lastPublicPage,
          PUBLIC_PERMISSIONS,
        );
        await ingestSearchBatch(
          fresh,
          PRIVATE_SCOPE,
          lastPrivatePage,
          PRIVATE_PERMISSIONS,
        );
        const freshFinal = await repopulatePersonalScopes({
          index: fresh,
          library: makeLibrary(finalBelts),
          servers: [
            {
              server: SERVER_NAME,
              inventory: completeServerInventory([]),
              mayBeSaved: true,
            },
          ],
        });
        assert.deepEqual(
          freshFinal.sources.map((item) => item.status),
          ["refreshed", "refreshed"],
        );

        assert.deepEqual(byIdentity(live.all()), byIdentity(fresh.all()));
        assert.deepEqual(
          byIdentity(live.shareable()),
          byIdentity(fresh.shareable()),
        );
        assert.deepEqual(
          await readStoredIds(livePath),
          await readStoredIds(freshPath),
        );
      },
    );
  });
});

test("memory-only personal server tools and unreadable library preserve state without affecting search pages", async () => {
  await withWorkspace(async (folder) => {
    const indexPath = path.join(folder, "ephemeral-server.json");
    const indexFile = nodeIndexFile(indexPath);
    const repo = "github.com/example-org/unrelated-skills";
    const repoPath = "skills/unrelated-public";
    const searchEntryId = skillId(repo, repoPath);
    const ephemeralToolId = toolEntryId("local-ephemeral", "summarize");

    const index = await openLocalIndex(indexFile);
    await ingestSearchBatch(
      index,
      PUBLIC_SCOPE,
      combineSearchResults({
        found: [
          {
            source: "catalog-x",
            more: false,
            results: [
              makeListing("catalog-x", "https://catalog-x.example/unrelated", {
                name: "Unrelated public",
                repo,
                path: repoPath,
                description: "Must survive every personal refresh.",
                sourceVersion: "1.0.0",
              }),
            ],
          },
        ],
        skipped: [],
      }),
      PUBLIC_PERMISSIONS,
    );

    const seeded = await repopulatePersonalScopes({
      index,
      library: makeLibrary([makeBelt("saved", SAVED_BELT_NAME, "1.0.0")]),
      servers: [
        {
          server: "local-ephemeral",
          inventory: completeServerInventory([
            {
              name: "summarize",
              description: "Memory-only local tool.",
              fingerprint: FINGERPRINT_A,
            },
          ]),
          mayBeSaved: false,
        },
      ],
    });
    assert.deepEqual(
      seeded.sources.map((item) => item.status),
      ["refreshed", "refreshed"],
    );
    assert.deepEqual(
      idsOf(index.all()),
      [searchEntryId, SAVED_BELT_ID, ephemeralToolId].sort(),
    );
    assert.deepEqual(idsOf(index.shareable()), [searchEntryId]);
    assert.deepEqual(await readStoredIds(indexPath), [searchEntryId]);

    const preserved = await repopulatePersonalScopes({
      index,
      library: makeLibrary([], [{ id: "bad-belt", reason: "corrupt yaml" }]),
      servers: [
        {
          server: "local-ephemeral",
          inventory: unavailableServerInventory("not connected"),
          mayBeSaved: false,
        },
      ],
    });
    assert.deepEqual(
      preserved.sources.map((item) => item.status),
      ["preserved", "preserved"],
    );
    assert.deepEqual(
      idsOf(index.all()),
      [searchEntryId, SAVED_BELT_ID, ephemeralToolId].sort(),
    );

    const withdrawn = await repopulatePersonalScopes({
      index,
      library: makeLibrary([]),
      servers: [
        {
          server: "local-ephemeral",
          inventory: completeServerInventory([]),
          mayBeSaved: false,
        },
      ],
    });
    assert.deepEqual(
      withdrawn.sources.map((item) => item.status),
      ["refreshed", "refreshed"],
    );
    assert.deepEqual(idsOf(index.all()), [searchEntryId]);
    assert.deepEqual(idsOf(index.shareable()), [searchEntryId]);

    const reopened = await openLocalIndex(indexFile);
    assert.deepEqual(idsOf(reopened.all()), [searchEntryId]);
    assert.deepEqual(idsOf(reopened.shareable()), [searchEntryId]);
  });
});
