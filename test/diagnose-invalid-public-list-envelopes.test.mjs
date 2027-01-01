import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { diagnosePublicListOrder } from "../packages/core/src/public-list-order-diagnostics.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

function syntheticBelt(name, version = "1.0.0") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - check ${name}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    '    commit: "0123456789abcdef0123456789abcdef01234567"',
    "",
  ].join("\n");
}

function buildSynthetic(names, versions = {}) {
  const result = buildBeltList(
    names.map((name) => ({
      name: `${name}.yaml`,
      text: syntheticBelt(name, versions[name]),
    })),
  );
  assert.equal(result.ok, true);
  return result;
}

function serialize(value, { compact = false, crlf = false } = {}) {
  const raw = compact
    ? `${JSON.stringify(value)}\n`
    : `${JSON.stringify(value, null, 2)}\n`;
  return crlf ? raw.replace(/\n/g, "\r\n") : raw;
}

function invalidEnvelopeCases(belts) {
  return [
    {
      name: "extra top-level key",
      json: JSON.stringify({ list_version: 1, belts, extra: true }, null, 2),
    },
    {
      name: "extra null top-level key",
      json: JSON.stringify({ list_version: 1, belts, note: null }, null, 2),
    },
    {
      name: "__proto__ top-level key",
      json: `{"list_version":1,"belts":${JSON.stringify(belts)},"__proto__":{"list_version":1}}`,
    },
    {
      name: "missing list_version",
      json: JSON.stringify({ belts }, null, 2),
    },
    {
      name: "list_version 2",
      json: JSON.stringify({ list_version: 2, belts }, null, 2),
    },
    {
      name: "list_version 0",
      json: JSON.stringify({ list_version: 0, belts }, null, 2),
    },
    {
      name: "string list_version",
      json: JSON.stringify({ list_version: "1", belts }, null, 2),
    },
    {
      name: "boolean list_version",
      json: JSON.stringify({ list_version: true, belts }, null, 2),
    },
    {
      name: "missing belts",
      json: JSON.stringify({ list_version: 1 }, null, 2),
    },
    {
      name: "non-array belts",
      json: JSON.stringify({ list_version: 1, belts: {} }, null, 2),
    },
    {
      name: "top-level array",
      json: JSON.stringify(belts, null, 2),
    },
    {
      name: "top-level null",
      json: "null",
    },
    {
      name: "invalid json",
      json: '{"list_version":1,"belts":[',
    },
  ];
}

test("rejects invalid envelopes alone and when combined with secondary differences", async (t) => {
  const built = buildSynthetic(["alpha", "bravo", "charlie"]);
  const changedBuilt = buildSynthetic(["alpha", "bravo", "charlie"], {
    alpha: "1.0.1",
  });

  const variants = [
    { name: "matching entries", belts: built.list.belts },
    {
      name: "rotated order",
      belts: [built.list.belts[1], built.list.belts[2], built.list.belts[0]],
    },
    { name: "changed entry", belts: changedBuilt.list.belts },
    {
      name: "repeated filename",
      belts: [built.list.belts[0], built.list.belts[0], built.list.belts[1]],
    },
    {
      name: "missing entry",
      belts: [built.list.belts[0], built.list.belts[2]],
    },
    {
      name: "extra entry",
      belts: [
        ...built.list.belts,
        {
          file: "belts/delta.yaml",
          sha256: "0".repeat(64),
          belt: {
            format_version: 1,
            name: "delta",
            version: "1.0.0",
            items: [],
          },
        },
      ],
    },
  ];

  for (const variant of variants) {
    for (const envelope of invalidEnvelopeCases(variant.belts)) {
      for (const formatting of [
        { label: "LF", transform: (s) => `${s}\n` },
        {
          label: "whitespace and CRLF",
          transform: (s) => `${s.replace(/\n/g, "\r\n")}   \r\n`,
        },
      ]) {
        await t.test(
          `${envelope.name} + ${variant.name} (${formatting.label})`,
          () => {
            const text = formatting.transform(envelope.json);
            assert.deepEqual(diagnosePublicListOrder(text, built), {
              kind: "unreadable",
              source: "committed",
            });
            assert.throws(() => parsePublicBeltList(text), TypeError);
          },
        );
      }
    }
  }
});

test("keeps diagnostics for recognized envelopes across order, entries, whitespace, and line endings", () => {
  const built = buildSynthetic(["alpha", "bravo", "charlie"]);
  const changedBuilt = buildSynthetic(["alpha", "bravo", "charlie"], {
    bravo: "2.0.0",
  });

  // Exact match and CRLF-only match are both accepted by parsePublicBeltList.
  const crlfCurrent = serialize(built.list, { crlf: true });
  assert.deepEqual(diagnosePublicListOrder(built.text, built), {
    kind: "current",
  });
  assert.deepEqual(diagnosePublicListOrder(crlfCurrent, built), {
    kind: "current",
  });
  assert.equal(parsePublicBeltList(built.text).length, 3);
  assert.equal(parsePublicBeltList(crlfCurrent).length, 3);

  // Whitespace / compact formatting with reversed top-level key order.
  const reorderedKeys = {
    belts: built.list.belts,
    list_version: 1,
  };
  const compactFormatting = serialize(reorderedKeys, {
    compact: true,
    crlf: true,
  });
  assert.deepEqual(diagnosePublicListOrder(compactFormatting, built), {
    kind: "formatting",
  });
  assert.deepEqual(
    parsePublicBeltList(compactFormatting),
    parsePublicBeltList(built.text),
  );

  // Rotated order in a valid envelope.
  const rotated = {
    list_version: 1,
    belts: [built.list.belts[1], built.list.belts[2], built.list.belts[0]],
  };
  const rotatedText = serialize(rotated, { crlf: true });
  assert.deepEqual(diagnosePublicListOrder(rotatedText, built), {
    kind: "ordering",
    misplaced: [
      { file: "belts/bravo.yaml", expectedPosition: 2, observedPosition: 1 },
      { file: "belts/charlie.yaml", expectedPosition: 3, observedPosition: 2 },
      { file: "belts/alpha.yaml", expectedPosition: 1, observedPosition: 3 },
    ],
  });
  assert.equal(parsePublicBeltList(rotatedText).length, 3);

  // Changed entry in a valid envelope.
  const changedText = serialize(changedBuilt.list, { compact: true });
  assert.deepEqual(diagnosePublicListOrder(changedText, built), {
    kind: "entries",
    missing: [],
    extra: [],
    repeated: [],
    changed: ["belts/bravo.yaml"],
  });
  assert.equal(parsePublicBeltList(changedText).length, 3);

  // Repeated filename in a valid envelope (diagnostic classifies it; reader rejects duplicates).
  const repeated = {
    list_version: 1,
    belts: [built.list.belts[0], built.list.belts[0], built.list.belts[2]],
  };
  const repeatedText = serialize(repeated);
  assert.deepEqual(diagnosePublicListOrder(repeatedText, built), {
    kind: "entries",
    missing: ["belts/bravo.yaml"],
    extra: ["belts/alpha.yaml"],
    repeated: ["belts/alpha.yaml"],
    changed: [],
  });
  assert.throws(() => parsePublicBeltList(repeatedText), TypeError);

  // Added (extra) entry in a valid envelope.
  const deltaBuilt = buildSynthetic(["delta"]);
  const withExtra = {
    list_version: 1,
    belts: [...built.list.belts, deltaBuilt.list.belts[0]],
  };
  const withExtraText = serialize(withExtra, { crlf: true });
  assert.deepEqual(diagnosePublicListOrder(withExtraText, built), {
    kind: "entries",
    missing: [],
    extra: ["belts/delta.yaml"],
    repeated: [],
    changed: [],
  });
  assert.equal(parsePublicBeltList(withExtraText).length, 4);

  // Missing entry in a valid envelope.
  const missingText = serialize({
    list_version: 1,
    belts: [built.list.belts[0], built.list.belts[1]],
  });
  assert.deepEqual(diagnosePublicListOrder(missingText, built), {
    kind: "entries",
    missing: ["belts/charlie.yaml"],
    extra: [],
    repeated: [],
    changed: [],
  });
  assert.equal(parsePublicBeltList(missingText).length, 2);
});

test("invalid built result takes priority over invalid committed envelope", () => {
  const invalidBuilt = {
    ok: false,
    problems: [{ file: "belts/bad.yaml", message: "invalid belt" }],
  };
  const invalidEnvelope = JSON.stringify({
    list_version: 2,
    belts: [],
    extra: true,
  });

  assert.deepEqual(diagnosePublicListOrder(invalidEnvelope, invalidBuilt), {
    kind: "unreadable",
    source: "built",
  });
  assert.deepEqual(diagnosePublicListOrder("{not-json", invalidBuilt), {
    kind: "unreadable",
    source: "built",
  });
});

test("rebuilding from shuffled inputs gives a clean current result", () => {
  const sorted = buildSynthetic(["alpha", "bravo", "charlie"]);
  const shuffled = buildSynthetic(["charlie", "alpha", "bravo"]);
  assert.equal(shuffled.text, sorted.text);
  assert.deepEqual(diagnosePublicListOrder(sorted.text, shuffled), {
    kind: "current",
  });
  assert.deepEqual(diagnosePublicListOrder(shuffled.text, sorted), {
    kind: "current",
  });
});
