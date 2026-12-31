import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const NAME = "quoted-reference-fixture";
const FIRST_FILE = "references/field notes, draft.md";
const SECOND_FILE = "references/another, copy.md";
const DESCRIPTION = "Quoted reference accounting fixture";
const INSTRUCTIONS = `---\nname: ${NAME}\ndescription: ${DESCRIPTION}\n---\nFixture instructions.\n`;
const REFERENCE_TEXT = "12345";
const characters = (text) => [...text].length;

async function call(server, id, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(response.error, undefined, JSON.stringify(response));
  return response.result;
}

test("quoted shipped file accounting survives a repeated read after restart", async (t) => {
  assert.equal(FIRST_FILE.includes('"'), false);
  assert.equal(SECOND_FILE.includes('"'), false);

  const root = await realpath(
    await mkdtemp(join(tmpdir(), "quoted-reference-accounting-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const folderPath = join(root, "fixture-skill");
  await mkdir(join(folderPath, "references"), { recursive: true });
  await writeFile(join(folderPath, "SKILL.md"), INSTRUCTIONS);
  await writeFile(join(folderPath, FIRST_FILE), REFERENCE_TEXT);
  await writeFile(join(folderPath, SECOND_FILE), REFERENCE_TEXT);

  const folder = {
    path: await realpath(folderPath),
    files: ["SKILL.md", FIRST_FILE, SECOND_FILE],
    identity: {
      repository: "example/synthetic-skills",
      folder: NAME,
      commit: "synthetic-fixture",
    },
  };
  const skill = await describeSkill(NAME, folder);
  let loaded = false;
  const reader = createSkillReader((name) => name === NAME && loaded);
  reader.add(skill);
  const backend = {
    async search() {
      return "none";
    },
    async load(name) {
      if (name !== NAME) return { status: "refused", message: "not found" };
      loaded = true;
      return {
        status: "loaded",
        items: [{ kind: "skill", name: skill.name, shown: skill.shown }],
      };
    },
    async unload() {
      loaded = false;
    },
    async runTool() {
      throw new Error("not used");
    },
    readSkill: (name, file) => reader.read(name, file),
    async status() {
      return "synthetic fixture";
    },
  };

  const sessionId = "quoted-reference-accounting";
  let server = await createServer({ backend, root, sessionId });
  const load = await call(server, 1, "load", { name: NAME });
  assert.equal(load.isError, undefined);
  assert.match(load.content[0].text, new RegExp(DESCRIPTION));

  const listing = await call(server, 2, "read_skill", { name: NAME });
  assert.match(listing.content[0].text, /Other shipped files/);
  const firstRequest = listing.content[0].text
    .split("\n")
    .find((line) => line === `- ${JSON.stringify(FIRST_FILE)}`)
    ?.slice(2);
  const secondRequest = listing.content[0].text
    .split("\n")
    .find((line) => line === `- ${JSON.stringify(SECOND_FILE)}`)
    ?.slice(2);
  assert.equal(firstRequest, JSON.stringify(FIRST_FILE));
  assert.equal(secondRequest, JSON.stringify(SECOND_FILE));

  const stateAfterListing = (await openSession(root, sessionId)).state;
  const skillKey = `skill:${NAME}`;
  const expectedListingParts = {
    shown: characters(skill.shown),
    instructions: characters(listing.content[0].text),
  };
  assert.deepEqual(
    stateAfterListing.contextParts[skillKey],
    expectedListingParts,
  );

  const first = await call(server, 3, "read_skill", {
    name: NAME,
    file: firstRequest,
  });
  assert.equal(first.content[0].text, REFERENCE_TEXT);
  const expectedFirstParts = {
    ...expectedListingParts,
    [`file:${firstRequest}`]: characters(first.content[0].text),
  };
  const firstState = (await openSession(root, sessionId)).state;
  assert.deepEqual(firstState.contextParts[skillKey], expectedFirstParts);

  const repeated = await call(server, 4, "read_skill", {
    name: NAME,
    file: firstRequest,
  });
  assert.equal(repeated.content[0].text, first.content[0].text);
  const repeatedState = (await openSession(root, sessionId)).state;
  assert.deepEqual(repeatedState.contextParts[skillKey], expectedFirstParts);

  const second = await call(server, 5, "read_skill", {
    name: NAME,
    file: secondRequest,
  });
  assert.equal(second.content[0].text, first.content[0].text);
  const expectedParts = {
    ...expectedFirstParts,
    [`file:${secondRequest}`]: characters(second.content[0].text),
  };
  const secondState = (await openSession(root, sessionId)).state;
  assert.deepEqual(secondState.contextParts[skillKey], expectedParts);

  const expectedTokens = Math.ceil(
    Object.values(expectedParts).reduce((total, count) => total + count, 0) / 4,
  );
  const incorrectlyRoundedPerPart = Object.values(expectedParts).reduce(
    (total, count) => total + Math.ceil(count / 4),
    0,
  );
  assert.notEqual(expectedTokens, incorrectlyRoundedPerPart);
  assert.equal(secondState.inContext[skillKey].tokens, expectedTokens);

  server = await createServer({ backend, root, sessionId });
  const afterReopen = await call(server, 6, "read_skill", {
    name: NAME,
    file: firstRequest,
  });
  assert.equal(afterReopen.content[0].text, first.content[0].text);
  const reopenedState = (await openSession(root, sessionId)).state;
  assert.deepEqual(reopenedState.contextParts[skillKey], expectedParts);
  assert.equal(reopenedState.inContext[skillKey].tokens, expectedTokens);

  const unload = await call(server, 7, "unload", { name: NAME });
  assert.equal(unload.isError, undefined);
  const refused = await call(server, 8, "read_skill", {
    name: NAME,
    file: firstRequest,
  });
  assert.equal(refused.isError, true);
  assert.match(
    refused.content[0].text,
    /quoted-reference-fixture is not loaded/,
  );
  assert.deepEqual(
    (await openSession(root, sessionId)).state.contextParts[skillKey],
    expectedParts,
  );
});
