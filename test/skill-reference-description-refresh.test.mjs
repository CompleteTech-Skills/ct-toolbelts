import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/synthetic-skills";
const commitAuthor = "Fixture <fixture@example.invalid> 1700000000 +0000";
const skillName = "guide";
const siblingName = "guide-notes";
const primaryRef = "references/checklist.md";
const secondaryRef = "references/appendix.md";

const sharedReferences = {
  [primaryRef]: "SHARED_CHECKLIST_SENTINEL: Verify items in order.\n",
  [secondaryRef]: "SHARED_APPENDIX_SENTINEL: Keep reference notes brief.\n",
};
const siblingReferences = {
  [primaryRef]: "SIBLING_CHECKLIST_SENTINEL: Separate sibling checklist.\n",
};

const sharedBody = [
  "# Guide Instructions",
  "",
  "GUIDE_BODY_SENTINEL: Follow these complete steps only after loading.",
  "Do not inline references until explicitly requested.",
  "",
].join("\n");

const siblingBody = [
  "# Sibling Guide Notes",
  "",
  "SIBLING_BODY_SENTINEL: Unrelated sibling instructions.",
  "",
].join("\n");

function buildSkillMarkdown({
  name,
  frontMatterLines,
  body,
  newline = "\n",
  bom = "",
}) {
  const lines = ["---", `name: ${name}`, ...frontMatterLines, "---", body];
  return bom + lines.join("\n").replace(/\n/g, newline);
}

function makeSnapshotCommit(skills, message) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const makeTree = (entries) => {
    const bytes = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const makeBlob = (text) => objectId("blob", Buffer.from(text, "utf8"));

  const skillEntries = skills.map((skill) => {
    const refEntries = Object.entries(skill.files).map(([path, text]) => [
      "100644",
      path.slice("references/".length),
      makeBlob(text),
    ]);
    const refTree = makeTree(refEntries);
    const folderTree = makeTree([
      ["100644", "SKILL.md", makeBlob(skill.skillMd)],
      ["40000", "references", refTree],
    ]);
    return ["40000", skill.name, folderTree];
  });
  const skillsTree = makeTree(skillEntries);
  const rootTree = makeTree([["40000", "skills", skillsTree]]);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${commitAuthor}\ncommitter ${commitAuthor}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    git: { commit: commitBody.toString("base64"), trees },
    snapshotFor(skill) {
      return {
        repository,
        folder: `skills/${skill.name}`,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [
          {
            path: "SKILL.md",
            kind: "file",
            executable: false,
            bytes: Buffer.from(skill.skillMd, "utf8"),
          },
          ...Object.entries(skill.files).map(([path, text]) => ({
            path,
            kind: "file",
            executable: false,
            bytes: Buffer.from(text, "utf8"),
          })),
        ],
      };
    },
  };
}

function createFixtureHarness({
  rev1Skills,
  rev2Skills,
  sessionRoot,
  sessionId,
}) {
  const byName = new Map();
  for (const [name, delivered] of rev1Skills) {
    byName.set(name, delivered);
  }
  const loaded = new Set();
  const reader = createSkillReader((name) => loaded.has(name));

  const backend = {
    async search() {
      return [...byName.values()].map((skill) => skill.shown).join("\n");
    },
    async load(requestedName) {
      const skill = byName.get(requestedName);
      if (!skill) {
        return {
          status: "refused",
          message: `${requestedName} is not available in this fixture.`,
        };
      }
      loaded.add(requestedName);
      reader.add(skill);
      return {
        status: "loaded",
        items: [{ kind: "skill", name: requestedName, shown: skill.shown }],
      };
    },
    async unload(items) {
      for (const item of items) {
        if (item.kind === "skill") {
          loaded.delete(item.name);
          reader.remove(item.name);
        }
      }
    },
    async runTool() {
      throw new Error("No tools in this synthetic fixture");
    },
    async readSkill(name, file) {
      return reader.read(name, file);
    },
    async status() {
      return `Loaded skills: ${[...loaded].join(", ") || "none"}`;
    },
  };

  return {
    loaded,
    reader,
    selectRevision2(name) {
      const updated = rev2Skills.get(name);
      assert.ok(updated, `missing revision 2 for ${name}`);
      byName.set(name, updated);
    },
    async open() {
      const server = await createServer({
        backend,
        root: sessionRoot,
        sessionId,
      });
      let nextId = 1;
      const callRaw = async (toolName, args = {}) => {
        const response = await server.handle({
          jsonrpc: "2.0",
          id: nextId++,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        });
        assert.ok(response && "result" in response);
        return response.result;
      };
      const callOk = async (toolName, args = {}) => {
        const result = await callRaw(toolName, args);
        assert.equal(result.isError, undefined, result.content?.[0]?.text);
        assert.equal(result.content.length, 1);
        assert.equal(result.content[0].type, "text");
        return result.content[0].text;
      };
      const readState = async () =>
        (await openSession(sessionRoot, sessionId)).state;
      return { callRaw, callOk, readState };
    },
  };
}

function charCount(text) {
  return [...text].length;
}

function expectedInstructionsOutput(skillMd, folderPath, refPaths) {
  const normalized = skillMd.replace(/^\uFEFF/, "");
  return `${normalized}\n\nFolder: ${resolve(folderPath)}\nOther shipped files: ${refPaths.join(", ")}. Pass the file path as file to read one.`;
}

test("description-only to used transition refreshes front matter while unchanged references remain reachable", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "skill-ref-desc-refresh-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const cacheRoot = join(tempRoot, "cache");
  const sessionRoot = join(tempRoot, "sessions");

  const rev1GuideMd = buildSkillMarkdown({
    name: skillName,
    frontMatterLines: [
      "description: >",
      "  Initial guide summary",
      "  for revision one",
      "",
      "  with first paragraph details.",
    ],
    body: sharedBody,
  });
  const rev2GuideMd = buildSkillMarkdown({
    name: skillName,
    frontMatterLines: [
      "description: >-",
      "  Refreshed guide summary",
      "  for revision two",
      "  with updated front matter.",
      "metadata: revision-two",
    ],
    body: sharedBody,
  });
  const siblingMd = buildSkillMarkdown({
    name: siblingName,
    frontMatterLines: [
      "description: >",
      "  Sibling guide notes",
      "  for separate checks.",
    ],
    body: siblingBody,
  });

  const rev1GuideSpec = {
    name: skillName,
    skillMd: rev1GuideMd,
    files: sharedReferences,
  };
  const rev2GuideSpec = {
    name: skillName,
    skillMd: rev2GuideMd,
    files: sharedReferences,
  };
  const siblingSpec = {
    name: siblingName,
    skillMd: siblingMd,
    files: siblingReferences,
  };

  const commit1 = makeSnapshotCommit(
    [rev1GuideSpec, siblingSpec],
    "synthetic skill revision 1",
  );
  const commit2 = makeSnapshotCommit(
    [rev2GuideSpec, siblingSpec],
    "synthetic skill revision 2 front matter refresh",
  );

  const rev1GuideFolder = await cacheSkillFolder({
    repository,
    folder: `skills/${skillName}`,
    commit: commit1.commit,
    cacheRoot,
    readSnapshot: async () => commit1.snapshotFor(rev1GuideSpec),
  });
  const rev2GuideFolder = await cacheSkillFolder({
    repository,
    folder: `skills/${skillName}`,
    commit: commit2.commit,
    cacheRoot,
    readSnapshot: async () => commit2.snapshotFor(rev2GuideSpec),
  });
  const siblingFolder = await cacheSkillFolder({
    repository,
    folder: `skills/${siblingName}`,
    commit: commit1.commit,
    cacheRoot,
    readSnapshot: async () => commit1.snapshotFor(siblingSpec),
  });

  assert.notEqual(rev1GuideFolder.path, rev2GuideFolder.path);
  assert.notEqual(rev1GuideFolder.path, siblingFolder.path);

  // Confirm cached folders reopen offline without contacting a source.
  const offlineFail = async () => {
    throw new Error("repository unavailable offline");
  };
  assert.deepEqual(
    await cacheSkillFolder({
      repository,
      folder: `skills/${skillName}`,
      commit: commit1.commit,
      cacheRoot,
      readSnapshot: offlineFail,
    }),
    rev1GuideFolder,
  );
  assert.deepEqual(
    await cacheSkillFolder({
      repository,
      folder: `skills/${skillName}`,
      commit: commit2.commit,
      cacheRoot,
      readSnapshot: offlineFail,
    }),
    rev2GuideFolder,
  );

  // Verify every shipped reference file is byte-identical across the two cached revisions.
  for (const refPath of Object.keys(sharedReferences)) {
    const rev1Bytes = await readFile(
      join(rev1GuideFolder.path, ...refPath.split("/")),
    );
    const rev2Bytes = await readFile(
      join(rev2GuideFolder.path, ...refPath.split("/")),
    );
    assert.ok(
      rev1Bytes.equals(rev2Bytes),
      `expected ${refPath} to be byte-identical across revisions`,
    );
  }

  const rev1Guide = await describeSkill(skillName, rev1GuideFolder);
  const rev2Guide = await describeSkill(skillName, rev2GuideFolder);
  const sibling = await describeSkill(siblingName, siblingFolder);

  const expectedRev1Shown = `skill ${skillName}: Initial guide summary for revision one with first paragraph details.`;
  const expectedRev2Shown = `skill ${skillName}: Refreshed guide summary for revision two with updated front matter.`;
  const expectedSiblingShown = `skill ${siblingName}: Sibling guide notes for separate checks.`;

  assert.equal(rev1Guide.shown, expectedRev1Shown);
  assert.equal(rev2Guide.shown, expectedRev2Shown);
  assert.equal(sibling.shown, expectedSiblingShown);

  const harness = createFixtureHarness({
    rev1Skills: new Map([
      [skillName, rev1Guide],
      [siblingName, sibling],
    ]),
    rev2Skills: new Map([[skillName, rev2Guide]]),
    sessionRoot,
    sessionId: "desc-refresh-session",
  });
  const session = await harness.open();

  // Load revision 1 of the main skill and the similarly named sibling.
  const loadGuideRev1 = JSON.parse(
    await session.callOk("load", { name: skillName }),
  );
  assert.equal(loadGuideRev1.status, "loaded");
  assert.deepEqual(loadGuideRev1.items, [
    { kind: "skill", name: skillName, shown: expectedRev1Shown },
  ]);
  const shownRev1 = loadGuideRev1.items[0].shown;
  assert.doesNotMatch(shownRev1, /GUIDE_BODY_SENTINEL/);
  assert.doesNotMatch(
    shownRev1,
    /SHARED_CHECKLIST_SENTINEL|SHARED_APPENDIX_SENTINEL/,
  );
  assert.doesNotMatch(shownRev1, /references\/checklist\.md|appendix\.md/);
  assert.doesNotMatch(shownRev1, /Refreshed guide summary|revision two/);

  const loadSibling = JSON.parse(
    await session.callOk("load", { name: siblingName }),
  );
  assert.equal(loadSibling.status, "loaded");
  assert.deepEqual(loadSibling.items, [
    { kind: "skill", name: siblingName, shown: expectedSiblingShown },
  ]);
  assert.doesNotMatch(
    loadSibling.items[0].shown,
    /SIBLING_BODY_SENTINEL|SIBLING_CHECKLIST_SENTINEL|references\//,
  );

  const guideKey = `skill:${skillName}`;
  const afterLoad = await session.readState();
  assert.deepEqual(afterLoad.contextParts[guideKey], {
    shown: charCount(shownRev1),
  });
  assert.equal(
    afterLoad.inContext[guideKey].tokens,
    estimateItemSize(shownRev1),
  );

  // Read one reference from revision 1 before reading instructions.
  const ref1 = await session.callOk("read_skill", {
    name: skillName,
    file: primaryRef,
  });
  assert.equal(ref1, sharedReferences[primaryRef]);
  assert.doesNotMatch(ref1, /GUIDE_BODY_SENTINEL|Folder:|Other shipped files/);

  const afterRef = await session.readState();
  assert.deepEqual(afterRef.contextParts[guideKey], {
    shown: charCount(shownRev1),
    [`file:${primaryRef}`]: charCount(sharedReferences[primaryRef]),
  });
  assert.equal(
    Object.hasOwn(afterRef.contextParts[guideKey], "instructions"),
    false,
  );

  // Sibling with the same reference filename returns its own bytes.
  assert.equal(
    await session.callOk("read_skill", {
      name: siblingName,
      file: primaryRef,
    }),
    siblingReferences[primaryRef],
  );

  // Unload the main skill and verify reads stop for both instructions and references.
  const unloadRev1 = JSON.parse(
    await session.callOk("unload", { name: skillName }),
  );
  assert.equal(unloadRev1.unloaded, skillName);

  const stateAfterUnload = await session.readState();
  for (const file of [undefined, primaryRef, secondaryRef]) {
    const args =
      file === undefined ? { name: skillName } : { name: skillName, file };
    const refused = await session.callRaw("read_skill", args);
    assert.equal(refused.isError, true);
    assert.match(
      refused.content[0].text,
      new RegExp(`${skillName} is not loaded`),
    );
    await assert.rejects(
      harness.reader.read(skillName, file),
      new RegExp(
        `${skillName} is not loaded\\. Do not follow it from memory\\.`,
      ),
    );
  }
  assert.deepEqual(await session.readState(), stateAfterUnload);

  // Unloading guide must not affect the similarly named sibling.
  assert.equal(
    await session.callOk("read_skill", {
      name: siblingName,
      file: primaryRef,
    }),
    siblingReferences[primaryRef],
  );

  // Switch the backend to revision 2, load it, and check the refreshed description.
  harness.selectRevision2(skillName);
  const loadGuideRev2 = JSON.parse(
    await session.callOk("load", { name: skillName }),
  );
  assert.equal(loadGuideRev2.status, "loaded");
  assert.deepEqual(loadGuideRev2.items, [
    { kind: "skill", name: skillName, shown: expectedRev2Shown },
  ]);
  const shownRev2 = loadGuideRev2.items[0].shown;
  assert.doesNotMatch(shownRev2, /Initial guide summary|revision one/);
  assert.doesNotMatch(shownRev2, /GUIDE_BODY_SENTINEL/);
  assert.doesNotMatch(
    shownRev2,
    /SHARED_CHECKLIST_SENTINEL|SHARED_APPENDIX_SENTINEL/,
  );

  // Read complete current instructions and confirm they agree with the refreshed description.
  const rev2Instructions = await session.callOk("read_skill", {
    name: skillName,
  });
  const sortedRefs = Object.keys(sharedReferences).sort();
  assert.equal(
    rev2Instructions,
    expectedInstructionsOutput(rev2GuideMd, rev2GuideFolder.path, sortedRefs),
  );
  assert.match(rev2Instructions, /Refreshed guide summary/);
  assert.match(rev2Instructions, /metadata: revision-two/);
  assert.doesNotMatch(rev2Instructions, /Initial guide summary|revision one/);
  assert.match(rev2Instructions, /GUIDE_BODY_SENTINEL/);
  assert.doesNotMatch(
    rev2Instructions,
    /SHARED_CHECKLIST_SENTINEL|SHARED_APPENDIX_SENTINEL/,
  );

  // Unchanged shipped references remain reachable under revision 2.
  for (const refPath of sortedRefs) {
    assert.equal(
      await session.callOk("read_skill", { name: skillName, file: refPath }),
      sharedReferences[refPath],
    );
  }

  // Sibling remains independent and intact after the revision switch.
  assert.equal(
    await session.callOk("read_skill", { name: siblingName }),
    expectedInstructionsOutput(
      siblingMd,
      siblingFolder.path,
      Object.keys(siblingReferences),
    ),
  );
  assert.equal(
    await session.callOk("read_skill", {
      name: siblingName,
      file: primaryRef,
    }),
    siblingReferences[primaryRef],
  );
});

test("CRLF and UTF-8 BOM folded multiline front matter refresh keeps unchanged reference reachable", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "skill-ref-desc-crlf-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const cacheRoot = join(tempRoot, "cache");

  const rev1Md = buildSkillMarkdown({
    name: skillName,
    frontMatterLines: ["description: >-", "  First CRLF", "  summary line"],
    body: sharedBody,
    newline: "\r\n",
    bom: "\uFEFF",
  });
  const rev2Md = buildSkillMarkdown({
    name: skillName,
    frontMatterLines: [
      "description: >",
      "  Second CRLF",
      "  summary line",
      "",
      "  expanded.",
    ],
    body: sharedBody,
    newline: "\r\n",
    bom: "\uFEFF",
  });

  const rev1Spec = {
    name: skillName,
    skillMd: rev1Md,
    files: sharedReferences,
  };
  const rev2Spec = {
    name: skillName,
    skillMd: rev2Md,
    files: sharedReferences,
  };
  const commit1 = makeSnapshotCommit([rev1Spec], "crlf revision 1");
  const commit2 = makeSnapshotCommit([rev2Spec], "crlf revision 2");

  const rev1Folder = await cacheSkillFolder({
    repository,
    folder: `skills/${skillName}`,
    commit: commit1.commit,
    cacheRoot,
    readSnapshot: async () => commit1.snapshotFor(rev1Spec),
  });
  const rev2Folder = await cacheSkillFolder({
    repository,
    folder: `skills/${skillName}`,
    commit: commit2.commit,
    cacheRoot,
    readSnapshot: async () => commit2.snapshotFor(rev2Spec),
  });

  const rev1Delivered = await describeSkill(skillName, rev1Folder);
  const rev2Delivered = await describeSkill(skillName, rev2Folder);
  assert.equal(
    rev1Delivered.shown,
    `skill ${skillName}: First CRLF summary line`,
  );
  assert.equal(
    rev2Delivered.shown,
    `skill ${skillName}: Second CRLF summary line expanded.`,
  );

  const loaded = new Set([skillName]);
  const reader = createSkillReader((name) => loaded.has(name));
  reader.add(rev1Delivered);
  assert.equal(
    await reader.read(skillName, primaryRef),
    sharedReferences[primaryRef],
  );

  loaded.delete(skillName);
  reader.remove(skillName);
  await assert.rejects(
    reader.read(skillName, primaryRef),
    new RegExp(`${skillName} is not loaded`),
  );

  reader.add(rev2Delivered);
  loaded.add(skillName);
  assert.equal(
    await reader.read(skillName),
    expectedInstructionsOutput(
      rev2Md,
      rev2Folder.path,
      Object.keys(sharedReferences).sort(),
    ),
  );
  assert.equal(
    await reader.read(skillName, primaryRef),
    sharedReferences[primaryRef],
  );
});
