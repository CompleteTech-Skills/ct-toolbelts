import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = "sha256:" + "a".repeat(64);

function beltYaml({ name, version = "1.0.0", tasks, mixed = false }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${name} belt for offline discovery.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    ...(mixed ? ["  - build", "  - Check links"] : []),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
  ];
  if (mixed) {
    lines.push(
      "  - kind: tool",
      `    server: ${name}-tools`,
      `    package: npm:@example-org/${name}-tools@1.2.3`,
      "    tools:",
      "      - name: check_links",
      `        fingerprint: ${FINGERPRINT}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function memoryFile(initial) {
  let value = initial;
  return {
    async read() {
      return value;
    },
    async replace(next) {
      value = next;
    },
  };
}

function publicNames(result) {
  return result.matches
    .filter((match) => match.candidate.source === "public")
    .map((match) => match.candidate.entry.name)
    .sort();
}

test("temporary belt files round trip through cached offline public discovery", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-roundtrip-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const source = new Map([
    ["alpha.yaml", beltYaml({ name: "alpha", tasks: ["audit dependencies"] })],
    ["bravo.yaml", beltYaml({ name: "bravo", tasks: ["format documents"] })],
    [
      "charlie.yaml",
      beltYaml({ name: "charlie", tasks: ["review accessibility"] }),
    ],
    [
      "delta-mixed.yaml",
      beltYaml({
        name: "delta-mixed",
        tasks: ["deploy static pages"],
        mixed: true,
      }),
    ],
    ["echo.yaml", beltYaml({ name: "echo", tasks: ["write release notes"] })],
    ["foxtrot.yaml", beltYaml({ name: "foxtrot", tasks: ["check a website"] })],
    [
      "zulu.yaml",
      beltYaml({ name: "zulu", tasks: ["inspect database migrations"] }),
    ],
  ]);
  for (const [name, text] of source) {
    await writeFile(path.join(beltsFolder, name), text, "utf8");
  }

  const files = await readBeltFolder(beltsFolder);
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  assert.equal(built.list.belts.length, source.size);
  const committedFixturePath = path.join(root, "committed-index.json");
  await writeFile(committedFixturePath, built.text, "utf8");
  assert.equal(
    isListCurrent(await readFile(committedFixturePath, "utf8"), built.text),
    true,
  );

  let responseBody = built.text;
  let responseCount = 0;
  const fetch = async () => {
    responseCount += 1;
    return new Response(responseBody, { status: 200 });
  };
  const cache = memoryFile(undefined);
  const makeIndex = () =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file: cache,
      fetch,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
      keepMs: 60_000,
      parse: parsePublicBeltList,
    });
  const library = {
    async list() {
      return { entries: [], unreadable: [] };
    },
  };
  const firstIndex = makeIndex();

  const initialQueries = [
    ["audit dependencies", "alpha"],
    ["format documents", "bravo"],
    ["review accessibility", "charlie"],
    ["deploy static pages", "delta-mixed"],
    ["inspect database migrations", "zulu"],
  ];
  for (const [query, expected] of initialQueries) {
    const found = await discoverBelts({
      needs: [query],
      library,
      publicIndex: firstIndex,
    });
    assert.deepEqual(publicNames(found), [expected]);
  }
  assert.equal(responseCount, 1);

  const reopenedIndex = makeIndex();
  const cachedDifferentSearch = await discoverBelts({
    needs: ["check a website"],
    library,
    publicIndex: reopenedIndex,
  });
  assert.deepEqual(publicNames(cachedDifferentSearch), ["foxtrot"]);
  assert.equal(responseCount, 1);

  const changed = beltYaml({
    name: "alpha",
    version: "2.0.0",
    tasks: ["plan launch events"],
  });
  await writeFile(path.join(beltsFolder, "alpha.yaml"), changed, "utf8");
  const rebuilt = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(rebuilt.ok, true);
  assert.equal(
    isListCurrent(await readFile(committedFixturePath, "utf8"), rebuilt.text),
    false,
  );

  responseBody = rebuilt.text;
  const refreshed = await discoverBelts({
    needs: ["plan launch events"],
    library,
    publicIndex: reopenedIndex,
    refreshPublic: true,
  });
  assert.deepEqual(publicNames(refreshed), ["alpha"]);
  assert.equal(responseCount, 2);
  assert.equal(refreshed.publicData.status, "download");

  const removedOldTask = await discoverBelts({
    needs: ["audit dependencies"],
    library,
    publicIndex: reopenedIndex,
  });
  assert.deepEqual(publicNames(removedOldTask), []);
  const unchangedStillFound = await discoverBelts({
    needs: ["inspect database migrations"],
    library,
    publicIndex: reopenedIndex,
  });
  assert.deepEqual(publicNames(unchangedStillFound), ["zulu"]);
  assert.equal(responseCount, 2);
});
