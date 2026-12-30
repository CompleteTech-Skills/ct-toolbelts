import test from "node:test";
import assert from "node:assert/strict";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

function beltFile(name, description) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      ...(description === undefined ? [] : [`description: ${description}`]),
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/skills",
      `    path: skills/${name}`,
      `    commit: ${"a".repeat(40)}`,
      "",
    ].join("\n"),
  };
}

function makeExactLimitFiles() {
  const target = PUBLIC_LIST_MAX_BYTES;
  let low = 1;
  let high = 10000;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const files = Array.from({ length: middle }, (_, i) =>
      beltFile(`belt-${String(i).padStart(5, "0")}`, undefined),
    );
    const result = buildBeltList(files);
    if (result.ok && Buffer.byteLength(result.text, "utf8") < target)
      low = middle;
    else high = middle - 1;
  }

  const files = Array.from({ length: low }, (_, i) =>
    beltFile(`belt-${String(i).padStart(5, "0")}`, undefined),
  );
  let result = buildBeltList(files);
  assert.equal(result.ok, true);
  const baselineBytes = Buffer.byteLength(result.text, "utf8");
  const shortfall = target - baselineBytes;
  assert.ok(shortfall >= 0 && shortfall <= 500);
  const probe = [...files];
  probe[probe.length - 1] = beltFile(
    `belt-${String(low - 1).padStart(5, "0")}`,
    "x",
  );
  const probeResult = buildBeltList(probe);
  assert.equal(probeResult.ok, true);
  const descriptionOverhead =
    Buffer.byteLength(probeResult.text, "utf8") - baselineBytes - 1;
  files[files.length - 1] = beltFile(
    `belt-${String(low - 1).padStart(5, "0")}`,
    "x".repeat(shortfall - descriptionOverhead),
  );
  result = buildBeltList(files);
  assert.equal(result.ok, true);
  assert.equal(Buffer.byteLength(result.text, "utf8"), target);
  return files;
}

test("accepts the exact five MiB serialized UTF-8 boundary", () => {
  const result = buildBeltList(makeExactLimitFiles());
  assert.equal(result.ok, true);
  assert.equal(Buffer.byteLength(result.text, "utf8"), PUBLIC_LIST_MAX_BYTES);
});

test("counts multibyte UTF-8 bytes and rejects formatted output over budget", () => {
  const file = beltFile("unicode", "é".repeat(250));
  const valid = buildBeltList([file]);
  assert.equal(valid.ok, true);
  assert.ok(Buffer.byteLength(valid.text, "utf8") > valid.text.length);

  const many = Array.from({ length: 10000 }, (_, i) =>
    beltFile(`unicode-${String(i).padStart(5, "0")}`, "é".repeat(250)),
  );
  const over = buildBeltList(many);
  assert.equal(over.ok, false);
  assert.match(over.problems[0].message, /5 MiB/);
});

test("a large collection of individually valid belts returns a build problem", () => {
  const files = Array.from({ length: 8000 }, (_, i) =>
    beltFile(`large-${String(i).padStart(5, "0")}`, "x".repeat(500)),
  );
  const result = buildBeltList(files);
  assert.equal(result.ok, false);
  assert.match(result.problems[0].message, /5 MiB/);
  assert.equal(result.problems[0].file, "belts/index.json");
});

test("keeps normal output byte-identical and the reader accepts it in memory", async () => {
  const result = buildBeltList([beltFile("tiny", "Small belt")]);
  assert.equal(result.ok, true);
  const expected = `${JSON.stringify(result.list, null, 2)}\n`;
  assert.equal(result.text, expected);

  let saved;
  const index = createPublicBeltIndex({
    url: "https://example.test/index.json",
    file: {
      async read() {
        return saved;
      },
      async replace(value) {
        saved = value;
      },
    },
    fetch: async () => new Response(result.text, { status: 200 }),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    parse: parsePublicBeltList,
  });
  const read = await index.get();
  assert.equal(read.from, "download");
  assert.equal(read.entries.length, 1);
  assert.equal(read.entries[0].name, "tiny");
});
