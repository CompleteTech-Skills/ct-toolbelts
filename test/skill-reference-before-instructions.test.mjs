import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

function charCount(text) {
  return [...text].length;
}

function tokensFromParts(parts) {
  const totalChars = Object.values(parts).reduce((sum, n) => sum + n, 0);
  return Math.ceil(totalChars / 4);
}

async function createSyntheticSkillFixture(
  t,
  { name, description, mainBody, files },
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "skill-ref-first-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const skillDir = join(root, "skill");
  const sessionRoot = join(root, "sessions");
  await mkdir(skillDir, { recursive: true });
  await mkdir(sessionRoot, { recursive: true });

  const skillMd = [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "---",
    mainBody,
    "",
  ].join("\n");
  await writeFile(join(skillDir, "SKILL.md"), skillMd, "utf8");

  const shippedFiles = ["SKILL.md"];
  for (const [relativePath, content] of Object.entries(files)) {
    const segments = relativePath.split("/");
    const parentSegments = segments.slice(0, -1);
    if (parentSegments.length > 0) {
      await mkdir(join(skillDir, ...parentSegments), { recursive: true });
    }
    await writeFile(join(skillDir, ...segments), content, "utf8");
    shippedFiles.push(relativePath);
  }

  const folder = {
    path: skillDir,
    files: shippedFiles,
    identity: {
      repository: "example-org/synthetic-skills",
      folder: `skills/${name}`,
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
  };

  const loaded = new Set();
  const reader = createSkillReader((skillName) => loaded.has(skillName));
  const skill = await describeSkill(name, folder);

  const backend = {
    async search() {
      return `skill ${name}: ${description} (synthetic)`;
    },
    async load(requestedName) {
      if (requestedName !== name) {
        return {
          status: "refused",
          message: `${requestedName} is not available in this fixture.`,
        };
      }
      loaded.add(name);
      reader.add(skill);
      return {
        status: "loaded",
        items: [{ kind: "skill", name, shown: skill.shown }],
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
    async readSkill(skillName, file) {
      return reader.read(skillName, file);
    },
    async status() {
      return `Loaded skills: ${[...loaded].join(", ") || "none"}`;
    },
  };

  const sessionId = `session-${name}`;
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

  return {
    skillDir,
    skillMd,
    skill,
    folder,
    reader,
    callRaw,
    callOk,
    readState,
  };
}

test("reading a shipped reference before main instructions preserves lazy delivery and part accounting", async (t) => {
  const name = "lazy-ref-first";
  const description = "Short synthetic summary for lazy delivery";
  const mainBody =
    "MAIN_BODY_MARKER: Follow these instructions only when needed.";
  const refPath = "references/guide.md";
  const refText = "REF_BODY_MARKER: Requested reference guidance only.\n";

  const fixture = await createSyntheticSkillFixture(t, {
    name,
    description,
    mainBody,
    files: { [refPath]: refText },
  });

  const loadPayload = JSON.parse(await fixture.callOk("load", { name }));
  assert.equal(loadPayload.status, "loaded");
  assert.deepEqual(loadPayload.items, [
    {
      kind: "skill",
      name,
      shown: `skill ${name}: ${description}`,
    },
  ]);
  const shown = loadPayload.items[0].shown;
  assert.doesNotMatch(shown, /MAIN_BODY_MARKER|REF_BODY_MARKER/);
  assert.doesNotMatch(shown, /references\/guide\.md/);

  const key = `skill:${name}`;
  const afterLoad = await fixture.readState();
  assert.equal(afterLoad.contextPartsUnit, "characters");
  assert.deepEqual(afterLoad.contextParts[key], {
    shown: charCount(shown),
  });
  assert.equal(afterLoad.inContext[key].tokens, estimateItemSize(shown));

  // Request the shipped reference BEFORE reading the main instructions.
  const refResponse = await fixture.callOk("read_skill", {
    name,
    file: refPath,
  });
  assert.equal(refResponse, refText);
  assert.doesNotMatch(
    refResponse,
    /MAIN_BODY_MARKER|Folder:|Other shipped files/,
  );

  const afterRef = await fixture.readState();
  const expectedAfterRefParts = {
    shown: charCount(shown),
    [`file:${refPath}`]: charCount(refText),
  };
  assert.equal(afterRef.contextPartsUnit, "characters");
  assert.deepEqual(afterRef.contextParts[key], expectedAfterRefParts);
  assert.equal(
    Object.hasOwn(afterRef.contextParts[key], "instructions"),
    false,
  );
  assert.equal(
    afterRef.inContext[key].tokens,
    tokensFromParts(expectedAfterRefParts),
  );

  // Now read the main instructions; the main body should be added once.
  const expectedMain = `${fixture.skillMd}\n\nFolder: ${fixture.skillDir}\nOther shipped files: ${refPath}. Pass the file path as file to read one.`;
  const firstMainResponse = await fixture.callOk("read_skill", { name });
  assert.equal(firstMainResponse, expectedMain);
  assert.match(firstMainResponse, /MAIN_BODY_MARKER/);
  assert.match(firstMainResponse, /references\/guide\.md/);
  assert.doesNotMatch(firstMainResponse, /REF_BODY_MARKER/);

  const afterMain = await fixture.readState();
  const expectedAfterMainParts = {
    shown: charCount(shown),
    [`file:${refPath}`]: charCount(refText),
    instructions: charCount(firstMainResponse),
  };
  assert.deepEqual(afterMain.contextParts[key], expectedAfterMainParts);
  assert.equal(
    afterMain.inContext[key].tokens,
    tokensFromParts(expectedAfterMainParts),
  );

  // Reading the main instructions again should not double-count them.
  const secondMainResponse = await fixture.callOk("read_skill", { name });
  assert.equal(secondMainResponse, firstMainResponse);

  const afterRepeatMain = await fixture.readState();
  assert.deepEqual(afterRepeatMain.contextParts[key], expectedAfterMainParts);
  assert.equal(
    afterRepeatMain.inContext[key].tokens,
    tokensFromParts(expectedAfterMainParts),
  );
});

test("two distinct reference paths with identical text are tracked separately and blocked after unload", async (t) => {
  const name = "lazy-ref-duplicates";
  const description = "Short synthetic summary with twin references";
  const mainBody = "DUPLICATE_MAIN_MARKER: Full instructions stay deferred.";
  const firstRefPath = "references/alpha.md";
  const secondRefPath = "references/beta.md";
  const sharedRefText =
    "IDENTICAL_REF_MARKER: Same text stored at two paths.\n";

  const fixture = await createSyntheticSkillFixture(t, {
    name,
    description,
    mainBody,
    files: {
      [firstRefPath]: sharedRefText,
      [secondRefPath]: sharedRefText,
    },
  });

  const loadPayload = JSON.parse(await fixture.callOk("load", { name }));
  assert.equal(loadPayload.status, "loaded");
  const shown = loadPayload.items[0].shown;
  assert.equal(shown, `skill ${name}: ${description}`);
  assert.doesNotMatch(shown, /DUPLICATE_MAIN_MARKER|IDENTICAL_REF_MARKER/);
  assert.doesNotMatch(shown, /references\/alpha\.md|references\/beta\.md/);

  const key = `skill:${name}`;

  // First reference path read before main instructions.
  const firstRefResponse = await fixture.callOk("read_skill", {
    name,
    file: firstRefPath,
  });
  assert.equal(firstRefResponse, sharedRefText);
  assert.doesNotMatch(firstRefResponse, /DUPLICATE_MAIN_MARKER|Folder:/);

  const afterFirstRef = await fixture.readState();
  const expectedAfterFirstRef = {
    shown: charCount(shown),
    [`file:${firstRefPath}`]: charCount(sharedRefText),
  };
  assert.deepEqual(afterFirstRef.contextParts[key], expectedAfterFirstRef);
  assert.equal(
    afterFirstRef.inContext[key].tokens,
    tokensFromParts(expectedAfterFirstRef),
  );

  // Second distinct path with identical content is accounted under its own part key.
  const secondRefResponse = await fixture.callOk("read_skill", {
    name,
    file: secondRefPath,
  });
  assert.equal(secondRefResponse, sharedRefText);
  assert.doesNotMatch(secondRefResponse, /DUPLICATE_MAIN_MARKER|Folder:/);

  const afterSecondRef = await fixture.readState();
  const expectedAfterSecondRef = {
    shown: charCount(shown),
    [`file:${firstRefPath}`]: charCount(sharedRefText),
    [`file:${secondRefPath}`]: charCount(sharedRefText),
  };
  assert.deepEqual(afterSecondRef.contextParts[key], expectedAfterSecondRef);
  assert.equal(
    Object.hasOwn(afterSecondRef.contextParts[key], "instructions"),
    false,
  );
  assert.equal(
    afterSecondRef.inContext[key].tokens,
    tokensFromParts(expectedAfterSecondRef),
  );

  // Reading main instructions afterwards adds the main body once.
  const expectedMain = `${fixture.skillMd}\n\nFolder: ${fixture.skillDir}\nOther shipped files: ${firstRefPath}, ${secondRefPath}. Pass the file path as file to read one.`;
  const mainResponse = await fixture.callOk("read_skill", { name });
  assert.equal(mainResponse, expectedMain);
  assert.match(mainResponse, /DUPLICATE_MAIN_MARKER/);
  assert.doesNotMatch(mainResponse, /IDENTICAL_REF_MARKER/);

  const afterMain = await fixture.readState();
  const expectedAfterMain = {
    shown: charCount(shown),
    [`file:${firstRefPath}`]: charCount(sharedRefText),
    [`file:${secondRefPath}`]: charCount(sharedRefText),
    instructions: charCount(mainResponse),
  };
  assert.deepEqual(afterMain.contextParts[key], expectedAfterMain);
  assert.equal(
    afterMain.inContext[key].tokens,
    tokensFromParts(expectedAfterMain),
  );

  // Unload the skill and check the returned message and retained accounting.
  const unloadPayload = JSON.parse(await fixture.callOk("unload", { name }));
  assert.equal(unloadPayload.unloaded, name);
  assert.deepEqual(unloadPayload.loads, {});
  assert.deepEqual(unloadPayload.stillLoaded, []);
  assert.deepEqual(unloadPayload.sharedKept, []);
  assert.deepEqual(unloadPayload.staysInContext, [
    {
      kind: "skill",
      name,
      tokens: tokensFromParts(expectedAfterMain),
    },
  ]);
  assert.match(unloadPayload.message, new RegExp(name));
  assert.match(unloadPayload.message, /unloaded|conversation/i);

  const afterUnload = await fixture.readState();
  assert.deepEqual(afterUnload.loads, {});
  assert.deepEqual(afterUnload.contextParts[key], expectedAfterMain);
  assert.equal(
    afterUnload.inContext[key].tokens,
    tokensFromParts(expectedAfterMain),
  );

  // Trying both reference paths and the main instructions again after unload fails.
  for (const file of [firstRefPath, secondRefPath, undefined]) {
    const args = file === undefined ? { name } : { name, file };
    const blocked = await fixture.callRaw("read_skill", args);
    assert.equal(blocked.isError, true);
    assert.equal(blocked.content.length, 1);
    assert.equal(blocked.content[0].type, "text");
    assert.match(blocked.content[0].text, new RegExp(`${name} is not loaded`));
  }

  // The underlying skill reader also refuses both reference paths directly.
  await assert.rejects(
    fixture.reader.read(name, firstRefPath),
    new RegExp(`${name} is not loaded\\. Do not follow it from memory\\.`),
  );
  await assert.rejects(
    fixture.reader.read(name, secondRefPath),
    new RegExp(`${name} is not loaded\\. Do not follow it from memory\\.`),
  );

  // Refused reads leave session accounting unchanged.
  const afterRefused = await fixture.readState();
  assert.deepEqual(afterRefused.loads, {});
  assert.deepEqual(afterRefused.contextParts[key], expectedAfterMain);
  assert.equal(
    afterRefused.inContext[key].tokens,
    tokensFromParts(expectedAfterMain),
  );
});
