import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const baseBelt = {
  format_version: 1,
  name: "ipv6-check",
  version: "1.0.0",
  items: [
    {
      kind: "tool",
      server: "ipv6-server",
      url: "https://[2001:db8::1]/",
      tools: [{ name: "probe", fingerprint: `sha256:${"a".repeat(64)}` }],
    },
  ],
};

function urlFor(address, suffix = "") {
  return `https://[${address}]${suffix}`;
}

function testBeltUrl(url) {
  const belt = structuredClone(baseBelt);
  belt.items[0].url = url;
  return belt;
}

function checkStages(spelling, expectedSchema, expectedParser) {
  const belt = testBeltUrl(spelling);
  const schemaLocal = validateLocal(belt);
  const schemaPortable = validatePortable(belt);
  const readerLocal = readBelt(JSON.stringify(belt), "local").ok;
  const readerPortable = readBelt(JSON.stringify(belt), "portable").ok;
  let whatwg;
  try {
    new URL(spelling);
    whatwg = true;
  } catch {
    whatwg = false;
  }
  const observed = {
    "Ajv local schema": schemaLocal,
    "Ajv portable schema": schemaPortable,
    "belt reader local": readerLocal,
    "belt reader portable": readerPortable,
    "WHATWG URL parser": whatwg,
  };
  const disagreements = Object.entries(observed)
    .filter(([stage, result]) => {
      if (stage === "WHATWG URL parser")
        return expectedParser !== undefined && result !== expectedParser;
      return result !== expectedSchema;
    })
    .map(([stage, result]) => `${spelling} — ${stage}: ${result}`);
  assert.deepEqual(disagreements, [], disagreements.join("\n"));
}

test("bracketed IPv6 compression agrees across both schemas and the reader", () => {
  // Each fixture has exactly eight groups; every compressed spelling removes
  // one through seven groups at the start, middle, and end where possible.
  const cases = [];
  for (let zeroCount = 1; zeroCount <= 7; zeroCount++) {
    for (let start = 0; start + zeroCount <= 8; start++) {
      const groups = Array.from({ length: 8 }, (_, index) =>
        index >= start && index < start + zeroCount
          ? "0"
          : (index + 1).toString(16).padStart((index % 4) + 1, "0"),
      );
      const full = groups.join(":");
      const compressed = `${groups.slice(0, start).join(":")}::${groups
        .slice(start + zeroCount)
        .join(":")}`;
      for (const [suffix, label] of [
        ["", "bare"],
        [":8443/mcp", "port and path"],
        [":65535/a%20b?x=1#part", "port, path, query and fragment"],
      ]) {
        cases.push({
          label: `${zeroCount} zeros at group ${start + 1}, ${label}`,
          full: urlFor(full, suffix),
          compressed: urlFor(compressed, suffix),
        });
      }
    }
  }

  for (const { label, full, compressed } of cases) {
    assert.equal(
      new URL(full).hostname,
      new URL(compressed).hostname,
      `${label}: full and compressed fixtures identify the same host`,
    );
    checkStages(full, true, true);
    checkStages(compressed, true, true);
  }
});

test("rejects malformed IPv6 group counts, widths, and embedded IPv4", () => {
  const invalid = [
    ["https://[1:2:3:4:5:6:7]/", false], // seven explicit groups, no compression
    ["https://[1:2:3:4:5:6:7:8:9]/", false], // nine groups
    ["https://[1:2:3:4:5:6:7:8:9::]/", false], // too many groups with compression
    ["https://[12345:2:3:4:5:6:7:8]/", false], // group wider than four digits
    ["https://[1:2:3:4:5:6:7:10000]/", false], // final group too wide
    ["https://[1:2:3:4:5:6:7:00000]/", false], // padded group too wide
    ["https://[::ffff:192.0.2.1]/", true], // excluded by the belt format
    ["https://[::192.0.2.1]/", true],
  ];
  for (const [spelling, parserAccepts] of invalid)
    checkStages(spelling, false, parserAccepts);
});
