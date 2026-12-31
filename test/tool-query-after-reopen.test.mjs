import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  refreshServerToolIndex,
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";

const oldAlphaFp =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const newAlphaFp =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

async function withIndexFile(run) {
  const rawFolder = await mkdtemp(
    path.join(os.tmpdir(), "tool-query-after-reopen-"),
  );
  const folder = await realpath(rawFolder);
  try {
    const filename = path.join(folder, "local-index.json");
    await run(filename, nodeIndexFile(filename));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function makePublicSkill() {
  return entryFromListing(
    {
      name: "pdf-skill",
      listingUrl: "https://example.invalid/skills/pdf-skill",
      sources: ["example-list"],
      description: "Extract PDF documents for quick review.",
      repo: "github.com/example-org/example-skills",
      path: "skills/pdf-skill",
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
}

test("task and kind queries reflect saved inventory replacement, unavailability, and removal after reopen", async () => {
  await withIndexFile(async (_filename, file) => {
    const alphaInspectId = toolEntryId("alpha", "inspect");
    const betaInspectId = toolEntryId("beta", "inspect");
    const betaReportId = toolEntryId("beta", "report");
    const skill = makePublicSkill();

    // Seed two servers sharing tool name "inspect" with different task descriptions,
    // an unrelated tool on "beta", and a public skill to confirm kind filtering.
    const initial = await openLocalIndex(file);
    await initial.add("skills", [skill]);

    const firstAlpha = await refreshServerToolIndex({
      index: initial,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "inspect",
            description:
              "Extract PDF documents and archive text. Use when organizing folders.",
            fingerprint: oldAlphaFp,
          },
        ],
      },
    });
    const firstBeta = await refreshServerToolIndex({
      index: initial,
      server: "beta",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "inspect",
            description:
              "Audit security vulnerabilities and check secret permissions. Use when checking releases.",
          },
          {
            name: "report",
            description:
              "Analyze CSV dataset metrics and statistics. Use when preparing weekly reports.",
          },
        ],
      },
    });

    assert.equal(firstAlpha.status, "refreshed");
    assert.equal(firstBeta.status, "refreshed");
    assert.notEqual(alphaInspectId, betaInspectId);

    // Reopen a fresh handle after the initial refresh.
    const afterInitial = await openLocalIndex(file);
    assert.deepEqual(afterInitial.shareable(), [skill]);

    const alphaInitialSession = startLocalQuery(afterInitial, {
      filters: { task: "extract pdf", kind: "tool" },
    });
    assert.deepEqual(
      alphaInitialSession.result.hits.map((hit) => hit.id),
      [alphaInspectId],
    );
    const alphaInitialDetail = alphaInitialSession.details(alphaInspectId);
    assert.ok(alphaInitialDetail);
    assert.equal(alphaInitialDetail.name, "inspect");
    assert.deepEqual(alphaInitialDetail.kind, {
      value: "tool",
      origin: "stated",
    });
    assert.deepEqual(alphaInitialDetail.sources, {
      value: ["alpha"],
      origin: "stated",
    });
    assert.equal(alphaInitialDetail.version, oldAlphaFp);
    assert.equal(alphaInitialDetail.private, true);
    assert.equal(alphaInitialDetail.mayBeSaved, true);
    assert.deepEqual(alphaInitialDetail.category, {
      value: "documents-and-files",
      origin: "worked-out",
    });
    assert.equal(alphaInitialDetail.tasks?.origin, "worked-out");
    assert.deepEqual(alphaInitialDetail.tasks?.value, [
      { verb: "extract", object: "PDF documents and archive text" },
    ]);
    assert.deepEqual(alphaInitialDetail.useCases, {
      value: ["organizing folders"],
      origin: "worked-out",
    });
    assert.equal(
      alphaInitialSession.details(betaInspectId)?.sources.value[0],
      "beta",
    );

    // Stored record is not mutated with inferred labels.
    assert.equal(afterInitial.get(alphaInspectId)?.category, undefined);
    assert.equal(afterInitial.get(alphaInspectId)?.tasks, undefined);
    assert.equal(afterInitial.get(alphaInspectId)?.useCases, undefined);

    const betaInitialSession = startLocalQuery(afterInitial, {
      filters: { task: "audit security", kind: "tool" },
    });
    assert.deepEqual(
      betaInitialSession.result.hits.map((hit) => hit.id),
      [betaInspectId],
    );
    const betaInitialDetail = betaInitialSession.details(betaInspectId);
    assert.ok(betaInitialDetail);
    assert.equal(betaInitialDetail.name, "inspect");
    assert.deepEqual(betaInitialDetail.sources, {
      value: ["beta"],
      origin: "stated",
    });
    assert.equal(betaInitialDetail.version, undefined);
    assert.deepEqual(betaInitialDetail.category, {
      value: "security",
      origin: "worked-out",
    });
    assert.equal(betaInitialDetail.tasks?.origin, "worked-out");
    assert.equal(betaInitialDetail.tasks?.value[0]?.verb, "audit");

    // Skill with matching task is excluded by kind: "tool" and still found under kind: "skill".
    const skillSession = startLocalQuery(afterInitial, {
      filters: { task: "extract pdf", kind: "skill" },
    });
    assert.deepEqual(
      skillSession.result.hits.map((hit) => hit.id),
      [skill.id],
    );

    // Replace alpha's "inspect" description without changing its name.
    const replaced = await refreshServerToolIndex({
      index: afterInitial,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "inspect",
            description:
              "Summarize email messages and draft customer reply. Use when handling support.",
            fingerprint: newAlphaFp,
          },
        ],
      },
    });
    assert.equal(replaced.status, "refreshed");

    const afterReplace = await openLocalIndex(file);
    const oldTaskAfterReplace = startLocalQuery(afterReplace, {
      filters: { task: "extract pdf", kind: "tool" },
    });
    assert.equal(oldTaskAfterReplace.result.total, 0);
    assert.deepEqual(oldTaskAfterReplace.result.hits, []);

    const newTaskAfterReplace = startLocalQuery(afterReplace, {
      filters: { task: "summarize email", kind: "tool" },
    });
    assert.deepEqual(
      newTaskAfterReplace.result.hits.map((hit) => hit.id),
      [alphaInspectId],
    );
    const replacedDetail = newTaskAfterReplace.details(alphaInspectId);
    assert.ok(replacedDetail);
    assert.equal(replacedDetail.name, "inspect");
    assert.deepEqual(replacedDetail.sources, {
      value: ["alpha"],
      origin: "stated",
    });
    assert.equal(replacedDetail.version, newAlphaFp);
    assert.deepEqual(replacedDetail.category, {
      value: "communication",
      origin: "worked-out",
    });
    assert.equal(replacedDetail.tasks?.origin, "worked-out");
    assert.deepEqual(replacedDetail.tasks?.value, [
      { verb: "summarize", object: "email messages and draft customer reply" },
    ]);
    assert.deepEqual(replacedDetail.useCases, {
      value: ["handling support"],
      origin: "worked-out",
    });

    // Make alpha's inventory unavailable; the updated entry must survive reopen.
    const preserved = await refreshServerToolIndex({
      index: afterReplace,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "unavailable",
        reason: "server offline",
      },
    });
    assert.deepEqual(preserved, {
      status: "preserved",
      scope: toolIndexScope("alpha"),
      reason: "server offline",
    });

    const afterUnavailable = await openLocalIndex(file);
    const newTaskAfterUnavailable = startLocalQuery(afterUnavailable, {
      filters: { task: "summarize email", kind: "tool" },
    });
    assert.deepEqual(
      newTaskAfterUnavailable.result.hits.map((hit) => hit.id),
      [alphaInspectId],
    );
    assert.equal(
      newTaskAfterUnavailable.details(alphaInspectId)?.version,
      newAlphaFp,
    );
    assert.deepEqual(newTaskAfterUnavailable.details(alphaInspectId)?.sources, {
      value: ["alpha"],
      origin: "stated",
    });
    assert.equal(
      startLocalQuery(afterUnavailable, {
        filters: { task: "extract pdf", kind: "tool" },
      }).result.total,
      0,
    );

    // Supply an empty complete inventory for alpha; alpha's tool disappears while
    // beta's shared-name tool, beta's unrelated tool, and the skill stay discoverable.
    const cleared = await refreshServerToolIndex({
      index: afterUnavailable,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [],
      },
    });
    assert.deepEqual(cleared, {
      status: "refreshed",
      scope: toolIndexScope("alpha"),
      entries: [],
    });

    const afterClear = await openLocalIndex(file);
    assert.equal(
      startLocalQuery(afterClear, {
        filters: { task: "summarize email", kind: "tool" },
      }).result.total,
      0,
    );
    assert.equal(
      startLocalQuery(afterClear, {
        filters: { task: "extract pdf", kind: "tool" },
      }).result.total,
      0,
    );

    const betaAfterClear = startLocalQuery(afterClear, {
      filters: { task: "audit security", kind: "tool" },
    });
    assert.deepEqual(
      betaAfterClear.result.hits.map((hit) => hit.id),
      [betaInspectId],
    );
    assert.equal(betaAfterClear.details(alphaInspectId), undefined);
    assert.deepEqual(betaAfterClear.details(betaInspectId)?.sources, {
      value: ["beta"],
      origin: "stated",
    });
    assert.deepEqual(betaAfterClear.details(betaInspectId)?.category, {
      value: "security",
      origin: "worked-out",
    });

    const unrelatedToolSession = startLocalQuery(afterClear, {
      filters: { task: "analyze csv", kind: "tool" },
    });
    assert.deepEqual(
      unrelatedToolSession.result.hits.map((hit) => hit.id),
      [betaReportId],
    );
    const unrelatedDetail = unrelatedToolSession.details(betaReportId);
    assert.ok(unrelatedDetail);
    assert.equal(unrelatedDetail.name, "report");
    assert.deepEqual(unrelatedDetail.sources, {
      value: ["beta"],
      origin: "stated",
    });
    assert.deepEqual(unrelatedDetail.category, {
      value: "data-and-analysis",
      origin: "worked-out",
    });
    assert.equal(unrelatedDetail.tasks?.origin, "worked-out");
    assert.equal(unrelatedDetail.tasks?.value[0]?.verb, "analyze");

    assert.deepEqual(
      startLocalQuery(afterClear, {
        filters: { task: "extract pdf", kind: "skill" },
      }).result.hits.map((hit) => hit.id),
      [skill.id],
    );
    assert.deepEqual(afterClear.shareable(), [skill]);
  });
});

test("replacing a saved tool with a non-saveable inventory removes old task hits after reopen", async () => {
  await withIndexFile(async (_filename, file) => {
    const alphaInspectId = toolEntryId("alpha", "inspect");

    const initial = await openLocalIndex(file);
    await refreshServerToolIndex({
      index: initial,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "inspect",
            description: "Extract PDF documents and archive text.",
          },
        ],
      },
    });

    const live = await openLocalIndex(file);
    await refreshServerToolIndex({
      index: live,
      server: "alpha",
      mayBeSaved: false,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "inspect",
            description: "Summarize email messages.",
          },
        ],
      },
    });

    // In-memory handle sees the new non-saveable task only.
    assert.equal(
      startLocalQuery(live, {
        filters: { task: "extract pdf", kind: "tool" },
      }).result.total,
      0,
    );
    assert.deepEqual(
      startLocalQuery(live, {
        filters: { task: "summarize email", kind: "tool" },
      }).result.hits.map((hit) => hit.id),
      [alphaInspectId],
    );

    // Reopened handle has neither the stale saved task nor the memory-only task.
    const reopened = await openLocalIndex(file);
    assert.equal(
      startLocalQuery(reopened, {
        filters: { task: "extract pdf", kind: "tool" },
      }).result.total,
      0,
    );
    assert.equal(
      startLocalQuery(reopened, {
        filters: { task: "summarize email", kind: "tool" },
      }).result.total,
      0,
    );
  });
});
