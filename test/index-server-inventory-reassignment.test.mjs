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
} from "../packages/core/src/tool-index-refresh.ts";

const fingerprint = `sha256:${"c".repeat(64)}`;

async function withIndexFile(run) {
  const rawFolder = await mkdtemp(
    path.join(os.tmpdir(), "index-server-inventory-reassignment-"),
  );
  const folder = await realpath(rawFolder);
  try {
    const filename = path.join(folder, "local-index.json");
    await run(nodeIndexFile(filename));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function unrelatedEntries() {
  const skill = entryFromListing(
    {
      name: "release-notes",
      listingUrl: "https://example.invalid/skills/release-notes",
      sources: ["public-catalog"],
      description: "Prepare release notes from project changes.",
      repo: "github.com/example-org/public-skills",
      path: "skills/release-notes",
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
  const belt = {
    id: "belt:saved:release-helper",
    name: "Release helper",
    description: "Coordinate a release checklist.",
    version: "1.0.0",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["saved-belt"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  return { belt, skill };
}

function complete(description, mayBeSaved) {
  return {
    inventory: {
      status: "complete",
      tools: [{ name: "inspect", description, fingerprint }],
    },
    mayBeSaved,
  };
}

function unavailable(mayBeSaved) {
  return {
    inventory: { status: "unavailable", reason: "local server offline" },
    mayBeSaved,
  };
}

function refresh(index, server, result) {
  return refreshServerToolIndex({ index, server, ...result });
}

function matchingTool(index, description) {
  const query = startLocalQuery(index, { text: description, limit: 10 });
  return query.result.hits.map((hit) => ({
    id: hit.id,
    detail: query.details(hit.id),
  }));
}

test("tool reassignment preserves server identities across complete and unavailable inventories", async () => {
  await withIndexFile(async (file) => {
    const alphaId = toolEntryId("alpha", "inspect");
    const betaId = toolEntryId("beta", "inspect");
    const alphaDescription = "Inspect amber deployment manifests for alpha.";
    const betaDescription = "Inspect cobalt deployment manifests for beta.";
    const { belt, skill } = unrelatedEntries();

    let index = await openLocalIndex(file);
    await index.add("unrelated", [skill, belt]);
    await refresh(index, "alpha", complete(alphaDescription, true));

    // The former server is unavailable before the destination is first observed.
    assert.equal(
      (await refresh(index, "alpha", unavailable(true))).status,
      "preserved",
    );
    await refresh(index, "beta", complete(betaDescription, false));
    let overlap = index;
    assert.deepEqual(
      matchingTool(overlap, "amber alpha").map(({ id, detail }) => [
        id,
        detail?.description,
        detail?.version,
      ]),
      [[alphaId, alphaDescription, fingerprint]],
    );
    assert.deepEqual(
      matchingTool(overlap, "cobalt beta").map(({ id, detail }) => [
        id,
        detail?.description,
        detail?.version,
      ]),
      [[betaId, betaDescription, fingerprint]],
    );
    assert.notEqual(alphaId, betaId);
    assert.deepEqual(overlap.shareable(), [belt, skill]);
    const afterEphemeralReopen = await openLocalIndex(file);
    assert.equal(
      afterEphemeralReopen.get(alphaId)?.description,
      alphaDescription,
    );
    assert.equal(afterEphemeralReopen.get(betaId), undefined);

    // Persist beta, keep alpha through unavailability, then remove alpha only
    // when its complete inventory says the tool is gone.
    index = await openLocalIndex(file);
    await refresh(index, "beta", complete(betaDescription, true));
    await refresh(index, "alpha", unavailable(true));
    overlap = await openLocalIndex(file);
    assert.equal(overlap.get(alphaId)?.description, alphaDescription);
    assert.equal(overlap.get(betaId)?.description, betaDescription);
    assert.equal(overlap.get(alphaId)?.version, fingerprint);
    assert.equal(overlap.get(betaId)?.version, fingerprint);
    assert.deepEqual(overlap.shareable(), [belt, skill]);

    index = await openLocalIndex(file);
    await refresh(index, "alpha", {
      inventory: { status: "complete", tools: [] },
      mayBeSaved: true,
    });
    await refresh(index, "beta", unavailable(true));
    let afterRemoval = await openLocalIndex(file);
    assert.equal(afterRemoval.get(alphaId), undefined);
    assert.equal(afterRemoval.get(betaId)?.description, betaDescription);
    assert.equal(afterRemoval.get(betaId)?.version, fingerprint);
    assert.deepEqual(afterRemoval.shareable(), [belt, skill]);

    // Move back. Complete alpha is session only; complete beta still retains its
    // saved entry while unavailable, then loses it on a complete empty refresh.
    index = await openLocalIndex(file);
    await refresh(index, "alpha", complete(alphaDescription, false));
    await refresh(index, "beta", unavailable(true));
    overlap = index;
    assert.equal(overlap.get(alphaId)?.description, alphaDescription);
    assert.equal(overlap.get(alphaId)?.version, fingerprint);
    assert.equal(overlap.get(betaId)?.description, betaDescription);
    assert.equal(overlap.get(betaId)?.version, fingerprint);
    assert.deepEqual(overlap.shareable(), [belt, skill]);
    const afterSessionOnlyAlpha = await openLocalIndex(file);
    assert.equal(afterSessionOnlyAlpha.get(alphaId), undefined);
    assert.equal(
      afterSessionOnlyAlpha.get(betaId)?.description,
      betaDescription,
    );

    index = await openLocalIndex(file);
    await refresh(index, "alpha", complete(alphaDescription, true));
    await refresh(index, "beta", unavailable(true));
    index = await openLocalIndex(file);
    await refresh(index, "beta", {
      inventory: { status: "complete", tools: [] },
      mayBeSaved: true,
    });
    afterRemoval = await openLocalIndex(file);
    assert.equal(afterRemoval.get(alphaId)?.description, alphaDescription);
    assert.equal(afterRemoval.get(alphaId)?.version, fingerprint);
    assert.equal(afterRemoval.get(betaId), undefined);
    assert.deepEqual(afterRemoval.shareable(), [belt, skill]);
  });
});
