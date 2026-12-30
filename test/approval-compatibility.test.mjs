import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

test("legacy callers typecheck without weakening the approval facts contract", () => {
  const dir = mkdtempSync(join(tmpdir(), "approval-types-"));
  try {
    const fixture = join(dir, "caller.mts");
    const modulePath = fileURLToPath(
      new URL("../packages/core/src/approval-decisions.ts", import.meta.url),
    );
    const prefix = `import { decideApproval } from ${JSON.stringify(modulePath)};
const facts = { operation: "load", itemId: "item", currentVersion: "v1", isNewItem: false, scan: "passed", scope: "belt", scopeId: "belt", setting: "one-time" } as const;
`;
    writeFileSync(
      fixture,
      prefix +
        `decideApproval({ ...facts, tableRowDisclosed: true });
decideApproval({ ...facts, tableRowDisclosed: 'yes' });
decideApproval({ ...facts, unexpected: true });
`,
    );
    const program = ts.createProgram([fixture], {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      allowImportingTsExtensions: true,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: [],
    });
    const lines = ts
      .getPreEmitDiagnostics(program)
      .map(
        (diagnostic) =>
          diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start).line,
      );
    assert.deepEqual(lines, [3, 4]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy disclosure does not affect approval or replace evidence", () => {
  const facts = {
    operation: "load",
    itemId: "item",
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    scope: "belt",
    scopeId: "belt",
    setting: "one-time",
  };
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt",
    setting: "one-time",
    operations: ["load"],
    itemId: "item",
    approvedVersion: "v1",
  };
  for (const value of [true, false]) {
    assert.deepEqual(
      decideApproval({ ...facts, tableRowDisclosed: value }),
      decideApproval(facts),
    );
    assert.deepEqual(
      decideApproval({ ...facts, evidence, tableRowDisclosed: value }),
      decideApproval({ ...facts, evidence }),
    );
    assert.equal(
      decideApproval({ ...facts, tableRowDisclosed: value })
        .requiresHumanApproval,
      true,
    );
    assert.equal(
      decideApproval({ ...facts, evidence, tableRowDisclosed: value }).outcome,
      "allowed",
    );
  }
});
