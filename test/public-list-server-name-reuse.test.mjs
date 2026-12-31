import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  analyzePublicListServerNameReuse,
  comparePublicListServerNameReuse,
} from "../packages/core/src/public-list-server-name-reuse.ts";

const fp = (letter) => `sha256:${letter.repeat(64)}`;

function beltFile(name, items, version = "1.0.0") {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version,
      license: "CC-BY-4.0",
      items,
    }),
  };
}

function toolServer(server, address, tools) {
  return { kind: "tool", server, ...address, tools };
}

function skillItem(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0".repeat(40),
  };
}

function buildOk(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.list;
}

test("package upgrades report origin disagreement for shared tools with files and belt versions", () => {
  const list = buildOk([
    beltFile(
      "alpha",
      [
        toolServer("docs", { package: "npm:@acme/docs@1.0.0" }, [
          { name: "search", fingerprint: fp("a") },
        ]),
      ],
      "1.2.0",
    ),
    beltFile(
      "beta",
      [
        toolServer("docs", { package: "npm:@acme/docs@2.0.0" }, [
          { name: "search", fingerprint: fp("b") },
        ]),
      ],
      "3.0.0",
    ),
  ]);

  const report = analyzePublicListServerNameReuse(list);
  assert.equal(report.listVersion, 1);
  assert.equal(report.beltCount, 2);
  assert.equal(report.serverCount, 1);
  assert.deepEqual(report.disjointServerReuses, []);

  assert.equal(report.servers[0].server, "docs");
  assert.equal(report.servers[0].hasOriginDisagreement, true);
  assert.equal(report.servers[0].hasSharedToolAcrossOrigins, true);
  assert.deepEqual(report.servers[0].sharedToolNames, ["search"]);
  assert.deepEqual(report.servers[0].disjointToolNames, []);
  assert.deepEqual(report.servers[0].distinctOriginKeys, [
    "package:npm:@acme/docs@1.0.0",
    "package:npm:@acme/docs@2.0.0",
  ]);

  assert.equal(report.differences.length, 1);
  const diff = report.differences[0];
  assert.equal(diff.kind, "origin_disagreement");
  assert.equal(diff.server, "docs");
  assert.equal(diff.toolName, "search");
  assert.equal(diff.fingerprintsMatch, false);
  assert.deepEqual(diff.distinctOrigins, [
    "package:npm:@acme/docs@1.0.0",
    "package:npm:@acme/docs@2.0.0",
  ]);
  assert.deepEqual(diff.distinctFingerprints, [fp("a"), fp("b")]);
  assert.deepEqual(diff.participants, [
    {
      file: "belts/alpha.yaml",
      beltName: "alpha",
      beltVersion: "1.2.0",
      origin: { kind: "package", value: "npm:@acme/docs@1.0.0" },
      originKey: "package:npm:@acme/docs@1.0.0",
      fingerprint: fp("a"),
    },
    {
      file: "belts/beta.yaml",
      beltName: "beta",
      beltVersion: "3.0.0",
      origin: { kind: "package", value: "npm:@acme/docs@2.0.0" },
      originKey: "package:npm:@acme/docs@2.0.0",
      fingerprint: fp("b"),
    },
  ]);
});

test("identical URLs with matching fingerprints produce no conflict, while differing fingerprints report conflict", () => {
  const matching = buildOk([
    beltFile(
      "one",
      [
        toolServer("shared-url", { url: "https://example.test/mcp" }, [
          { name: "lookup", fingerprint: fp("a") },
        ]),
      ],
      "1.0.0",
    ),
    beltFile(
      "two",
      [
        toolServer("shared-url", { url: "https://example.test/mcp" }, [
          { name: "lookup", fingerprint: fp("a") },
        ]),
      ],
      "2.0.0",
    ),
  ]);

  const cleanReport = analyzePublicListServerNameReuse(matching);
  assert.deepEqual(cleanReport.differences, []);
  assert.deepEqual(cleanReport.disjointServerReuses, []);
  assert.equal(cleanReport.servers[0].origins.length, 1);
  assert.equal(
    cleanReport.servers[0].origins[0].tools[0].hasFingerprintConflict,
    false,
  );
  assert.equal(
    cleanReport.servers[0].origins[0].tools[0].occurrences.length,
    2,
  );

  const conflicting = buildOk([
    beltFile(
      "one",
      [
        toolServer("shared-url", { url: "https://example.test/mcp" }, [
          { name: "lookup", fingerprint: fp("a") },
        ]),
      ],
      "1.0.0",
    ),
    beltFile(
      "two",
      [
        toolServer("shared-url", { url: "https://example.test/mcp" }, [
          { name: "lookup", fingerprint: fp("c") },
        ]),
      ],
      "2.0.0",
    ),
  ]);

  const conflictReport = analyzePublicListServerNameReuse(conflicting);
  assert.equal(conflictReport.differences.length, 1);
  assert.deepEqual(conflictReport.differences[0], {
    key: JSON.stringify([
      "fingerprint_disagreement",
      "shared-url",
      "url:https://example.test/mcp",
      "lookup",
    ]),
    kind: "fingerprint_disagreement",
    server: "shared-url",
    toolName: "lookup",
    origin: { kind: "url", value: "https://example.test/mcp" },
    originKey: "url:https://example.test/mcp",
    distinctOrigins: ["url:https://example.test/mcp"],
    distinctFingerprints: [fp("a"), fp("c")],
    fingerprintsMatch: false,
    participants: [
      {
        file: "belts/one.yaml",
        beltName: "one",
        beltVersion: "1.0.0",
        origin: { kind: "url", value: "https://example.test/mcp" },
        originKey: "url:https://example.test/mcp",
        fingerprint: fp("a"),
      },
      {
        file: "belts/two.yaml",
        beltName: "two",
        beltVersion: "2.0.0",
        origin: { kind: "url", value: "https://example.test/mcp" },
        originKey: "url:https://example.test/mcp",
        fingerprint: fp("c"),
      },
    ],
  });
});

test("independent tools with reused server name are kept in disjointServerReuses, separate from conflicts", () => {
  const list = buildOk([
    beltFile(
      "format-belt",
      [
        toolServer("helper", { package: "npm:@org-a/helper@1.0.0" }, [
          { name: "format", fingerprint: fp("a") },
        ]),
      ],
      "1.0.0",
    ),
    beltFile(
      "lint-belt",
      [
        toolServer("helper", { package: "npm:@org-b/helper@1.0.0" }, [
          { name: "lint", fingerprint: fp("b") },
        ]),
      ],
      "1.1.0",
    ),
  ]);

  const report = analyzePublicListServerNameReuse(list);
  assert.deepEqual(report.differences, []);
  assert.equal(report.servers[0].hasOriginDisagreement, true);
  assert.equal(report.servers[0].hasSharedToolAcrossOrigins, false);
  assert.deepEqual(report.servers[0].sharedToolNames, []);
  assert.deepEqual(report.servers[0].disjointToolNames, ["format", "lint"]);
  assert.deepEqual(report.disjointServerReuses, [
    {
      server: "helper",
      origins: [
        {
          origin: { kind: "package", value: "npm:@org-a/helper@1.0.0" },
          originKey: "package:npm:@org-a/helper@1.0.0",
          toolNames: ["format"],
          belts: [
            {
              file: "belts/format-belt.yaml",
              beltName: "format-belt",
              beltVersion: "1.0.0",
            },
          ],
        },
        {
          origin: { kind: "package", value: "npm:@org-b/helper@1.0.0" },
          originKey: "package:npm:@org-b/helper@1.0.0",
          toolNames: ["lint"],
          belts: [
            {
              file: "belts/lint-belt.yaml",
              beltName: "lint-belt",
              beltVersion: "1.1.0",
            },
          ],
        },
      ],
    },
  ]);
});

test("mixed shared and disjoint tools under one server report only shared tool as conflict", () => {
  const list = buildOk([
    beltFile("first", [
      toolServer("suite", { url: "https://one.example.test/mcp" }, [
        { name: "common", fingerprint: fp("a") },
        { name: "only_first", fingerprint: fp("b") },
      ]),
    ]),
    beltFile("second", [
      toolServer("suite", { url: "https://two.example.test/mcp" }, [
        { name: "common", fingerprint: fp("a") },
        { name: "only_second", fingerprint: fp("c") },
      ]),
    ]),
  ]);

  const report = analyzePublicListServerNameReuse(list);
  assert.deepEqual(report.disjointServerReuses, []);
  assert.deepEqual(report.servers[0].sharedToolNames, ["common"]);
  assert.deepEqual(report.servers[0].disjointToolNames, [
    "only_first",
    "only_second",
  ]);
  assert.equal(report.differences.length, 1);
  assert.equal(report.differences[0].kind, "origin_disagreement");
  assert.equal(report.differences[0].toolName, "common");
  assert.equal(report.differences[0].fingerprintsMatch, true);
});

test("reordered belt files and manually reordered list entries produce identical reports", () => {
  const a = beltFile(
    "alpha",
    [
      skillItem("sample"),
      toolServer("shared", { url: "https://example.test/mcp" }, [
        { name: "z_tool", fingerprint: fp("a") },
        { name: "a_tool", fingerprint: fp("b") },
      ]),
    ],
    "1.0.0",
  );
  const b = beltFile(
    "bravo",
    [
      toolServer("shared", { url: "https://example.test/mcp" }, [
        { name: "a_tool", fingerprint: fp("c") },
      ]),
      toolServer("other", { package: "npm:@example/other@1.0.0" }, [
        { name: "ping", fingerprint: fp("d") },
      ]),
    ],
    "2.0.0",
  );
  const c = beltFile("charlie", [
    toolServer("shared", { package: "npm:@example/shared@1.0.0" }, [
      { name: "z_tool", fingerprint: fp("a") },
    ]),
  ]);

  const forwardList = buildOk([a, b, c]);
  const reverseList = buildOk([c, b, a]);
  const manualReorder = {
    list_version: 1,
    belts: [forwardList.belts[2], forwardList.belts[0], forwardList.belts[1]],
  };

  const forwardReport = analyzePublicListServerNameReuse(forwardList);
  const reverseReport = analyzePublicListServerNameReuse(reverseList);
  const manualReport = analyzePublicListServerNameReuse(manualReorder);

  assert.deepEqual(forwardReport, reverseReport);
  assert.deepEqual(forwardReport, manualReport);
});

test("compares two lists to identify introduced, resolved, changed, and unchanged differences", () => {
  const keptConflictA = beltFile("kept-a", [
    toolServer("kept", { url: "https://kept.example.test/mcp" }, [
      { name: "run", fingerprint: fp("a") },
    ]),
  ]);
  const keptConflictB = beltFile("kept-b", [
    toolServer("kept", { url: "https://kept.example.test/mcp" }, [
      { name: "run", fingerprint: fp("b") },
    ]),
  ]);
  const removedConflictA = beltFile("old-a", [
    toolServer("old", { package: "npm:@acme/old@1.0.0" }, [
      { name: "query", fingerprint: fp("c") },
    ]),
  ]);
  const removedConflictB = beltFile("old-b", [
    toolServer("old", { package: "npm:@acme/old@2.0.0" }, [
      { name: "query", fingerprint: fp("d") },
    ]),
  ]);
  const growingA = beltFile("grow-a", [
    toolServer("grow", { url: "https://grow.example.test/mcp" }, [
      { name: "fetch", fingerprint: fp("e") },
    ]),
  ]);
  const growingB = beltFile("grow-b", [
    toolServer("grow", { url: "https://grow.example.test/mcp" }, [
      { name: "fetch", fingerprint: fp("f") },
    ]),
  ]);
  const growingC = beltFile("grow-c", [
    toolServer("grow", { url: "https://grow.example.test/mcp" }, [
      { name: "fetch", fingerprint: fp("0") },
    ]),
  ]);
  const newConflictA = beltFile("new-a", [
    toolServer("fresh", { package: "npm:@acme/fresh@1.0.0" }, [
      { name: "build", fingerprint: fp("1") },
    ]),
  ]);
  const newConflictB = beltFile("new-b", [
    toolServer("fresh", { package: "npm:@acme/fresh@2.0.0" }, [
      { name: "build", fingerprint: fp("2") },
    ]),
  ]);

  const previous = buildOk([
    keptConflictA,
    keptConflictB,
    removedConflictA,
    removedConflictB,
    growingA,
    growingB,
  ]);
  // Removing the last conflicting occurrence (removedConflictB) resolves `old`.
  const next = buildOk([
    keptConflictA,
    keptConflictB,
    removedConflictA,
    growingA,
    growingB,
    growingC,
    newConflictA,
    newConflictB,
  ]);

  const diff = comparePublicListServerNameReuse(previous, next);
  assert.deepEqual(
    diff.introduced.map((d) => [d.kind, d.server, d.toolName]),
    [["origin_disagreement", "fresh", "build"]],
  );
  assert.deepEqual(
    diff.resolved.map((d) => [d.kind, d.server, d.toolName]),
    [["origin_disagreement", "old", "query"]],
  );
  assert.deepEqual(
    diff.changed.map((d) => [d.kind, d.server, d.toolName]),
    [["fingerprint_disagreement", "grow", "fetch"]],
  );
  assert.equal(diff.changed[0].previous.participants.length, 2);
  assert.equal(diff.changed[0].next.participants.length, 3);
  assert.deepEqual(
    diff.unchanged.map((d) => [d.kind, d.server, d.toolName]),
    [["fingerprint_disagreement", "kept", "run"]],
  );
});

test("rejects malformed inputs without side effects", () => {
  assert.throws(() => analyzePublicListServerNameReuse(null), TypeError);
  assert.throws(
    () => analyzePublicListServerNameReuse({ list_version: 2, belts: [] }),
    TypeError,
  );
  assert.throws(
    () => analyzePublicListServerNameReuse({ ok: false, problems: [] }),
    TypeError,
  );
  assert.throws(
    () =>
      analyzePublicListServerNameReuse({
        list_version: 1,
        belts: [
          {
            file: "belts/bad.yaml",
            sha256: "a".repeat(64),
            belt: {
              format_version: 1,
              name: "bad",
              version: "1.0.0",
              items: [
                {
                  kind: "tool",
                  server: "both",
                  package: "npm:@acme/both@1.0.0",
                  url: "https://example.test/mcp",
                  tools: [{ name: "t", fingerprint: fp("a") }],
                },
              ],
            },
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      analyzePublicListServerNameReuse({
        list_version: 1,
        belts: [
          {
            file: "belts/dup.yaml",
            sha256: "a".repeat(64),
            belt: {
              format_version: 1,
              name: "dup",
              version: "1.0.0",
              items: [],
            },
          },
          {
            file: "belts/dup.yaml",
            sha256: "a".repeat(64),
            belt: {
              format_version: 1,
              name: "dup",
              version: "1.0.0",
              items: [],
            },
          },
        ],
      }),
    TypeError,
  );
});

test("empty list produces empty deterministic report", () => {
  const empty = buildOk([]);
  assert.deepEqual(analyzePublicListServerNameReuse(empty), {
    listVersion: 1,
    beltCount: 0,
    serverCount: 0,
    servers: [],
    differences: [],
    disjointServerReuses: [],
  });
});
