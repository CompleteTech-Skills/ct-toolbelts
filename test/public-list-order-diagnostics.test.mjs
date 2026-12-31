import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { diagnosePublicListOrder } from "../packages/core/src/public-list-order-diagnostics.ts";

function belt(name, version = "1.0.0") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - test ${name}`,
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

function build(names, versions = {}) {
  const result = buildBeltList(
    names.map((name) => ({
      name: `${name}.yaml`,
      text: belt(name, versions[name]),
    })),
  );
  assert.equal(result.ok, true);
  return result;
}

function orderedFiles(result) {
  return result.list.belts.map(({ file }) => file);
}

test("reports misplaced files for a rotation and reversal only", () => {
  const built = build(["alpha", "bravo", "charlie", "delta"]);
  const rotated = {
    ...built.list,
    belts: [
      built.list.belts[1],
      built.list.belts[2],
      built.list.belts[3],
      built.list.belts[0],
    ],
  };
  const result = diagnosePublicListOrder(
    `${JSON.stringify(rotated, null, 2)}\n`,
    built,
  );
  assert.deepEqual(result, {
    kind: "ordering",
    misplaced: [
      { file: "belts/bravo.yaml", expectedPosition: 2, observedPosition: 1 },
      { file: "belts/charlie.yaml", expectedPosition: 3, observedPosition: 2 },
      { file: "belts/delta.yaml", expectedPosition: 4, observedPosition: 3 },
      { file: "belts/alpha.yaml", expectedPosition: 1, observedPosition: 4 },
    ],
  });

  const reversed = { ...built.list, belts: [...built.list.belts].reverse() };
  assert.equal(
    diagnosePublicListOrder(`${JSON.stringify(reversed, null, 2)}\n`, built)
      .kind,
    "ordering",
  );
});

test("reports membership issues without turning insertion shifts into order errors", () => {
  const built = build(["alpha", "bravo", "charlie", "delta"]);
  const inserted = {
    file: "belts/inserted.yaml",
    sha256: "0".repeat(64),
    belt: { format_version: 1, name: "inserted", version: "1.0.0", items: [] },
  };
  const committed = {
    ...built.list,
    belts: [built.list.belts[0], inserted, ...built.list.belts.slice(1)],
  };
  const result = diagnosePublicListOrder(
    `${JSON.stringify(committed, null, 2)}\n`,
    built,
  );
  assert.equal(result.kind, "entries");
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, ["belts/inserted.yaml"]);
  assert.deepEqual(result.repeated, []);
  assert.deepEqual(result.changed, []);
  assert.equal("misplaced" in result, false);
});

test("separates repeated paths, changed contents, and formatting differences", () => {
  const built = build(["alpha", "bravo"]);
  const repeated = {
    ...built.list,
    belts: [built.list.belts[0], built.list.belts[0], built.list.belts[1]],
  };
  const repeatedResult = diagnosePublicListOrder(
    `${JSON.stringify(repeated, null, 2)}\n`,
    built,
  );
  assert.equal(repeatedResult.kind, "entries");
  assert.deepEqual(repeatedResult.repeated, ["belts/alpha.yaml"]);

  const changed = build(["alpha", "bravo"], { alpha: "1.0.1" });
  const changedResult = diagnosePublicListOrder(built.text, changed);
  assert.equal(changedResult.kind, "entries");
  assert.deepEqual(changedResult.changed, ["belts/alpha.yaml"]);

  const formatted = `${built.text.trim()}   \n`;
  assert.equal(isListCurrent(formatted, built.text), false);
  assert.deepEqual(diagnosePublicListOrder(formatted, built), {
    kind: "formatting",
  });
});

test("does not diagnose unreadable data or override isListCurrent", () => {
  const built = build(["alpha", "bravo"]);
  assert.deepEqual(diagnosePublicListOrder("{broken", built), {
    kind: "unreadable",
    source: "committed",
  });
  assert.deepEqual(
    diagnosePublicListOrder(built.text, { ok: false, problems: [] }),
    {
      kind: "unreadable",
      source: "built",
    },
  );
  assert.deepEqual(diagnosePublicListOrder(built.text, built), {
    kind: "current",
  });
});

test("shuffled source enumeration produces stable diagnostics", () => {
  const sorted = build(["alpha", "bravo", "charlie"]);
  const shuffled = build(["charlie", "alpha", "bravo"]);
  assert.deepEqual(orderedFiles(sorted), orderedFiles(shuffled));
  const rotated = {
    ...sorted.list,
    belts: [...sorted.list.belts.slice(1), sorted.list.belts[0]],
  };
  const text = `${JSON.stringify(rotated, null, 2)}\n`;
  assert.deepEqual(
    diagnosePublicListOrder(text, sorted),
    diagnosePublicListOrder(text, shuffled),
  );
});
