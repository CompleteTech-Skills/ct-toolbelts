import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const PHRASES = {
  description: "review dependency updates",
  task: "audit package integrity",
};

function beltText({ name, description, task, quoteValues = false }) {
  const value = (text) => (quoteValues ? JSON.stringify(text) : text);
  return [
    "format_version: 1",
    `name: ${value(name)}`,
    'version: "1.0.0"',
    `description: ${value(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${value(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${value(`${name}-skill`)}`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function files(swapped = false) {
  const alpha = {
    name: "alpha",
    description: swapped ? PHRASES.task : PHRASES.description,
    task: swapped ? PHRASES.description : PHRASES.task,
  };
  const bravo = {
    name: "bravo",
    description: PHRASES.description,
    task: PHRASES.task,
  };
  return [alpha, bravo].map(({ name, ...fields }) => ({
    name: `${name}.yaml`,
    text: beltText({ name, ...fields }),
  }));
}

function build(input) {
  const result = buildBeltList(input);
  assert.equal(
    result.ok,
    true,
    result.ok ? "" : result.problems.map(({ message }) => message).join("\n"),
  );
  return result;
}

function entriesByFile(text) {
  return new Map(
    parsePublicBeltList(text).map((entry) => {
      const [, file] = JSON.parse(entry.id.slice("belt:".length));
      return [file, entry];
    }),
  );
}

function sourceDigest(text) {
  return createHash("sha256")
    .update(text.replaceAll("\r\n", "\n"))
    .digest("hex");
}

test("description and task phrases keep their field and belt attribution through exchange", () => {
  const originalFiles = files();
  const exchangedFiles = files(true);
  const original = build(originalFiles);
  const exchanged = build(exchangedFiles);

  assert.equal(
    build([...originalFiles].reverse()).text,
    original.text,
    "file input order must not change the generated list",
  );
  assert.equal(
    build([...exchangedFiles].reverse()).text,
    exchanged.text,
    "file input order must not change the exchanged list",
  );
  assert.equal(isListCurrent(original.text, exchanged.text), false);

  const before = entriesByFile(original.text);
  const after = entriesByFile(exchanged.text);
  const originalRecords = new Map(
    original.list.belts.map((record) => [record.file, record]),
  );
  const exchangedRecords = new Map(
    exchanged.list.belts.map((record) => [record.file, record]),
  );
  for (const file of ["belts/alpha.yaml", "belts/bravo.yaml"]) {
    assert.equal(before.get(file).description, PHRASES.description);
    assert.deepEqual(before.get(file).tasks.value.map(taskText), [
      PHRASES.task,
    ]);
    assert.equal(exchangedRecords.get(file).belt.version, "1.0.0");
    assert.deepEqual(
      exchangedRecords.get(file).belt.items,
      originalRecords.get(file).belt.items,
    );
  }

  assert.equal(after.get("belts/alpha.yaml").description, PHRASES.task);
  assert.deepEqual(after.get("belts/alpha.yaml").tasks.value.map(taskText), [
    PHRASES.description,
  ]);
  assert.equal(after.get("belts/bravo.yaml").description, PHRASES.description);
  assert.deepEqual(after.get("belts/bravo.yaml").tasks.value.map(taskText), [
    PHRASES.task,
  ]);

  for (const phrase of Object.values(PHRASES)) {
    const count = (value) =>
      [...value.values()].reduce(
        (total, entry) =>
          total +
          Number(entry.description === phrase) +
          entry.tasks.value.filter((task) => taskText(task) === phrase).length,
        0,
      );
    assert.equal(count(before), count(after));
  }

  const crlfFiles = originalFiles.map((file) => ({
    ...file,
    text: file.text.replaceAll("\n", "\r\n"),
  }));
  const crlf = build(crlfFiles);
  assert.equal(crlf.text, original.text);
  assert.equal(
    isListCurrent(original.text.replaceAll("\n", "\r\n"), crlf.text),
    true,
  );
  assert.deepEqual(entriesByFile(crlf.text), before);
  assert.equal(crlf.list.belts[0].sha256, sourceDigest(originalFiles[0].text));

  const quotedFiles = originalFiles.map((file) => {
    const name = file.name.slice(0, -".yaml".length);
    return {
      name: file.name,
      text: beltText({
        name,
        description: PHRASES.description,
        task: PHRASES.task,
        quoteValues: true,
      }),
    };
  });
  const quoted = build(quotedFiles);
  const quotedEntries = entriesByFile(quoted.text);
  for (const index of [0, 1]) {
    assert.notEqual(
      quoted.list.belts[index].sha256,
      original.list.belts[index].sha256,
    );
  }
  assert.notEqual(quoted.text, original.text);
  assert.equal(isListCurrent(original.text, quoted.text), false);
  assert.deepEqual(quotedEntries, before);
});
