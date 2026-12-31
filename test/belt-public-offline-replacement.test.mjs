import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NEEDS = ["check website links", "audit accessibility"];

function beltYaml({ name, tasks }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} synthetic discovery belt.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/test-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function makeList(folder, belts) {
  await mkdir(folder, { recursive: true });
  for (const [file, text] of Object.entries(belts)) {
    await writeFile(path.join(folder, file), text, "utf8");
  }
  const built = buildBeltList(await readBeltFolder(folder));
  assert.equal(built.ok, true);
  return built.text;
}

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function publicNames(result) {
  return result.matches
    .filter((match) => match.candidate.source === "public")
    .map((match) => match.candidate.entry.name);
}

test("public list replacement preserves offline discovery and saved belt precedence", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "belt-public-offline-replacement-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const beltsFolder = path.join(root, "fixture-belts");
  const completePublic = beltYaml({ name: "complete-public", tasks: NEEDS });
  const replacementPublic = beltYaml({
    name: "replacement-public",
    tasks: ["check website links"],
  });
  const initialList = await makeList(beltsFolder, {
    "complete-public.yaml": completePublic,
    "replacement-public.yaml": replacementPublic,
  });
  const replacementList = await makeList(path.join(root, "replacement-belts"), {
    "replacement-public.yaml": replacementPublic,
  });

  let now = new Date("2026-12-30T12:00:00.000Z");
  let responseText = initialList;
  let offline = false;
  let fetchCalls = 0;
  const cache = memoryFile(undefined);
  const createIndex = () =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file: cache,
      fetch: async () => {
        fetchCalls += 1;
        if (offline) throw new Error("fixture network offline");
        return new Response(responseText, { status: 200 });
      },
      now: () => now,
      keepMs: 60_000,
      parse: parsePublicBeltList,
    });

  let savedText = beltYaml({
    name: "saved-partial",
    tasks: ["check website links"],
  });
  const library = {
    async list() {
      return {
        entries: [
          {
            id: "saved-partial-id",
            origin: "saved",
            name: "saved-partial",
            version: "1.0.0",
            storedAt: "2026-12-30T11:00:00.000Z",
            text: savedText,
          },
        ],
        unreadable: [],
      };
    },
  };
  let publicIndex = createIndex();

  const beforeRefresh = await discoverBelts({
    needs: NEEDS,
    library,
    publicIndex,
  });
  assert.equal(beforeRefresh.next, "offer-belt");
  assert.deepEqual(publicNames(beforeRefresh), [
    "complete-public",
    "replacement-public",
  ]);
  assert.equal(beforeRefresh.publicData.status, "download");
  assert.equal(fetchCalls, 1);

  now = new Date("2026-12-30T12:02:00.000Z");
  offline = true;
  const stale = await discoverBelts({
    needs: NEEDS,
    library,
    publicIndex,
    refreshPublic: true,
  });
  assert.equal(stale.next, "offer-belt");
  assert.deepEqual(publicNames(stale), [
    "complete-public",
    "replacement-public",
  ]);
  assert.equal(stale.publicData.status, "stale");
  assert.equal(fetchCalls, 2);

  offline = false;
  responseText = replacementList;
  const refreshed = await discoverBelts({
    needs: NEEDS,
    library,
    publicIndex,
    refreshPublic: true,
  });
  assert.equal(refreshed.next, "offer-partial");
  assert.deepEqual(publicNames(refreshed), ["replacement-public"]);
  assert.equal(
    refreshed.matches.some(
      (match) => match.candidate.entry.name === "complete-public",
    ),
    false,
  );
  assert.deepEqual(
    refreshed.matches.find((match) => match.candidate.source === "saved")
      .missing,
    ["audit accessibility"],
  );
  assert.equal(refreshed.publicData.status, "download");
  assert.equal(fetchCalls, 3);

  savedText = beltYaml({ name: "saved-partial", tasks: NEEDS });
  const completedLocally = await discoverBelts({
    needs: NEEDS,
    library,
    publicIndex,
  });
  assert.equal(completedLocally.next, "offer-belt");
  assert.deepEqual(
    completedLocally.matches
      .slice(0, 2)
      .map((match) => [
        match.candidate.source,
        match.candidate.entry.name,
        match.covers,
      ]),
    [
      ["saved", "saved-partial", true],
      ["public", "replacement-public", false],
    ],
  );
  assert.equal(completedLocally.publicData.status, "saved");
  assert.equal(fetchCalls, 3);

  savedText = beltYaml({
    name: "saved-partial",
    tasks: ["check website links"],
  });
  now = new Date("2026-12-30T12:04:00.000Z");
  offline = true;
  publicIndex = createIndex();
  const reopened = await discoverBelts({
    needs: NEEDS,
    library,
    publicIndex,
  });
  assert.equal(reopened.next, "offer-partial");
  assert.deepEqual(publicNames(reopened), ["replacement-public"]);
  assert.equal(reopened.publicData.status, "stale");
  assert.equal(fetchCalls, 4);
});
