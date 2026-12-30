import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

const settingNames = ["one-time", "one-time-plus-updates", "never-ask"];

function evidence(setting, itemId, approvedVersion, operations = ["load"]) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:decision-matrix",
    setting,
    operations,
    itemId,
    approvedVersion,
  };
}

function beltText(tools) {
  return JSON.stringify({
    format_version: 1,
    name: "decision-matrix",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "lookup", fingerprint: tools.alphaLookup }],
      },
      {
        kind: "tool",
        server: "beta",
        package: "npm:@example/beta@1.0.0",
        tools: [
          { name: "lookup", fingerprint: tools.betaLookup },
          { name: "summarize", fingerprint: tools.betaSummarize },
        ],
      },
    ],
  });
}

function readValidBelt(text) {
  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function decisions(belt, facts, setting, operation = "load", fallbackEvidence) {
  return decideNamedTools({
    belt,
    operation,
    scope: "belt",
    scopeId: "belt:decision-matrix",
    setting,
    ...(fallbackEvidence === undefined ? {} : { evidence: fallbackEvidence }),
    toolFacts: facts,
  });
}

test("parsed fingerprints isolate named-tool approval changes across servers and settings", async () => {
  const definitions = {
    alphaLookup: {
      name: "lookup",
      description: "Find a record by its key.",
      inputSchema: { type: "object", properties: { key: { type: "string" } } },
    },
    betaLookup: {
      name: "lookup",
      description: "Find a record in the beta catalog.",
      inputSchema: { type: "object", properties: { key: { type: "string" } } },
    },
    betaSummarize: {
      name: "summarize",
      description: "Summarize a record.",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
    },
  };
  const reorderedAlphaLookup = {
    inputSchema: { properties: { key: { type: "string" } }, type: "object" },
    description: "Find a record by its key.",
    name: "lookup",
  };
  const definitionsSnapshot = structuredClone(definitions);
  const reorderedDefinitionSnapshot = structuredClone(reorderedAlphaLookup);
  const fingerprints = {
    alphaLookup: await toolFingerprint(definitions.alphaLookup),
    reorderedAlphaLookup: await toolFingerprint(reorderedAlphaLookup),
    editedAlphaLookup: await toolFingerprint({
      ...definitions.alphaLookup,
      description: "Find a record by its key and include its status.",
    }),
    betaLookup: await toolFingerprint(definitions.betaLookup),
    betaSummarize: await toolFingerprint(definitions.betaSummarize),
  };

  assert.equal(fingerprints.alphaLookup, fingerprints.reorderedAlphaLookup);
  assert.notEqual(fingerprints.alphaLookup, fingerprints.editedAlphaLookup);

  const originalText = beltText(fingerprints);
  const editedText = beltText({
    ...fingerprints,
    alphaLookup: fingerprints.editedAlphaLookup,
  });
  const originalRead = readValidBelt(originalText);
  const editedRead = readValidBelt(editedText);
  const originalSnapshot = structuredClone(originalRead);
  const editedSnapshot = structuredClone(editedRead);
  const facts = [
    { server: "alpha", name: "lookup", isNewItem: false, scan: "passed" },
    { server: "beta", name: "lookup", isNewItem: false, scan: "passed" },
    { server: "beta", name: "summarize", isNewItem: false, scan: "passed" },
  ];
  const factsSnapshot = structuredClone(facts);
  const originalFingerprints = structuredClone(fingerprints);

  for (const setting of settingNames) {
    const perToolFacts = facts.map((fact) => {
      const itemId = `${fact.server}/${fact.name}`;
      const oldVersion =
        itemId === "alpha/lookup"
          ? fingerprints.alphaLookup
          : itemId === "beta/lookup"
            ? fingerprints.betaLookup
            : fingerprints.betaSummarize;
      return {
        ...fact,
        evidence: evidence(setting, itemId, oldVersion),
      };
    });
    const perToolFactsSnapshot = structuredClone(perToolFacts);
    const result = decisions(editedRead.belt, perToolFacts, setting);
    assert.deepEqual(
      result.map(({ itemId, outcome, requiresHumanApproval }) => ({
        itemId,
        outcome,
        requiresHumanApproval,
      })),
      [
        {
          itemId: "alpha/lookup",
          outcome:
            setting === "one-time" ? "approval-required" : "soft-warning",
          requiresHumanApproval: setting === "one-time",
        },
        {
          itemId: "beta/lookup",
          outcome: "allowed",
          requiresHumanApproval: false,
        },
        {
          itemId: "beta/summarize",
          outcome: "allowed",
          requiresHumanApproval: false,
        },
      ],
      setting,
    );
    assert.deepEqual(perToolFacts, perToolFactsSnapshot);
  }

  const mismatchedOperation = decisions(
    originalRead.belt,
    [
      {
        ...facts[0],
        evidence: evidence(
          "one-time",
          "alpha/lookup",
          fingerprints.alphaLookup,
          ["download"],
        ),
      },
    ],
    "one-time",
  );
  assert.equal(mismatchedOperation[0].outcome, "approval-required");
  assert.equal(mismatchedOperation[0].requiresHumanApproval, true);

  const missingFacts = decisions(editedRead.belt, [], "never-ask");
  assert.equal(missingFacts.length, 3);
  assert.ok(missingFacts.every((entry) => entry.outcome === "unverified"));
  assert.ok(missingFacts.every((entry) => entry.requiresHumanApproval));

  assert.deepEqual(originalRead, originalSnapshot);
  assert.deepEqual(editedRead, editedSnapshot);
  assert.deepEqual(facts, factsSnapshot);
  assert.deepEqual(definitions, definitionsSnapshot);
  assert.deepEqual(reorderedAlphaLookup, reorderedDefinitionSnapshot);
  assert.deepEqual(fingerprints, originalFingerprints);
  assert.equal(originalText, beltText(originalFingerprints));
});
