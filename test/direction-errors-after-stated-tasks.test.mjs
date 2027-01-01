import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceSourceCorrections } from "../packages/core/src/inference-source-correction-audit.ts";
import { reviewInferenceTaskDirection } from "../packages/core/src/inference-task-direction-review.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });
const entry = (id, name, description, overrides = {}) => ({
  id,
  name,
  ...(description === undefined ? {} : { description }),
  kind: stated("skill"),
  sources: stated(["hand-labelled-synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const pdfToText = task("convert", "PDF to text");
const textToPdf = task("convert", "text to PDF");

test("direction review and later source labels tell the same synthetic story", () => {
  const initialPairs = [
    {
      pairId: "opposite-conversions",
      left: {
        entry: entry(
          "listing:pdf-text",
          "PDF text helper",
          "Convert PDF to text.",
        ),
        expected: pdfToText,
      },
      right: {
        entry: entry(
          "listing:text-pdf",
          "Text PDF helper",
          "Convert text to PDF.",
        ),
        expected: textToPdf,
      },
    },
    {
      pairId: "ambiguous-description",
      left: {
        entry: entry(
          "listing:ambiguous",
          "PDF and text helper",
          "Handles PDF and text conversions.",
        ),
        expected: pdfToText,
      },
      right: {
        entry: entry(
          "listing:reverse-label",
          "Text PDF helper",
          "Convert text to PDF.",
        ),
        expected: textToPdf,
      },
    },
    {
      pairId: "task-already-stated",
      left: {
        entry: entry(
          "listing:stated",
          "Stated PDF helper",
          "Convert text to PDF.",
          {
            tasks: stated([pdfToText]),
          },
        ),
        expected: pdfToText,
      },
      right: {
        entry: entry(
          "listing:stated-pair",
          "PDF text helper",
          "Convert PDF to text.",
        ),
        expected: textToPdf,
      },
    },
  ];

  const initialEntries = initialPairs.flatMap(({ left, right }) => [
    left.entry,
    right.entry,
  ]);
  const inferredEntries = initialEntries.map((item) => inferFields(item));
  const inferredStated = inferredEntries.find(
    (item) => item.id === "listing:stated",
  );
  assert.deepEqual(inferredStated.tasks, stated([pdfToText]));

  const direction = reviewInferenceTaskDirection(initialPairs);
  assert.deepEqual(direction.totals, {
    correct: 3,
    reversed: 1,
    other: 0,
    abstention: 1,
    sourceStated: 1,
    missingLabel: 0,
  });
  assert.equal(direction.pairs.total, 3);
  assert.equal(direction.pairs.comparable, 2);

  const afterById = new Map([
    ["listing:pdf-text", stated([pdfToText])],
    ["listing:text-pdf", stated([textToPdf])],
    ["listing:ambiguous", stated([pdfToText])],
    ["listing:reverse-label", stated([textToPdf])],
    ["listing:stated", stated([pdfToText])],
    ["listing:stated-pair", stated([textToPdf])],
  ]);
  const correctionPairs = initialEntries.map((before) => ({
    before,
    after: entry(before.id, before.name, before.description, {
      ...(before.tasks ? { tasks: before.tasks } : {}),
      tasks: afterById.get(before.id),
    }),
  }));
  const corrections = auditInferenceSourceCorrections(correctionPairs);

  assert.equal(corrections.pairedListings, 6);
  assert.equal(corrections.evaluatedListings, 6);
  assert.deepEqual(corrections.fields.tasks.agreements, {
    count: 3,
    listingIds: [
      "listing:pdf-text",
      "listing:text-pdf",
      "listing:reverse-label",
    ],
  });
  assert.deepEqual(corrections.fields.tasks.disagreements, {
    count: 1,
    listingIds: ["listing:stated-pair"],
  });
  assert.deepEqual(corrections.fields.tasks.abstentions, {
    count: 1,
    listingIds: ["listing:ambiguous"],
  });
  assert.deepEqual(corrections.fields.tasks.previouslyStated, {
    count: 1,
    listingIds: ["listing:stated"],
  });

  // Direction outcomes count five label-eligible sides (one stated side excluded);
  // source-correction outcomes count five newly labelled, same-identity tasks.
  assert.equal(
    direction.totals.correct +
      direction.totals.reversed +
      direction.totals.abstention,
    5,
  );
  assert.equal(
    corrections.fields.tasks.agreements.count +
      corrections.fields.tasks.disagreements.count +
      corrections.fields.tasks.abstentions.count,
    5,
  );
});

test("separates changed identity and absent later labels from both denominators", () => {
  const initialPairs = [
    {
      pairId: "changed-identity",
      left: {
        entry: entry("listing:old", "PDF text helper", "Convert PDF to text."),
        expected: pdfToText,
      },
      right: {
        entry: entry(
          "listing:partner",
          "Text PDF helper",
          "Convert text to PDF.",
        ),
        expected: textToPdf,
      },
    },
    {
      pairId: "no-later-label",
      left: {
        entry: entry(
          "listing:unlabelled",
          "Text PDF helper",
          "Convert text to PDF.",
        ),
        expected: textToPdf,
      },
      right: {
        entry: entry(
          "listing:unlabelled-partner",
          "PDF text helper",
          "Convert PDF to text.",
        ),
      },
    },
  ];
  const direction = reviewInferenceTaskDirection(initialPairs);
  assert.equal(direction.totals.missingLabel, 1);
  assert.equal(direction.pairs.comparable, 1);

  const corrections = auditInferenceSourceCorrections([
    {
      before: initialPairs[0].left.entry,
      after: entry("listing:new", "PDF text helper", "Convert PDF to text.", {
        tasks: stated([pdfToText]),
      }),
    },
    {
      before: initialPairs[0].right.entry,
      after: entry(
        "listing:partner",
        "Text PDF helper",
        "Convert text to PDF.",
        {
          tasks: stated([textToPdf]),
        },
      ),
    },
    {
      before: initialPairs[1].left.entry,
      after: entry(
        "listing:unlabelled",
        "Text PDF helper",
        "Convert text to PDF.",
      ),
    },
    {
      before: initialPairs[1].right.entry,
      after: entry(
        "listing:unlabelled-partner",
        "PDF text helper",
        "Convert PDF to text.",
        {
          tasks: stated([pdfToText]),
        },
      ),
    },
  ]);

  assert.equal(corrections.pairedListings, 4);
  assert.equal(corrections.evaluatedListings, 3);
  assert.deepEqual(corrections.excludedIdentityChanges, [
    {
      beforeId: "listing:old",
      afterId: "listing:new",
      reason: "identity-changed",
    },
  ]);
  assert.deepEqual(corrections.fields.tasks.agreements, {
    count: 2,
    listingIds: ["listing:partner", "listing:unlabelled-partner"],
  });
  assert.deepEqual(corrections.fields.tasks.lackingEvidence, {
    count: 1,
    listingIds: ["listing:unlabelled"],
  });
});
