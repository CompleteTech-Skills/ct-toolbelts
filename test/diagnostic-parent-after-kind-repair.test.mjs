import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { groupBeltProblemsByParent } from "../packages/core/src/belt-diagnostic-parent-groups.ts";
import { orderBeltProblemsBySourceLine } from "../packages/core/src/belt-diagnostic-source-order.ts";

const VALID_FP_A = `sha256:${"a".repeat(64)}`;
const VALID_FP_B = `sha256:${"b".repeat(64)}`;
const HEADER = [
  "format_version: 1",
  "name: kind-repair-journey",
  "version: 1.0.0",
];

function toolItem({
  kind = "tool",
  server = "shared-tools",
  pkg,
  toolName = "tool_alpha",
  fingerprint = "sha256:bad",
  extraTools = [],
}) {
  return [
    `  - kind: ${kind}`,
    `    server: ${server}`,
    ...(pkg === undefined ? [] : [`    package: ${pkg}`]),
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
    ...extraTools.flatMap((extra) => [
      `      - name: ${extra.name}`,
      `        fingerprint: ${extra.fingerprint}`,
    ]),
  ];
}

function buildBelt(items) {
  return [...HEADER, "items:", ...items.flat(), ""].join("\n");
}

function sourceLine(text, marker, occurrence = 0) {
  const matches = text
    .split("\n")
    .flatMap((line, index) => (line.includes(marker) ? [index + 1] : []));
  assert.ok(
    occurrence < matches.length,
    `missing source marker ${JSON.stringify(marker)} occurrence ${occurrence}`,
  );
  return matches[occurrence];
}

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
}

function assertMatchesReader(result, text) {
  assertNoPartialBelt(result);

  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.equal(grouped.totalProblems, result.problems.length);

  for (let i = 1; i < grouped.groups.length; i++) {
    assert.ok(
      grouped.groups[i - 1].firstOrdinal < grouped.groups[i].firstOrdinal,
      "parent groups must be ordered by firstOrdinal",
    );
  }

  const seenOrdinals = new Set();
  const itemIndices = new Set();
  for (const group of grouped.groups) {
    assert.ok(group.problems.length > 0, `empty parent group ${group.id}`);
    assert.equal(group.firstOrdinal, group.problems[0].ordinal);
    if (group.itemIndex !== undefined) {
      itemIndices.add(group.itemIndex);
    }
    for (const problem of group.problems) {
      assert.equal(
        seenOrdinals.has(problem.ordinal),
        false,
        `duplicate ordinal ${problem.ordinal}`,
      );
      seenOrdinals.add(problem.ordinal);
      const original = result.problems[problem.ordinal];
      assert.ok(
        original,
        `missing reader problem at ordinal ${problem.ordinal}`,
      );
      assert.deepEqual(
        {
          line: problem.line,
          field: problem.field,
          message: problem.message,
          fix: problem.fix,
        },
        original,
      );
    }
  }
  assert.equal(seenOrdinals.size, result.problems.length);
  assert.equal(grouped.affectedItems, itemIndices.size);

  const ordered = orderBeltProblemsBySourceLine(result);
  for (let i = 1; i < ordered.length; i++) {
    assert.ok(
      ordered[i - 1].line < ordered[i].line,
      "source order groups must be strictly ascending by line",
    );
  }

  const orderedProblems = [];
  for (const lineGroup of ordered) {
    const expectedOnLine = result.problems.filter(
      (problem) => problem.line === lineGroup.line,
    );
    assert.equal(lineGroup.problems.length, expectedOnLine.length);
    for (let i = 0; i < expectedOnLine.length; i++) {
      const actual = lineGroup.problems[i];
      const expected = expectedOnLine[i];
      assert.deepEqual(actual, {
        line: expected.line,
        field: expected.field,
        message: expected.message,
        fix: expected.fix,
        documentWide: expected.field === "$",
      });
      orderedProblems.push(actual);
    }
  }
  assert.equal(orderedProblems.length, result.problems.length);

  return { grouped, ordered };
}

test("diagnostic groups and source order stay aligned across kind repair, syntax error, and independent fixes", () => {
  const modes = ["local", "portable"];

  // 1. Start with two items sharing display name "shared-tools".
  //    items[0] has an unknown kind and hides its missing origin and invalid fingerprint.
  //    items[1] is a tool server with an invalid fingerprint.
  const unknownKindText = buildBelt([
    toolItem({
      kind: "unknown",
      server: "shared-tools",
      pkg: undefined,
      toolName: "tool_alpha",
      fingerprint: "sha256:bad",
      extraTools: [{ name: "tool_beta", fingerprint: VALID_FP_B }],
    }),
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/shared@1.2.3",
      toolName: "tool_alpha",
      fingerprint: "sha256:stillbad",
    }),
  ]);

  for (const mode of modes) {
    const result = readBelt(unknownKindText, mode);
    const { grouped } = assertMatchesReader(result, unknownKindText);

    assert.deepEqual(
      grouped.groups.map(({ id, kind }) => [id, kind]),
      [
        ["items[0]", "item"],
        ["items[1].tools[0]", "tool"],
      ],
    );
    assert.equal(grouped.affectedItems, 2);
    assert.equal(grouped.distinctTools, 1);

    const unknownProblem = result.problems.find(
      (p) => p.field === "items[0].kind",
    );
    assert.ok(unknownProblem);
    assert.equal(
      unknownProblem.line,
      sourceLine(unknownKindText, "- kind: unknown"),
    );
    assert.equal(unknownProblem.message, "Item kind is unknown or invalid.");
    assert.equal(unknownProblem.fix, "Use a valid skill or tool server item.");

    const nestedHidden = result.problems.some((p) =>
      p.field.startsWith("items[0].tools["),
    );
    assert.equal(nestedHidden, false);

    const secondFp = result.problems.find(
      (p) => p.field === "items[1].tools[0].fingerprint",
    );
    assert.ok(secondFp);
    assert.equal(
      secondFp.line,
      sourceLine(unknownKindText, "fingerprint: sha256:stillbad"),
    );
    assert.equal(
      secondFp.fix,
      "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    );
  }

  // 2. Repair the discriminator on items[0]: unknown -> tool.
  //    items[0] changes from "item" to identifiable "server" and reveals nested tool errors,
  //    a missing origin (portable mode only), and duplicate server name on items[1].
  const repairedKindText = buildBelt([
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: undefined,
      toolName: "tool_alpha",
      fingerprint: "sha256:bad",
      extraTools: [{ name: "tool_beta", fingerprint: VALID_FP_B }],
    }),
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/shared@1.2.3",
      toolName: "tool_alpha",
      fingerprint: "sha256:stillbad",
    }),
  ]);

  for (const mode of modes) {
    const result = readBelt(repairedKindText, mode);
    const { grouped, ordered } = assertMatchesReader(result, repairedKindText);

    assert.equal(grouped.affectedItems, 2);
    assert.equal(grouped.distinctTools, 1);

    const originProblem = result.problems.find((p) => p.field === "items[0]");
    if (mode === "portable") {
      assert.ok(
        originProblem,
        "portable mode must report missing server address",
      );
      assert.equal(
        originProblem.line,
        sourceLine(repairedKindText, "- kind: tool", 0),
      );
      assert.equal(
        originProblem.message,
        "Portable tool servers require an origin.",
      );
      assert.equal(originProblem.fix, "Add exactly one package or URL origin.");
      assert.deepEqual(
        grouped.groups.map(({ id, kind }) => [id, kind]),
        [
          ["items[0].tools[0]", "tool"],
          ["items[0]", "server"],
          ["items[1].tools[0]", "tool"],
          ["items[1]", "server"],
        ],
      );
    } else {
      assert.equal(
        originProblem,
        undefined,
        "local mode allows missing origin",
      );
      assert.deepEqual(
        grouped.groups.map(({ id, kind }) => [id, kind]),
        [
          ["items[0].tools[0]", "tool"],
          ["items[1].tools[0]", "tool"],
          ["items[1]", "server"],
        ],
      );
    }

    const firstFp = result.problems.find(
      (p) => p.field === "items[0].tools[0].fingerprint",
    );
    assert.ok(firstFp);
    assert.equal(
      firstFp.line,
      sourceLine(repairedKindText, "fingerprint: sha256:bad"),
    );

    const dupServer = result.problems.find(
      (p) => p.field === "items[1].server",
    );
    assert.ok(dupServer);
    const firstServerLine = sourceLine(
      repairedKindText,
      "server: shared-tools",
      0,
    );
    assert.equal(
      dupServer.line,
      sourceLine(repairedKindText, "server: shared-tools", 1),
    );
    assert.equal(dupServer.message, "Server name is repeated.");
    assert.equal(
      dupServer.fix,
      `Keep the first server at items[0].server (line ${firstServerLine}) and give this server a unique name.`,
    );

    // Source order places items[1].server ahead of items[1].tools[0].fingerprint even though
    // readBelt emits the duplicate server check after schema validation.
    const lineNumbers = ordered.map((group) => group.line);
    assert.ok(
      lineNumbers.indexOf(dupServer.line) <
        lineNumbers.indexOf(
          sourceLine(repairedKindText, "fingerprint: sha256:stillbad"),
        ),
      "expected source order to place duplicate server line before later tool fingerprint line",
    );
  }

  // 3. Intervening syntax error must produce a document-wide error with no partial belt.
  const syntaxErrorText = "\tformat_version: 1\n" + repairedKindText;
  for (const mode of modes) {
    const result = readBelt(syntaxErrorText, mode);
    const { grouped, ordered } = assertMatchesReader(result, syntaxErrorText);

    assert.equal(grouped.totalProblems, 1);
    assert.equal(grouped.affectedItems, 0);
    assert.equal(grouped.distinctTools, 0);
    assert.deepEqual(
      grouped.groups.map(({ id, kind }) => [id, kind]),
      [["document", "document"]],
    );
    assert.equal(ordered.length, 1);
    assert.equal(ordered[0].problems[0].documentWide, true);
    assert.equal(ordered[0].problems[0].field, "$");
  }

  // 4. Recover from syntax error and fix the missing server address independently.
  //    Local and portable modes now produce identical diagnostics.
  const fixedAddressText = buildBelt([
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/first@1.0.0",
      toolName: "tool_alpha",
      fingerprint: "sha256:bad",
      extraTools: [{ name: "tool_beta", fingerprint: VALID_FP_B }],
    }),
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/shared@1.2.3",
      toolName: "tool_alpha",
      fingerprint: "sha256:stillbad",
    }),
  ]);

  const localAfterAddress = readBelt(fixedAddressText, "local");
  const portableAfterAddress = readBelt(fixedAddressText, "portable");
  assert.deepEqual(localAfterAddress, portableAfterAddress);

  for (const mode of modes) {
    const result = mode === "local" ? localAfterAddress : portableAfterAddress;
    const { grouped } = assertMatchesReader(result, fixedAddressText);

    assert.equal(
      result.problems.some((p) => p.field === "items[0]"),
      false,
    );
    assert.deepEqual(
      grouped.groups.map(({ id, kind }) => [id, kind]),
      [
        ["items[0].tools[0]", "tool"],
        ["items[1].tools[0]", "tool"],
        ["items[1]", "server"],
      ],
    );
    assert.equal(grouped.affectedItems, 2);
    assert.equal(grouped.distinctTools, 1);
  }

  // 5. Fix one invalid fingerprint independently on items[0].tools[0].
  const fixedOneFpText = buildBelt([
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/first@1.0.0",
      toolName: "tool_alpha",
      fingerprint: VALID_FP_A,
      extraTools: [{ name: "tool_beta", fingerprint: VALID_FP_B }],
    }),
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/shared@1.2.3",
      toolName: "tool_alpha",
      fingerprint: "sha256:stillbad",
    }),
  ]);

  for (const mode of modes) {
    const result = readBelt(fixedOneFpText, mode);
    const { grouped } = assertMatchesReader(result, fixedOneFpText);

    assert.equal(
      result.problems.some((p) => p.field === "items[0].tools[0].fingerprint"),
      false,
    );
    assert.deepEqual(
      grouped.groups.map(({ id, kind }) => [id, kind]),
      [
        ["items[1].tools[0]", "tool"],
        ["items[1]", "server"],
      ],
    );
    assert.equal(grouped.affectedItems, 1);
    assert.equal(grouped.distinctTools, 1);
  }

  // 6. Final valid belt after fixing the remaining fingerprint and duplicate server name.
  const finalValidText = buildBelt([
    toolItem({
      kind: "tool",
      server: "shared-tools",
      pkg: "npm:@example/first@1.0.0",
      toolName: "tool_alpha",
      fingerprint: VALID_FP_A,
      extraTools: [{ name: "tool_beta", fingerprint: VALID_FP_B }],
    }),
    toolItem({
      kind: "tool",
      server: "other-tools",
      pkg: "npm:@example/shared@1.2.3",
      toolName: "tool_alpha",
      fingerprint: VALID_FP_B,
    }),
  ]);

  for (const mode of modes) {
    const finalResult = readBelt(finalValidText, mode);
    assert.equal(finalResult.ok, true);
    assert.equal(finalResult.belt.items.length, 2);
    assert.deepEqual(groupBeltProblemsByParent(finalResult, finalValidText), {
      ok: true,
      groups: [],
      totalProblems: 0,
      affectedItems: 0,
      distinctTools: 0,
    });
    assert.deepEqual(orderBeltProblemsBySourceLine(finalResult), []);
  }
});
