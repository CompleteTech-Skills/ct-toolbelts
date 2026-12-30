import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const sample = (id, name, description, expected = {}, sourceTags) => ({
  id,
  entry: {
    id: `skill:${id}`,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-set"], origin: "stated" },
    ...(sourceTags ? { sourceTags } : {}),
    private: false,
    mayBeSaved: true,
  },
  expected,
});

// All entries and labels below are invented for this evaluation.
const samples = [
  sample(
    "pdf-text",
    "PDF text converter",
    "Converts a PDF to text. Use this skill when extracting searchable text.",
    {
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
  ),
  sample(
    "dependency-audit",
    "Dependency audit",
    "Scans dependencies for known vulnerabilities. Use this skill when checking a software bill of materials.",
    {
      category: "security",
      tasks: [
        { verb: "scan", object: "dependencies for known vulnerabilities" },
      ],
      useCases: ["checking a software bill of materials"],
    },
  ),
  sample(
    "csv-summary",
    "CSV helper",
    "Summarizes sales data from a CSV file. Use when comparing monthly revenue.",
    {
      category: "data-and-analysis",
      tasks: [{ verb: "summarize", object: "sales data from a CSV file" }],
    },
  ),
  sample(
    "web-app",
    "Web application scaffold",
    "Builds a web app from a short product brief. Use this skill when starting a prototype.",
    {
      category: "software-development",
      tasks: [
        { verb: "build", object: "a web app from a short product brief" },
      ],
      useCases: ["starting a prototype"],
    },
  ),
  sample(
    "image-resize",
    "Image resize tool",
    "Resizes product images for a catalog. Use this skill when preparing web graphics.",
    {
      category: "design-and-media",
      tasks: [{ verb: "resize", object: "product images for a catalog" }],
      useCases: ["preparing web graphics"],
    },
    ["media"],
  ),
  sample(
    "email-reply",
    "Customer email assistant",
    "Drafts replies to customer questions. Use this skill when responding to a support request.",
    {
      category: "communication",
      tasks: [{ verb: "draft", object: "replies to customer questions" }],
      useCases: ["responding to a support request"],
    },
  ),
  sample(
    "terraform",
    "Cloud server provisioner",
    "Provisions cloud servers from Terraform configuration.",
    {
      category: "infrastructure",
      tasks: [
        {
          verb: "provision",
          object: "cloud servers from Terraform configuration",
        },
      ],
    },
  ),
  sample(
    "paper-finder",
    "Research paper search",
    "Finds papers about accessible interface design. Use this skill when gathering sources for a literature review.",
    {
      category: "research-and-search",
      tasks: [
        { verb: "find", object: "papers about accessible interface design" },
      ],
      useCases: ["gathering sources for a literature review"],
    },
  ),
  sample(
    "release-notes",
    "Release notes writer",
    "Drafts release notes for a software build.",
    {
      category: "writing-and-content",
      tasks: [{ verb: "draft", object: "release notes for a software build" }],
    },
  ),
  sample(
    "invoice-check",
    "Invoice checker",
    "Checks invoice totals and flags arithmetic errors. Use this skill when reviewing expense reports.",
    {
      category: "business-and-finance",
      tasks: [{ verb: "check", object: "invoice totals" }],
      useCases: ["reviewing expense reports"],
    },
  ),
  sample(
    "ambiguous-test",
    "Cloud test dashboard",
    "Tests server deployments and reports service quality.",
    {
      category: "testing-and-quality",
    },
  ),
  sample(
    "tags-only",
    "A small helper",
    "A compact utility for everyday work.",
    {
      category: "security",
    },
    ["security tools"],
  ),
  sample("name-only", "Calendar scheduler", undefined, {
    category: "communication",
  }),
  sample(
    "negated-use",
    "Payment approval helper",
    "Never use this skill when approving payments.",
    {
      category: "business-and-finance",
      useCases: [],
    },
  ),
  sample(
    "negated-plus-positive",
    "File review assistant",
    "Do not use this skill when deleting records. Use this skill when checking an archive for duplicates.",
    {
      category: "documents-and-files",
      useCases: ["checking an archive for duplicates"],
    },
  ),
  sample("insufficient", "Helpful skill", undefined),
  sample("insufficient-description", "General assistant", "Helps with tasks.", {
    category: "other",
    tasks: [],
    useCases: [],
  }),
  sample(
    "multi-category",
    "Secure code testing",
    "Tests application code and audits permissions for exposed credentials.",
    {
      category: "security",
    },
  ),
];

const labelledExamples = samples.map(({ entry, expected }) => ({
  entry,
  ...expected,
}));

test("synthetic hand-labelled evaluation reproduces the research note counts", () => {
  assert.deepEqual(measureInference(labelledExamples), {
    category: { correct: 12, wrong: 5, leftEmpty: 0, unlabelled: 1 },
    tasks: { correct: 8, wrong: 0, leftEmpty: 3, unlabelled: 7 },
    useCases: { correct: 8, wrong: 0, leftEmpty: 2, unlabelled: 8 },
  });
});

test("inference preserves values that a listing states", () => {
  const entry = {
    ...samples[0].entry,
    category: { value: "security", origin: "stated" },
    tasks: {
      value: [{ verb: "write", object: "a hand-labelled report" }],
      origin: "stated",
    },
    useCases: { value: ["a stated synthetic scenario"], origin: "stated" },
  };
  assert.deepEqual(inferFields(entry), entry);
});

test("ambiguous category signals fall back to other", () => {
  const entry = samples.find(({ id }) => id === "ambiguous-test").entry;

  assert.deepEqual(inferFields(entry).category, {
    value: "other",
    origin: "worked-out",
  });
});
