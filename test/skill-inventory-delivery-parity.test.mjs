import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { createSkillBackend } from "../packages/server/src/skill-backend.ts";
import { describeSkill } from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/synthetic-inventory-skills";
const folderPath = "skills/inventory-parity";
const skillName = `${repository}/${folderPath}`;
const description = "Parity fixture summary";
const instructionsBody = "INVENTORY_INSTRUCTIONS_SENTINEL";
const commitAuthor = "Fixture <fixture@example.invalid> 1700000000 +0000";

const spacedRef = "references/group alpha/notes.md";
const nonAsciiRef = "references/café/notes.md";
const refContents = {
  [spacedRef]: "GROUP_ALPHA_NOTES_SENTINEL\n",
  [nonAsciiRef]: "CAFE_NOTES_NO_NEWLINE_SENTINEL",
};

const skillMarkdown = [
  "---",
  `name: inventory-parity`,
  `description: ${description}`,
  "---",
  instructionsBody,
  "",
].join("\n");

function gitTreeKey(mode, name) {
  return Buffer.from(mode === "40000" ? `${name}/` : name);
}

function makeSnapshotSource() {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const tree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) =>
      Buffer.compare(gitTreeKey(modeA, nameA), gitTreeKey(modeB, nameB)),
    );
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const blob = (text) => objectId("blob", Buffer.from(text, "utf8"));

  const cafeTree = tree([
    ["100644", "notes.md", blob(refContents[nonAsciiRef])],
  ]);
  const groupAlphaTree = tree([
    ["100644", "notes.md", blob(refContents[spacedRef])],
  ]);
  const referencesTree = tree([
    ["40000", "café", cafeTree],
    ["40000", "group alpha", groupAlphaTree],
  ]);
  const skillTree = tree([
    ["100644", "SKILL.md", blob(skillMarkdown)],
    ["40000", "references", referencesTree],
  ]);
  const skillsTree = tree([["40000", "inventory-parity", skillTree]]);
  const rootTree = tree([["40000", "skills", skillsTree]]);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${commitAuthor}\ncommitter ${commitAuthor}\n\nsynthetic inventory parity fixture\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    git: { commit: commitBody.toString("base64"), trees },
  };
}

const source = makeSnapshotSource();
const pinnedIdentity = {
  repository,
  folder: folderPath,
  commit: source.commit,
};

function makeSnapshot() {
  return {
    ...pinnedIdentity,
    complete: true,
    git: source.git,
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: Buffer.from(skillMarkdown, "utf8"),
      },
      {
        path: nonAsciiRef,
        kind: "file",
        executable: false,
        bytes: Buffer.from(refContents[nonAsciiRef], "utf8"),
      },
      {
        path: spacedRef,
        kind: "file",
        executable: false,
        bytes: Buffer.from(refContents[spacedRef], "utf8"),
      },
    ],
  };
}

function makeStores() {
  const grants = new Map();
  const origins = new Map();
  return {
    grants: {
      async find(scope, scopeId) {
        return grants.get(`${scope}:${scopeId}`);
      },
      async save(grant) {
        grants.set(`${grant.scope}:${grant.scopeId}`, grant);
      },
    },
    origins: {
      async get(name) {
        return origins.get(name);
      },
      async set(name, identity) {
        origins.set(name, identity);
      },
    },
  };
}

function makeBackend({ cacheRoot, stores, readSnapshot }) {
  return createSkillBackend({
    siteNames: ["synthetic-site"],
    async search() {
      return {
        found: [
          {
            source: "synthetic-site",
            name: "inventory-parity",
            description,
            repo: `github.com/${repository}`,
            path: folderPath,
          },
        ],
        skipped: [],
      };
    },
    async locate() {
      return pinnedIdentity;
    },
    async download(identity) {
      return cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot,
      });
    },
    scanners: { names: ["synthetic-scanner"], sendDataOut: false },
    async scan() {
      return { evidence: "passed", findings: [], failures: [] };
    },
    async ask() {
      return "this-version";
    },
    overrides: { list: async () => [], add: async () => {} },
    grants: stores.grants,
    origins: stores.origins,
    async contextWindow() {
      return 128_000;
    },
  });
}

async function callTool(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await callTool(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  assert.equal(result.content?.[0]?.type, "text");
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

function assertSummaryOnly(text) {
  assert.equal(text, `skill ${skillName}: ${description}`);
  assert.doesNotMatch(text, /INVENTORY_INSTRUCTIONS_SENTINEL/);
  assert.doesNotMatch(text, /GROUP_ALPHA_NOTES_SENTINEL/);
  assert.doesNotMatch(text, /CAFE_NOTES_NO_NEWLINE_SENTINEL/);
  assert.doesNotMatch(text, /notes\.md|references|group alpha|café/);
}

function parseInventory(instructionsText) {
  const folderLine = instructionsText
    .split(/\r?\n/)
    .find((line) => line.startsWith("Folder: "));
  assert.ok(folderLine, "expected Folder line in read_skill output");
  const displayed = instructionsText
    .split(/\r?\n/)
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));
  return {
    folder: folderLine.slice("Folder: ".length),
    displayed,
  };
}

function decodeDisplayedPath(entry) {
  return entry.startsWith('"') ? JSON.parse(entry) : entry;
}

async function verifySession({
  server,
  expectedFolderPath,
  readOrder,
  sessionLabel,
}) {
  await callText(server, "search", { query: "inventory parity" });
  const loaded = await callJson(server, "load", { name: skillName });
  assert.equal(loaded.status, "loaded", `${sessionLabel}: load should succeed`);
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].kind, "skill");
  assert.equal(loaded.items[0].name, skillName);
  assertSummaryOnly(loaded.items[0].shown);

  const instructions = await callText(server, "read_skill", {
    name: skillName,
  });
  assert.match(instructions, /INVENTORY_INSTRUCTIONS_SENTINEL/);
  assert.match(instructions, /pass one listed path as file to read it/);
  assert.match(instructions, /quoted paths are JSON strings/);

  const { folder, displayed } = parseInventory(instructions);
  assert.equal(resolve(folder), resolve(expectedFolderPath));
  assert.deepEqual(
    displayed,
    [nonAsciiRef, spacedRef].map((file) =>
      /[\s,"]/u.test(file) ? JSON.stringify(file) : file,
    ),
  );

  // Every displayed entry must match the raw relative names accepted by read_skill.
  assert.deepEqual(displayed.map(decodeDisplayedPath), [
    nonAsciiRef,
    spacedRef,
  ]);

  // Bare basename must not be accepted as a shipped file selector.
  const bareRead = await callTool(server, "read_skill", {
    name: skillName,
    file: "notes.md",
  });
  assert.equal(bareRead.isError, true);
  assert.match(
    bareRead.content[0].text,
    /File is not shipped with this skill: notes\.md/,
  );

  // Selecting each file in the requested order retrieves its own bytes as text.
  for (const rawPath of readOrder) {
    const displayedPath = /[\s,"]/u.test(rawPath)
      ? JSON.stringify(rawPath)
      : rawPath;
    const expectedText = refContents[rawPath];
    const fromDisplayed = await callText(server, "read_skill", {
      name: skillName,
      file: displayedPath,
    });
    assert.equal(
      fromDisplayed,
      expectedText,
      `${sessionLabel}: displayed path ${displayedPath} should return exact bytes`,
    );
    const fromRaw = await callText(server, "read_skill", {
      name: skillName,
      file: rawPath,
    });
    assert.equal(
      fromRaw,
      expectedText,
      `${sessionLabel}: raw path ${rawPath} should return exact bytes`,
    );
    if (rawPath === nonAsciiRef) {
      assert.equal(
        fromRaw.endsWith("\n"),
        false,
        `${sessionLabel}: no-newline reference must not gain a trailing newline`,
      );
      assert.equal(fromRaw.endsWith("\r"), false);
    }
    const otherText =
      rawPath === spacedRef ? refContents[nonAsciiRef] : refContents[spacedRef];
    assert.notEqual(fromRaw, otherText);
  }

  // Unloading makes both reference reads and the skill instructions unavailable.
  const unloaded = await callJson(server, "unload", { name: skillName });
  assert.equal(unloaded.unloaded, skillName);

  for (const target of [undefined, spacedRef, nonAsciiRef]) {
    const args =
      target === undefined
        ? { name: skillName }
        : { name: skillName, file: target };
    const afterUnload = await callTool(server, "read_skill", args);
    assert.equal(
      afterUnload.isError,
      true,
      `${sessionLabel}: read_skill should fail after unload for ${target ?? "SKILL.md"}`,
    );
    assert.match(afterUnload.content[0].text, /is not loaded/);
  }
}

test("cached skill inventory matches accepted read_skill names across offline reopen", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-inventory-delivery-parity-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const cacheRoot = join(temporary, "cache");
  const sessionRoot = join(temporary, "sessions");
  const initialSnapshot = makeSnapshot();
  const cached = await cacheSkillFolder({
    ...pinnedIdentity,
    cacheRoot,
    readSnapshot: async () => initialSnapshot,
  });

  // Verify describeSkill exposes only the summary line before delivery.
  const described = await describeSkill(skillName, cached);
  assertSummaryOnly(described.shown);

  // First session: read spaced reference first, then non-ASCII no-newline reference.
  const firstStores = makeStores();
  const firstBackend = makeBackend({
    cacheRoot,
    stores: firstStores,
    readSnapshot: async () => {
      throw new Error("snapshot source unavailable offline");
    },
  });
  const firstServer = await createServer({
    backend: firstBackend,
    root: sessionRoot,
    sessionId: "session-forward",
  });
  await verifySession({
    server: firstServer,
    expectedFolderPath: cached.path,
    readOrder: [spacedRef, nonAsciiRef],
    sessionLabel: "forward session",
  });

  // Second fresh fixture session: reopen the same cached pin offline with reversed read order.
  const secondStores = makeStores();
  const secondBackend = makeBackend({
    cacheRoot,
    stores: secondStores,
    readSnapshot: async () => {
      throw new Error("snapshot source unavailable offline");
    },
  });
  const secondServer = await createServer({
    backend: secondBackend,
    root: sessionRoot,
    sessionId: "session-reversed",
  });
  await verifySession({
    server: secondServer,
    expectedFolderPath: cached.path,
    readOrder: [nonAsciiRef, spacedRef],
    sessionLabel: "reversed offline session",
  });
});
