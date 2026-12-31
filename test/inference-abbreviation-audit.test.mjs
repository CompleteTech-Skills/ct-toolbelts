import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceAbbreviations } from "../packages/core/src/inference-abbreviation-audit.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, name, description, overrides = {}) => ({
  id,
  name,
  ...(description === undefined ? {} : { description }),
  kind: stated("skill"),
  sources: stated(["synthetic-set"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("compares paired abbreviation wording and separates field transitions", () => {
  const pairs = [
    {
      id: "gain",
      abbreviation: "API",
      expansion: "application programming interface",
      abbreviated: entry(
        "gain",
        "Build API client",
        "Build API client. Use this skill when building API clients.",
      ),
      expanded: entry(
        "gain",
        "Build application programming interface client",
        "Build application programming interface client. Use this skill when building application programming interface clients.",
      ),
      reference: {
        category: "software-development",
        tasks: [
          { verb: "build", object: "application programming interface client" },
        ],
        useCases: ["building application programming interface clients"],
      },
    },
    {
      id: "loss",
      abbreviation: "CSV",
      expansion: "comma separated values",
      abbreviated: entry(
        "loss",
        "Analyze CSV data",
        "Analyze CSV data. Use this skill when analyzing CSV data.",
      ),
      expanded: entry(
        "loss",
        "Analyze comma separated values data",
        "Analyze comma separated values data. Use this skill when analyzing comma separated values data.",
      ),
      reference: {
        category: "data-and-analysis",
        tasks: [{ verb: "analyze", object: "CSV data" }],
        useCases: ["analyzing CSV data"],
      },
    },
    {
      id: "miss",
      abbreviation: "QX",
      expansion: "quartz exchange",
      abbreviated: entry("miss", "Helpful QX helper", "Build QX helper."),
      expanded: entry(
        "miss",
        "Helpful quartz exchange helper",
        "Build quartz exchange helper.",
      ),
      reference: { tasks: [{ verb: "scan", object: "dependencies" }] },
    },
    {
      id: "abstain",
      abbreviation: "SLA",
      expansion: "service level agreement",
      abbreviated: entry("abstain", "SLA guide", "A guide for SLA."),
      expanded: entry(
        "abstain",
        "service level agreement guide",
        "A guide for service level agreement.",
      ),
      reference: { tasks: [{ verb: "write", object: "a guide" }] },
    },
  ];

  const before = structuredClone(pairs);
  const report = auditInferenceAbbreviations(pairs);
  assert.deepEqual(pairs, before);
  assert.equal(report.pairedEntries, 4);
  assert.equal(report.validationBasis, "supplied-pairs-and-labels-only");
  assert.deepEqual(report.tasks.newlyCorrect.ids, ["gain"]);
  assert.deepEqual(report.tasks.lostCorrect.ids, ["loss"]);
  assert.deepEqual(report.tasks.unchangedMisses.ids, ["miss"]);
  assert.deepEqual(report.tasks.abstentions.ids, ["abstain"]);
  assert.deepEqual(report.useCases.newlyCorrect.ids, ["gain"]);
  assert.deepEqual(report.useCases.lostCorrect.ids, ["loss"]);
  assert.deepEqual(report.category.newlyCorrect.ids, []);
  assert.deepEqual(report.useCases.missingReference.ids, ["miss", "abstain"]);
});

test("uses identical supplied tags, preserves stated fields, and accepts mixed case", () => {
  const report = auditInferenceAbbreviations([
    {
      id: "tagged",
      abbreviation: "API",
      expansion: "application programming interface",
      abbreviated: entry("tagged", "API helper", "A tool for API clients.", {
        sourceTags: ["software development"],
        category: stated("security"),
      }),
      expanded: entry(
        "tagged",
        "Application Programming Interface helper",
        "A tool for application programming interface clients.",
        {
          sourceTags: ["software development"],
          category: stated("security"),
        },
      ),
      reference: {
        category: "security",
        tasks: [{ verb: "build", object: "API clients" }],
      },
    },
  ]);
  assert.deepEqual(report.category.preservedStated.ids, ["tagged"]);
  assert.deepEqual(report.category.missingReference.ids, []);
  assert.deepEqual(report.tasks.abstentions.ids, ["tagged"]);
});

test("rejects pairs whose stated fields differ in presence, origin, or value", () => {
  const base = {
    id: "qa",
    abbreviation: "QA",
    expansion: "quality assurance",
    abbreviated: entry("qa", "QA helper", "Review QA reports."),
    expanded: entry(
      "qa",
      "quality assurance helper",
      "Review quality assurance reports.",
    ),
    reference: { category: "security" },
  };
  const cases = [
    {
      name: "different stated category values",
      left: { category: stated("security") },
      right: { category: stated("communication") },
    },
    {
      name: "a stated category present on one side only",
      left: { category: stated("security") },
      right: {},
    },
    {
      name: "different stated task values",
      left: { tasks: stated([{ verb: "write", object: "reports" }]) },
      right: { tasks: stated([{ verb: "review", object: "reports" }]) },
    },
    {
      name: "a stated use case present on one side only",
      left: { useCases: stated(["review reports"]) },
      right: {},
    },
    {
      name: "different origins for matching values",
      left: { category: stated("security") },
      right: { category: { value: "security", origin: "worked-out" } },
    },
  ];

  for (const item of cases) {
    assert.throws(
      () =>
        auditInferenceAbbreviations([
          {
            ...base,
            abbreviated: { ...base.abbreviated, ...item.left },
            expanded: { ...base.expanded, ...item.right },
          },
        ]),
      /share identity, labels, and stated fields/u,
      item.name,
    );
  }
});

test("rejects wording changes beyond the explicitly supplied pair", () => {
  assert.throws(
    () =>
      auditInferenceAbbreviations([
        {
          id: "changed",
          abbreviation: "API",
          expansion: "application programming interface",
          abbreviated: entry(
            "changed",
            "Build API client",
            "Build API client.",
          ),
          expanded: entry(
            "changed",
            "Build application programming interface client",
            "Create application programming interface client.",
          ),
          reference: {},
        },
      ]),
    /differ only by the supplied abbreviation and expansion/u,
  );
});

test("reports absent reference labels separately", () => {
  const report = auditInferenceAbbreviations([]);
  for (const field of [report.category, report.tasks, report.useCases]) {
    assert.equal(field.missingReference.count, 0);
    assert.equal(field.newlyCorrect.count, 0);
    assert.equal(field.lostCorrect.count, 0);
    assert.equal(field.unchangedMisses.count, 0);
    assert.equal(field.abstentions.count, 0);
  }
});

test("uses the supplied expansion for an ambiguous short form without a dictionary", () => {
  const pairs = [
    {
      id: "pt-security",
      abbreviation: "PT",
      expansion: "penetration testing",
      abbreviated: entry("pt-security", "PT checklist", "Review PT findings."),
      expanded: entry(
        "pt-security",
        "penetration testing checklist",
        "Review penetration testing findings.",
      ),
      reference: { category: "security" },
    },
    {
      id: "pt-health",
      abbreviation: "PT",
      expansion: "physical therapy",
      abbreviated: entry("pt-health", "PT schedule", "Manage PT appointments."),
      expanded: entry(
        "pt-health",
        "physical therapy schedule",
        "Manage physical therapy appointments.",
      ),
      reference: { category: "communication" },
    },
  ];
  const report = auditInferenceAbbreviations(pairs);
  assert.equal(report.pairedEntries, 2);
  assert.deepEqual(report.category.missingReference.ids, []);
  assert.deepEqual(report.tasks.missingReference.ids, [
    "pt-security",
    "pt-health",
  ]);
});

test("reports category gains and regressions beside task outcomes", () => {
  const report = auditInferenceAbbreviations([
    {
      id: "qa-gain",
      abbreviation: "QA",
      expansion: "quality assurance",
      abbreviated: entry("qa-gain", "QA checker", "Review QA reports."),
      expanded: entry(
        "qa-gain",
        "quality assurance checker",
        "Review quality assurance reports.",
      ),
      reference: { category: "testing-and-quality" },
    },
    {
      id: "crm-loss",
      abbreviation: "CRM",
      expansion: "customer relationship management",
      abbreviated: entry("crm-loss", "CRM helper", "Review CRM records."),
      expanded: entry(
        "crm-loss",
        "customer relationship management helper",
        "Review customer relationship management records.",
      ),
      reference: { category: "business-and-finance" },
    },
  ]);
  assert.deepEqual(report.category.newlyCorrect.ids, ["qa-gain"]);
  assert.deepEqual(report.category.lostCorrect.ids, ["crm-loss"]);
  assert.deepEqual(report.tasks.missingReference.ids, ["qa-gain", "crm-loss"]);
});

test("counts correctness transitions when one wording abstains", () => {
  const report = auditInferenceAbbreviations([
    {
      id: "gain-from-abstention",
      abbreviation: "GEN",
      expansion: "generate",
      abbreviated: entry("gain-from-abstention", "GEN helper", "GEN reports."),
      expanded: entry(
        "gain-from-abstention",
        "generate helper",
        "generate reports.",
      ),
      reference: { tasks: [{ verb: "generate", object: "reports" }] },
    },
    {
      id: "loss-to-abstention",
      abbreviation: "BUILD",
      expansion: "construct",
      abbreviated: entry(
        "loss-to-abstention",
        "BUILD helper",
        "BUILD reports.",
      ),
      expanded: entry(
        "loss-to-abstention",
        "construct helper",
        "construct reports.",
      ),
      reference: { tasks: [{ verb: "build", object: "reports" }] },
    },
  ]);
  assert.deepEqual(report.tasks.newlyCorrect.ids, ["gain-from-abstention"]);
  assert.deepEqual(report.tasks.lostCorrect.ids, ["loss-to-abstention"]);
  assert.deepEqual(report.tasks.abstentions.ids, [
    "gain-from-abstention",
    "loss-to-abstention",
  ]);
});

test("matches Unicode and punctuated abbreviations at token boundaries", () => {
  const pairs = [
    {
      id: "cyrillic",
      abbreviation: "ИИ",
      expansion: "искусственный интеллект",
      abbreviated: entry("cyrillic", "ИИ helper"),
      expanded: entry("cyrillic", "искусственный интеллект helper"),
      reference: {},
    },
    {
      id: "punctuated",
      abbreviation: "C++",
      expansion: "C plus plus",
      abbreviated: entry("punctuated", "C++ helper"),
      expanded: entry("punctuated", "C plus plus helper"),
      reference: {},
    },
  ];
  assert.equal(auditInferenceAbbreviations(pairs).pairedEntries, 2);
});

test("rejects case edits outside the supplied expansion", () => {
  assert.throws(
    () =>
      auditInferenceAbbreviations([
        {
          id: "case-edit",
          abbreviation: "QA",
          expansion: "quality assurance",
          abbreviated: entry("case-edit", "QA helper", "Write reports."),
          expanded: entry(
            "case-edit",
            "quality assurance helper",
            "Write Reports.",
          ),
          reference: { tasks: [{ verb: "write", object: "reports" }] },
        },
      ]),
    /differ only by the supplied abbreviation and expansion/u,
  );
});
