import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const PRIMARY_NAME = "shared-guide";
const SIMILAR_NAME = "shared-guide-extra";
const PRIMARY_DESCRIPTION = "Short summary for shared guide";
const SIMILAR_DESCRIPTION = "Short summary for similar folder";
const PRIMARY_BODY = [
  "---",
  `name: ${PRIMARY_NAME}`,
  `description: ${PRIMARY_DESCRIPTION}`,
  "---",
  "PRIMARY_INSTRUCTIONS_SENTINEL",
  "Follow the pinned shared guide steps.",
  "",
].join("\n");
const SIMILAR_BODY = [
  "---",
  `name: ${SIMILAR_NAME}`,
  `description: ${SIMILAR_DESCRIPTION}`,
  "---",
  "SIMILAR_INSTRUCTIONS_SENTINEL",
  "Follow the separate similar-name folder steps.",
  "",
].join("\n");
const PRIMARY_SHIPPED = "PRIMARY_SHIPPED_FILE_CONTENT\n";
const SIMILAR_SHIPPED = "SIMILAR_SHIPPED_FILE_CONTENT\n";
const SHIPPED_FILE = "references/checklist.md";

async function makeFixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "skill-read-multiple-owners-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const primaryPath = join(root, "skills", PRIMARY_NAME);
  const similarPath = join(root, "skills", SIMILAR_NAME);
  await mkdir(join(primaryPath, "references"), { recursive: true });
  await mkdir(join(similarPath, "references"), { recursive: true });
  await writeFile(join(primaryPath, "SKILL.md"), PRIMARY_BODY);
  await writeFile(join(primaryPath, SHIPPED_FILE), PRIMARY_SHIPPED);
  await writeFile(join(similarPath, "SKILL.md"), SIMILAR_BODY);
  await writeFile(join(similarPath, SHIPPED_FILE), SIMILAR_SHIPPED);

  const primaryFolder = {
    path: primaryPath,
    files: ["SKILL.md", SHIPPED_FILE],
    identity: {
      repository: "example/synthetic-skills",
      folder: `skills/${PRIMARY_NAME}`,
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
  };
  const similarFolder = {
    path: similarPath,
    files: ["SKILL.md", SHIPPED_FILE],
    identity: {
      repository: "example/synthetic-skills",
      folder: `skills/${SIMILAR_NAME}`,
      commit: "fedcba9876543210fedcba9876543210fedcba98",
    },
  };

  return {
    root,
    sessionRoot: join(root, "sessions"),
    primaryFolder,
    similarFolder,
  };
}

function makeCountingBackend(skillsByBelt, allDelivered) {
  const loadedNames = new Set();
  const reads = [];
  const unloaded = [];
  const reader = createSkillReader((name) => loadedNames.has(name));

  const backend = {
    async search() {
      return "synthetic offline search";
    },
    async load(name) {
      const items = skillsByBelt.get(name);
      if (!items) {
        return { status: "refused", message: `${name} is unavailable` };
      }
      for (const item of items) {
        const delivered = allDelivered.get(item.name);
        if (delivered) {
          reader.add(delivered);
          loadedNames.add(delivered.name);
        }
      }
      return {
        status: "loaded",
        items: items.map((item) => ({
          kind: "skill",
          name: item.name,
          shown: item.shown,
        })),
      };
    },
    async unload(items) {
      unloaded.push(items.map((item) => item.name));
      for (const item of items) {
        loadedNames.delete(item.name);
        reader.remove(item.name);
      }
    },
    async runTool() {
      throw new Error("no tools in synthetic fixture");
    },
    async readSkill(name, file) {
      reads.push({ name, file });
      return reader.read(name, file);
    },
    async status(state) {
      const loaded = Object.keys(state.loads);
      return `Loaded: ${loaded.join(", ") || "nothing"}`;
    },
  };

  return { backend, reader, reads, unloaded, loadedNames };
}

async function call(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await call(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

function expectedInstructions(body, folderPath) {
  return `${body}\n\nFolder: ${resolve(folderPath)}\nOther shipped files: ${SHIPPED_FILE}. Pass the file path as file to read one.`;
}

for (const [label, firstBelt, secondBelt] of [
  ["first then second", "belt-alpha", "belt-beta"],
  ["reverse removal order", "belt-beta", "belt-alpha"],
]) {
  test(`shared pinned skill stays readable until last owner unloads (${label})`, async (t) => {
    const fixture = await makeFixture(t);
    const primary = await describeSkill(PRIMARY_NAME, fixture.primaryFolder);
    const similar = await describeSkill(SIMILAR_NAME, fixture.similarFolder);

    const allDelivered = new Map([
      [PRIMARY_NAME, primary],
      [SIMILAR_NAME, similar],
    ]);
    const skillsByBelt = new Map([
      ["belt-alpha", [primary]],
      ["belt-beta", [primary]],
      ["belt-similar", [similar]],
    ]);
    const { backend, reader, reads, unloaded } = makeCountingBackend(
      skillsByBelt,
      allDelivered,
    );
    const sessionId = `multi-owner-${firstBelt}`;
    const server = await createServer({
      backend,
      root: fixture.sessionRoot,
      sessionId,
    });

    const loadedAlpha = await callJson(server, "load", { name: "belt-alpha" });
    const loadedBeta = await callJson(server, "load", { name: "belt-beta" });
    const loadedSimilar = await callJson(server, "load", {
      name: "belt-similar",
    });

    assert.equal(loadedAlpha.status, "loaded");
    assert.equal(loadedBeta.status, "loaded");
    assert.equal(loadedSimilar.status, "loaded");

    // Both belt summaries carry only the skill name and description.
    for (const summary of [loadedAlpha.items[0], loadedBeta.items[0]]) {
      assert.equal(
        summary.shown,
        `skill ${PRIMARY_NAME}: ${PRIMARY_DESCRIPTION}`,
      );
      assert.doesNotMatch(summary.shown, /PRIMARY_INSTRUCTIONS_SENTINEL/);
      assert.doesNotMatch(summary.shown, /PRIMARY_SHIPPED_FILE_CONTENT/);
    }
    assert.equal(
      loadedSimilar.items[0].shown,
      `skill ${SIMILAR_NAME}: ${SIMILAR_DESCRIPTION}`,
    );
    assert.doesNotMatch(
      loadedSimilar.items[0].shown,
      /SIMILAR_INSTRUCTIONS_SENTINEL/,
    );
    assert.doesNotMatch(
      loadedSimilar.items[0].shown,
      /SIMILAR_SHIPPED_FILE_CONTENT/,
    );

    const beforeReadState = (await openSession(fixture.sessionRoot, sessionId))
      .state;
    assert.deepEqual(Object.keys(beforeReadState.loads).sort(), [
      "belt-alpha",
      "belt-beta",
      "belt-similar",
    ]);
    assert.equal(reads.length, 0);

    // Explicit reads return the expected instructions and shipped file text.
    const primaryText = await callText(server, "read_skill", {
      name: PRIMARY_NAME,
    });
    assert.equal(
      primaryText,
      expectedInstructions(PRIMARY_BODY, fixture.primaryFolder.path),
    );
    assert.equal(
      await callText(server, "read_skill", {
        name: PRIMARY_NAME,
        file: SHIPPED_FILE,
      }),
      PRIMARY_SHIPPED,
    );
    assert.equal(reads.length, 2);

    // Unloading the first belt leaves the remaining owner's access intact.
    const firstUnload = await callJson(server, "unload", { name: firstBelt });
    assert.deepEqual(firstUnload.sharedKept, [PRIMARY_NAME]);
    assert.ok(firstUnload.stillLoaded.includes(PRIMARY_NAME));
    assert.ok(firstUnload.stillLoaded.includes(SIMILAR_NAME));
    assert.deepEqual(unloaded, []);

    assert.equal(
      await callText(server, "read_skill", { name: PRIMARY_NAME }),
      expectedInstructions(PRIMARY_BODY, fixture.primaryFolder.path),
    );
    assert.equal(
      await callText(server, "read_skill", {
        name: PRIMARY_NAME,
        file: SHIPPED_FILE,
      }),
      PRIMARY_SHIPPED,
    );
    assert.equal(reads.length, 4);

    // The distinct folder with a similar name keeps its own content.
    assert.equal(
      await callText(server, "read_skill", { name: SIMILAR_NAME }),
      expectedInstructions(SIMILAR_BODY, fixture.similarFolder.path),
    );
    assert.equal(
      await callText(server, "read_skill", {
        name: SIMILAR_NAME,
        file: SHIPPED_FILE,
      }),
      SIMILAR_SHIPPED,
    );
    assert.equal(reads.length, 6);

    // Unloading the last owner of the shared skill blocks reads without invoking the reader.
    const secondUnload = await callJson(server, "unload", { name: secondBelt });
    assert.deepEqual(secondUnload.sharedKept, []);
    assert.deepEqual(secondUnload.stillLoaded, [SIMILAR_NAME]);
    assert.deepEqual(unloaded, [[PRIMARY_NAME]]);

    const readAfterUnload = await call(server, "read_skill", {
      name: PRIMARY_NAME,
    });
    assert.equal(readAfterUnload.isError, true);
    assert.match(
      readAfterUnload.content[0].text,
      new RegExp(`${PRIMARY_NAME} is not loaded`),
    );

    const fileAfterUnload = await call(server, "read_skill", {
      name: PRIMARY_NAME,
      file: SHIPPED_FILE,
    });
    assert.equal(fileAfterUnload.isError, true);
    assert.match(
      fileAfterUnload.content[0].text,
      new RegExp(`${PRIMARY_NAME} is not loaded`),
    );
    assert.equal(reads.length, 6);

    // Direct skill reader also reports unloaded clearly once removed.
    await assert.rejects(
      reader.read(PRIMARY_NAME),
      new RegExp(
        `${PRIMARY_NAME} is not loaded\\. Do not follow it from memory\\.`,
      ),
    );

    // The similar-name skill remains readable and unaffected.
    assert.equal(
      await callText(server, "read_skill", { name: SIMILAR_NAME }),
      expectedInstructions(SIMILAR_BODY, fixture.similarFolder.path),
    );
    assert.equal(
      await callText(server, "read_skill", {
        name: SIMILAR_NAME,
        file: SHIPPED_FILE,
      }),
      SIMILAR_SHIPPED,
    );
    assert.equal(reads.length, 8);

    // Unloading the similar-name belt blocks its reads without invoking the reader.
    const similarUnload = await callJson(server, "unload", {
      name: "belt-similar",
    });
    assert.deepEqual(similarUnload.stillLoaded, []);
    assert.deepEqual(unloaded, [[PRIMARY_NAME], [SIMILAR_NAME]]);

    const similarAfterUnload = await call(server, "read_skill", {
      name: SIMILAR_NAME,
    });
    assert.equal(similarAfterUnload.isError, true);
    assert.match(
      similarAfterUnload.content[0].text,
      new RegExp(`${SIMILAR_NAME} is not loaded`),
    );
    assert.equal(reads.length, 8);
  });
}
