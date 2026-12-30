import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const makeSkill = (id, options = {}) => ({
  id,
  name: options.name ?? id,
  kind: { value: "skill", origin: "stated" },
  sources: { value: options.sources ?? ["default-source"], origin: "stated" },
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.version === undefined ? {} : { version: options.version }),
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
  ...(options.sourceTags === undefined
    ? {}
    : { sourceTags: options.sourceTags }),
});

async function withTempIndex(run) {
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-private-retire-")),
  );
  const indexPath = path.join(dir, "index.json");
  try {
    await run(indexPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("retiring two private scopes preserves sticky privacy and restores public-only fields and sources", async () => {
  await withTempIndex(async (indexPath) => {
    const file = nodeIndexFile(indexPath);
    let index = await openLocalIndex(file);

    const sharedId =
      'skill:["repo","github.com/example-org/kit","skills/shared"]';
    const controlPublicId =
      'skill:["repo","github.com/example-org/kit","skills/control-public"]';
    const controlPrivateAId =
      'skill:["repo","github.com/example-org/kit","skills/control-private-a"]';
    const controlPrivateBId =
      'skill:["repo","github.com/example-org/kit","skills/control-private-b"]';

    const publicScope = "scope:public";
    const privateScopeA = "scope:private-a";
    const privateScopeB = "scope:private-b";
    const controlPublicScope = "scope:control-public";

    await index.add(controlPublicScope, [
      makeSkill(controlPublicId, {
        name: "control-public",
        sources: ["control-public-source"],
        version: "1.0.0",
        description: "Independent public control.",
        sourceTags: ["controlpublic"],
        private: false,
      }),
    ]);

    await index.add(publicScope, [
      makeSkill(sharedId, {
        name: "shared-skill",
        sources: ["public-source"],
        version: "1.0.0",
        description: "Public skill description.",
        sourceTags: ["publictag"],
        private: false,
      }),
    ]);
    await index.add(privateScopeA, [
      makeSkill(sharedId, {
        name: "shared-skill",
        sources: ["private-a-source"],
        version: "1.0.0",
        description: "Private A description.",
        sourceTags: ["privateatag"],
        private: true,
      }),
      makeSkill(controlPrivateAId, {
        name: "control-private-a",
        sources: ["private-a-control-source"],
        version: "1.0.0",
        description: "Private A control.",
        private: true,
      }),
    ]);
    await index.add(privateScopeB, [
      makeSkill(sharedId, {
        name: "shared-skill",
        sources: ["private-b-source"],
        version: "1.0.0",
        description: "Private B description.",
        sourceTags: ["privatebtag"],
        private: true,
      }),
      makeSkill(controlPrivateBId, {
        name: "control-private-b",
        sources: ["private-b-control-source"],
        version: "1.0.0",
        description: "Private B control.",
        private: true,
      }),
    ]);

    // Initial state: shared identity is private and combines all three scopes.
    assert.deepEqual(
      index.all().map((entry) => entry.id),
      [controlPrivateAId, controlPrivateBId, controlPublicId, sharedId].sort(),
    );
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [controlPublicId],
    );
    const initial = index.get(sharedId);
    assert.ok(initial);
    assert.equal(initial.private, true);
    assert.deepEqual(initial.sources.value, [
      "public-source",
      "private-a-source",
      "private-b-source",
    ]);
    assert.equal(initial.description, "Private B description.");
    assert.deepEqual(initial.sourceTags, ["privatebtag"]);

    const outsidePublicInitial = index.getOutsideScope(publicScope, sharedId);
    assert.ok(outsidePublicInitial);
    assert.equal(outsidePublicInitial.private, true);
    assert.deepEqual(outsidePublicInitial.sources.value, [
      "private-a-source",
      "private-b-source",
    ]);
    assert.deepEqual(
      index.getOutsideScope(privateScopeA, sharedId)?.sources.value,
      ["public-source", "private-b-source"],
    );
    assert.deepEqual(
      index.getOutsideScope(privateScopeB, sharedId)?.sources.value,
      ["public-source", "private-a-source"],
    );

    // Step 1: refresh the first private scope away.
    await index.refresh(privateScopeA, []);

    const checkAfterFirstRefresh = (view, label) => {
      assert.deepEqual(
        view.all().map((entry) => entry.id),
        [controlPrivateBId, controlPublicId, sharedId].sort(),
        `${label}: all()`,
      );
      assert.deepEqual(
        view.shareable().map((entry) => entry.id),
        [controlPublicId],
        `${label}: shareable()`,
      );
      assert.equal(
        view.get(controlPrivateAId),
        undefined,
        `${label}: first private control removed`,
      );

      const shared = view.get(sharedId);
      assert.ok(shared, `${label}: shared entry retained`);
      assert.equal(shared.private, true, `${label}: sticky privacy retained`);
      assert.deepEqual(
        shared.sources.value,
        ["public-source", "private-b-source"],
        `${label}: sources reflect remaining scopes`,
      );
      assert.equal(shared.description, "Private B description.");
      assert.deepEqual(shared.sourceTags, ["privatebtag"]);

      const outsidePublic = view.getOutsideScope(publicScope, sharedId);
      assert.ok(outsidePublic, `${label}: outside public sees private B`);
      assert.equal(outsidePublic.private, true);
      assert.deepEqual(outsidePublic.sources.value, ["private-b-source"]);

      const outsidePrivateB = view.getOutsideScope(privateScopeB, sharedId);
      assert.ok(outsidePrivateB, `${label}: outside private B sees public`);
      assert.equal(outsidePrivateB.private, true);
      assert.deepEqual(outsidePrivateB.sources.value, ["public-source"]);
      assert.equal(outsidePrivateB.description, "Public skill description.");
      assert.deepEqual(outsidePrivateB.sourceTags, ["publictag"]);

      const outsidePrivateA = view.getOutsideScope(privateScopeA, sharedId);
      assert.ok(outsidePrivateA);
      assert.equal(outsidePrivateA.private, true);
      assert.deepEqual(outsidePrivateA.sources.value, [
        "public-source",
        "private-b-source",
      ]);
    };

    checkAfterFirstRefresh(index, "after refreshing first private scope");

    // Step 2: reopen the temporary index from disk.
    index = await openLocalIndex(file);
    checkAfterFirstRefresh(index, "after reopen");

    const diskAfterFirst = await readFile(indexPath, "utf8");
    assert.equal(diskAfterFirst.includes("private-a-source"), false);
    assert.equal(diskAfterFirst.includes("privateatag"), false);
    assert.equal(diskAfterFirst.includes("control-private-a"), false);

    // Step 3: retire the second private scope.
    await index.replaceScope(privateScopeB, []);

    const checkAfterSecondRetire = (view, label) => {
      assert.deepEqual(
        view.all().map((entry) => entry.id),
        [controlPublicId, sharedId].sort(),
        `${label}: all()`,
      );
      assert.deepEqual(
        view.shareable().map((entry) => entry.id),
        [controlPublicId],
        `${label}: shareable() keeps only the public control under sticky privacy`,
      );
      assert.equal(
        view.get(controlPrivateBId),
        undefined,
        `${label}: second private control removed`,
      );

      const shared = view.get(sharedId);
      assert.ok(shared, `${label}: surviving public copy remains`);
      assert.equal(shared.private, true, `${label}: sticky privacy remains`);
      assert.deepEqual(shared.sources.value, ["public-source"]);
      assert.equal(shared.description, "Public skill description.");
      assert.deepEqual(shared.sourceTags, ["publictag"]);
      assert.equal(shared.version, "1.0.0");

      assert.equal(
        view.getOutsideScope(publicScope, sharedId),
        undefined,
        `${label}: no other scope remains outside public`,
      );
      assert.deepEqual(
        view.getOutsideScope(privateScopeA, sharedId)?.sources.value,
        ["public-source"],
      );
      assert.equal(
        view.getOutsideScope(privateScopeB, sharedId)?.description,
        "Public skill description.",
      );
      assert.deepEqual(
        view.getOutsideScope(privateScopeB, sharedId)?.sourceTags,
        ["publictag"],
      );
      assert.equal(
        view.getOutsideScope(privateScopeB, sharedId)?.private,
        true,
      );
    };

    checkAfterSecondRetire(index, "after retiring second private scope");

    index = await openLocalIndex(file);
    checkAfterSecondRetire(index, "after second reopen");

    const diskAfterSecond = await readFile(indexPath, "utf8");
    assert.equal(diskAfterSecond.includes("private-b-source"), false);
    assert.equal(diskAfterSecond.includes("privatebtag"), false);
    assert.equal(diskAfterSecond.includes("control-private-b"), false);

    // Step 4: clear the final public scope; shared skill disappears while control remains.
    await index.refresh(publicScope, []);
    assert.equal(index.get(sharedId), undefined);
    assert.equal(index.getOutsideScope(publicScope, sharedId), undefined);
    assert.equal(index.getOutsideScope(privateScopeA, sharedId), undefined);
    assert.equal(index.getOutsideScope(privateScopeB, sharedId), undefined);
    assert.deepEqual(
      index.all().map((entry) => entry.id),
      [controlPublicId],
    );
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [controlPublicId],
    );

    const reopenedEmpty = await openLocalIndex(file);
    assert.equal(reopenedEmpty.get(sharedId), undefined);
    assert.deepEqual(
      reopenedEmpty.all().map((entry) => entry.id),
      [controlPublicId],
    );
    assert.deepEqual(
      reopenedEmpty.shareable().map((entry) => entry.id),
      [controlPublicId],
    );

    const diskFinal = await readFile(indexPath, "utf8");
    assert.equal(diskFinal.includes('"public-source"'), false);
    assert.equal(diskFinal.includes('"publictag"'), false);
    assert.equal(diskFinal.includes("skills/shared"), false);
  });
});

test("retiring two private scopes with reversed insertion order and independent controls", async () => {
  await withTempIndex(async (indexPath) => {
    const file = nodeIndexFile(indexPath);
    let index = await openLocalIndex(file);

    const sharedId =
      'skill:["repo","github.com/example-org/rev","skills/shared"]';
    const controlPublicId =
      'skill:["repo","github.com/example-org/rev","skills/control-public"]';
    const controlPrivateId =
      'skill:["repo","github.com/example-org/rev","skills/control-private"]';

    const publicScope = "scope:rev-public";
    const privateScopeA = "scope:rev-private-a";
    const privateScopeB = "scope:rev-private-b";
    const controlPublicScope = "scope:rev-control-public";
    const controlPrivateScope = "scope:rev-control-private";

    // Distinct control entries in independent scopes.
    await index.add(controlPublicScope, [
      makeSkill(controlPublicId, {
        name: "rev-control-public",
        sources: ["rev-control-public-source"],
        private: false,
      }),
    ]);
    await index.add(controlPrivateScope, [
      makeSkill(controlPrivateId, {
        name: "rev-control-private",
        sources: ["rev-control-private-source"],
        private: true,
      }),
    ]);

    // Reversed insertion order: private B, then private A, then public.
    await index.add(privateScopeB, [
      makeSkill(sharedId, {
        name: "rev-shared",
        sources: ["rev-private-b-source"],
        version: "2.0.0",
        description: "Reversed private B description.",
        sourceTags: ["revprivateb"],
        private: true,
      }),
    ]);
    await index.add(privateScopeA, [
      makeSkill(sharedId, {
        name: "rev-shared",
        sources: ["rev-private-a-source"],
        version: "2.0.0",
        description: "Reversed private A description.",
        sourceTags: ["revprivatea"],
        private: true,
      }),
    ]);
    await index.add(publicScope, [
      makeSkill(sharedId, {
        name: "rev-shared",
        sources: ["rev-public-source"],
        version: "2.0.0",
        description: "Reversed public description.",
        sourceTags: ["revpublic"],
        private: false,
      }),
    ]);

    // Initial check: public is last so its description/tags win merge, but privacy is true.
    assert.deepEqual(
      index.all().map((entry) => entry.id),
      [controlPrivateId, controlPublicId, sharedId].sort(),
    );
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [controlPublicId],
    );
    assert.equal(index.get(sharedId)?.private, true);
    assert.deepEqual(index.get(sharedId)?.sources.value, [
      "rev-private-b-source",
      "rev-private-a-source",
      "rev-public-source",
    ]);
    assert.equal(
      index.get(sharedId)?.description,
      "Reversed public description.",
    );
    assert.deepEqual(index.get(sharedId)?.sourceTags, ["revpublic"]);
    assert.deepEqual(
      index.getOutsideScope(publicScope, sharedId)?.sources.value,
      ["rev-private-b-source", "rev-private-a-source"],
    );
    assert.equal(index.getOutsideScope(publicScope, sharedId)?.private, true);
    assert.deepEqual(
      index.getOutsideScope(privateScopeB, sharedId)?.sources.value,
      ["rev-private-a-source", "rev-public-source"],
    );
    assert.deepEqual(
      index.getOutsideScope(privateScopeA, sharedId)?.sources.value,
      ["rev-private-b-source", "rev-public-source"],
    );

    // Refresh first private scope (B) away, then reopen.
    await index.refresh(privateScopeB, []);
    index = await openLocalIndex(file);

    assert.equal(index.get(sharedId)?.private, true);
    assert.deepEqual(index.get(sharedId)?.sources.value, [
      "rev-private-a-source",
      "rev-public-source",
    ]);
    assert.deepEqual(
      index.getOutsideScope(publicScope, sharedId)?.sources.value,
      ["rev-private-a-source"],
    );
    assert.deepEqual(
      index.getOutsideScope(privateScopeA, sharedId)?.sources.value,
      ["rev-public-source"],
    );
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [controlPublicId],
    );
    assert.equal(index.get(controlPrivateId)?.private, true);
    assert.equal(index.get(controlPublicId)?.private, false);

    // Retire second private scope (A).
    await index.replaceScope(privateScopeA, []);

    const surviving = index.get(sharedId);
    assert.ok(surviving);
    assert.equal(surviving.private, true);
    assert.deepEqual(surviving.sources.value, ["rev-public-source"]);
    assert.equal(surviving.description, "Reversed public description.");
    assert.deepEqual(surviving.sourceTags, ["revpublic"]);
    assert.equal(index.getOutsideScope(publicScope, sharedId), undefined);
    assert.deepEqual(
      index.getOutsideScope(privateScopeA, sharedId)?.sources.value,
      ["rev-public-source"],
    );
    assert.deepEqual(
      index.getOutsideScope(privateScopeB, sharedId)?.sources.value,
      ["rev-public-source"],
    );
    assert.deepEqual(
      index.all().map((entry) => entry.id),
      [controlPrivateId, controlPublicId, sharedId].sort(),
    );
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [controlPublicId],
    );

    const diskAfterPrivateRetired = await readFile(indexPath, "utf8");
    assert.equal(
      diskAfterPrivateRetired.includes("rev-private-a-source"),
      false,
    );
    assert.equal(
      diskAfterPrivateRetired.includes("rev-private-b-source"),
      false,
    );
    assert.equal(diskAfterPrivateRetired.includes("revprivatea"), false);
    assert.equal(diskAfterPrivateRetired.includes("revprivateb"), false);

    // Clear the final public scope; shared skill disappears and both independent controls survive.
    await index.refresh(publicScope, []);
    index = await openLocalIndex(file);

    assert.equal(index.get(sharedId), undefined);
    assert.equal(index.getOutsideScope(publicScope, sharedId), undefined);
    assert.deepEqual(
      index.all().map((entry) => entry.id),
      [controlPrivateId, controlPublicId].sort(),
    );
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [controlPublicId],
    );
    assert.equal(index.get(controlPrivateId)?.private, true);
    assert.equal(index.get(controlPublicId)?.private, false);
  });
});
