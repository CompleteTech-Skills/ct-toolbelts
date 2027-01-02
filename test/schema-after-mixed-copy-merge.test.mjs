import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(validationExample, "documented mandatory validation exists");
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};
const fingerprint = (index) =>
  `sha256:${index.toString(16).padStart(2, "0").repeat(32)}`;
const tool = (index) => ({
  name: `tool_${index}`,
  fingerprint: fingerprint(index),
});
const belt = (items) => ({
  format_version: 1,
  name: "merge-boundary",
  version: "1.0.0",
  items,
});
const server = (tools, origin = true) => ({
  kind: "tool",
  server: "shared-tools",
  ...(origin ? { package: "npm:@example-org/shared-tools@1.0.0" } : {}),
  tools,
});
const validate = (candidate, mode) => validateBelt(candidate, validators[mode]);
const read = (candidate, mode) => readBelt(JSON.stringify(candidate), mode);

test("merged distinct tools cross the inclusive per-server schema boundary", () => {
  for (const count of [49, 50, 51]) {
    const split = Math.floor(count / 2);
    const existing = [server(Array.from({ length: split }, (_, i) => tool(i)))];
    const added = [
      server(Array.from({ length: count - split }, (_, i) => tool(split + i))),
    ];
    const beforeExisting = structuredClone(existing);
    const beforeAdded = structuredClone(added);
    const merged = mergeBeltItems(existing, added);
    const candidate = belt(merged.items);
    const expected = count <= 50;

    assert.deepEqual(merged.conflicts, [], `${count}: no merge conflict`);
    assert.equal(merged.items[0].tools.length, count);
    assert.deepEqual(existing, beforeExisting, `${count}: existing untouched`);
    assert.deepEqual(added, beforeAdded, `${count}: added untouched`);
    for (const mode of ["local", "portable"]) {
      assert.equal(validate(candidate, mode), expected, `Ajv ${mode} ${count}`);
      assert.equal(
        read(candidate, mode).ok,
        expected,
        `readBelt ${mode} ${count}`,
      );
    }

    if (count === 51) {
      candidate.items[0].tools.pop();
      for (const mode of ["local", "portable"]) {
        assert.equal(validate(candidate, mode), true, `repaired Ajv ${mode}`);
        assert.equal(
          read(candidate, mode).ok,
          true,
          `repaired readBelt ${mode}`,
        );
      }
    }
  }
});

test("identical repeated tools deduplicate without conflict or input mutation", () => {
  const shared = tool(1);
  const existing = [server([tool(0), shared])];
  const added = [server([structuredClone(shared), tool(2)])];
  const beforeExisting = structuredClone(existing);
  const beforeAdded = structuredClone(added);

  const merged = mergeBeltItems(existing, added);
  const candidate = belt(merged.items);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(
    merged.items[0].tools.map(({ name }) => name),
    ["tool_0", "tool_1", "tool_2"],
  );
  assert.deepEqual(existing, beforeExisting);
  assert.deepEqual(added, beforeAdded);
  for (const mode of ["local", "portable"]) {
    assert.equal(validate(candidate, mode), true, `Ajv ${mode}`);
    assert.equal(read(candidate, mode).ok, true, `readBelt ${mode}`);
  }
});

test("fingerprint and origin conflicts are distinct from candidate validity", () => {
  const existing = [server([tool(1)])];
  const added = [server([{ name: "tool_1", fingerprint: fingerprint(2) }])];
  const beforeExisting = structuredClone(existing);
  const beforeAdded = structuredClone(added);
  const fingerprintMerge = mergeBeltItems(existing, added);
  const fingerprintCandidate = belt(fingerprintMerge.items);

  assert.deepEqual(fingerprintMerge.conflicts, ["shared-tools/tool_1"]);
  assert.equal(fingerprintMerge.items[0].tools[0].fingerprint, fingerprint(1));
  for (const mode of ["local", "portable"]) {
    assert.equal(validate(fingerprintCandidate, mode), true);
    assert.equal(read(fingerprintCandidate, mode).ok, true);
  }

  const originMerge = mergeBeltItems(existing, [
    {
      kind: "tool",
      server: "shared-tools",
      url: "https://mcp.example.org/shared-tools",
      tools: [tool(3)],
    },
  ]);
  assert.deepEqual(originMerge.conflicts, ["shared-tools/tool_3"]);
  assert.equal(originMerge.items[0].tools.length, 1);
  assert.deepEqual(existing, beforeExisting);
  assert.deepEqual(added, beforeAdded);
});

test("addressless merged server follows local-only business rules", () => {
  const existing = [server([tool(0)], false)];
  const added = [server([tool(1)], false)];
  const beforeExisting = structuredClone(existing);
  const beforeAdded = structuredClone(added);
  const merged = mergeBeltItems(existing, added);
  const candidate = belt(merged.items);

  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.items[0].tools.length, 2);
  assert.deepEqual(existing, beforeExisting);
  assert.deepEqual(added, beforeAdded);
  assert.equal(validate(candidate, "local"), true);
  assert.equal(read(candidate, "local").ok, true);
  assert.equal(validate(candidate, "portable"), false);
  assert.equal(read(candidate, "portable").ok, false);
});
