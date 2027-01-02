import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const CLIPPED_EXAMPLE_CUTS = [
  "beforeFence",
  "insideExample",
  "afterClosingFence",
  "afterCapability",
] as const;
export type ClippedExampleCut = (typeof CLIPPED_EXAMPLE_CUTS)[number];
export type ClippedExampleFixture = {
  id: string;
  scenario:
    | "inline"
    | "fenced"
    | "exampleOnly"
    | "reversedOrder"
    | "unlabelled"
    | "stated";
  full: IndexEntry;
  cuts: Record<ClippedExampleCut, string>;
  expectedTasks?: Task[];
};
export type ClippedExampleCutReport = {
  pairs: number;
  statedPairs: number;
  statedPreserved: number;
  accuracy: {
    labelled: number;
    unlabelled: number;
    correct: number;
    wrong: number;
    abstained: number;
  };
  newlyIncorrectTasks: string[];
  lostCorrectTasks: string[];
  abstentions: string[];
};
export type ClippedCodeExampleReport = {
  validationBasis: "synthetic-paired-diagnostic";
  realAccuracyClaimed: false;
  scenarios: {
    inline: { labelled: number };
    fenced: { labelled: number };
    exampleOnly: { labelled: number };
    reversedOrder: { labelled: number };
    unlabelled: number;
  };
  stated: { pairs: number; broken: string[] };
  cuts: Record<ClippedExampleCut, ClippedExampleCutReport>;
};

const taskKey = (task: Task): string =>
  `${task.verb.toLowerCase()}\u0000${task.object.toLowerCase()}`;
const sameTasks = (left: readonly Task[], right: readonly Task[]): boolean => {
  const a = left.map(taskKey).sort();
  const b = right.map(taskKey).sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
};

function emptyCut(): ClippedExampleCutReport {
  return {
    pairs: 0,
    statedPairs: 0,
    statedPreserved: 0,
    accuracy: {
      labelled: 0,
      unlabelled: 0,
      correct: 0,
      wrong: 0,
      abstained: 0,
    },
    newlyIncorrectTasks: [],
    lostCorrectTasks: [],
    abstentions: [],
  };
}

function outcome(
  actual: readonly Task[],
  expected: readonly Task[],
): "correct" | "wrong" | "abstained" {
  if (actual.length === 0) return "abstained";
  return sameTasks(actual, expected) ? "correct" : "wrong";
}

/** Compares full descriptions with cuts at meaningful code-example boundaries. */
export function measureClippedCodeExamples(
  fixtures: readonly ClippedExampleFixture[],
): ClippedCodeExampleReport {
  const cuts: Record<ClippedExampleCut, ClippedExampleCutReport> = {
    beforeFence: emptyCut(),
    insideExample: emptyCut(),
    afterClosingFence: emptyCut(),
    afterCapability: emptyCut(),
  };
  const scenarios = {
    inline: { labelled: 0 },
    fenced: { labelled: 0 },
    exampleOnly: { labelled: 0 },
    reversedOrder: { labelled: 0 },
    unlabelled: 0,
  };
  const stated = { pairs: 0, broken: [] as string[] };
  const seen = new Set<string>();

  for (const fixture of fixtures) {
    if (!fixture.id.trim() || seen.has(fixture.id))
      throw new TypeError(`invalid or duplicate fixture id: ${fixture.id}`);
    seen.add(fixture.id);
    if (fixture.full.id !== fixture.id)
      throw new TypeError(`fixture entry id mismatch: ${fixture.id}`);
    const fullResult = inferFields(structuredClone(fixture.full));
    const fullTasks = fullResult.tasks?.value ?? [];
    const isStated = fixture.full.tasks?.origin === "stated";
    if (isStated) stated.pairs++;
    if (fixture.expectedTasks === undefined && !isStated)
      scenarios.unlabelled++;
    else if (
      fixture.expectedTasks !== undefined &&
      !isStated &&
      fixture.scenario !== "unlabelled" &&
      fixture.scenario !== "stated"
    ) {
      scenarios[fixture.scenario].labelled++;
    }

    for (const cutName of CLIPPED_EXAMPLE_CUTS) {
      const cutReport = cuts[cutName];
      cutReport.pairs++;
      const clippedEntry = {
        ...fixture.full,
        description: fixture.cuts[cutName],
      };
      const clippedResult = inferFields(structuredClone(clippedEntry));
      const clippedTasks = clippedResult.tasks?.value ?? [];
      if (isStated) {
        cutReport.statedPairs++;
        const preserved =
          clippedResult.tasks?.origin === "stated" &&
          sameTasks(clippedTasks, fixture.full.tasks!.value);
        if (preserved) cutReport.statedPreserved++;
        else stated.broken.push(`${fixture.id}:${cutName}`);
        continue;
      }
      if (fixture.expectedTasks === undefined) {
        cutReport.accuracy.unlabelled++;
        continue;
      }
      cutReport.accuracy.labelled++;
      const fullOutcome = outcome(fullTasks, fixture.expectedTasks);
      const clippedOutcome = outcome(clippedTasks, fixture.expectedTasks);
      cutReport.accuracy[clippedOutcome]++;
      const fullKeys = new Set(fullTasks.map(taskKey));
      const clippedKeys = new Set(clippedTasks.map(taskKey));
      const expectedKeys = new Set(fixture.expectedTasks.map(taskKey));
      if (clippedOutcome === "wrong" && fullOutcome !== "wrong") {
        for (const task of clippedTasks) {
          if (!fullKeys.has(taskKey(task)) && !expectedKeys.has(taskKey(task)))
            cutReport.newlyIncorrectTasks.push(fixture.id);
        }
      }
      if (fullOutcome === "correct" && clippedOutcome !== "correct")
        cutReport.lostCorrectTasks.push(fixture.id);
      if (clippedOutcome === "abstained")
        cutReport.abstentions.push(fixture.id);
    }
  }
  return {
    validationBasis: "synthetic-paired-diagnostic",
    realAccuracyClaimed: false,
    scenarios,
    stated,
    cuts,
  };
}

function entry(
  id: string,
  description: string,
  overrides: Partial<IndexEntry> = {},
): IndexEntry {
  return {
    id,
    name: "Document helper",
    kind: { value: "skill", origin: "stated" },
    description,
    sources: { value: ["synthetic"], origin: "stated" },
    sourceTags: [],
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function fixture(
  id: string,
  scenario: ClippedExampleFixture["scenario"],
  description: string,
  expectedTasks?: Task[],
  stated = false,
): ClippedExampleFixture {
  const fence = description.indexOf("```");
  const close = description.lastIndexOf("```");
  const capability = description.indexOf("Converts a PDF to text.");
  const afterCapability =
    capability < 0
      ? description.length
      : capability + "Converts a PDF to text.".length;
  const beforeFence = fence < 0 ? Math.max(0, description.indexOf("`")) : fence;
  const insideExample =
    fence < 0
      ? Math.min(description.length, beforeFence + 1)
      : Math.min(
          description.length,
          close < 0
            ? fence + 12
            : fence + 3 + Math.max(1, Math.floor((close - fence - 6) / 2)),
        );
  const afterClosingFence = close < 0 ? description.length : close + 3;
  return {
    id,
    scenario,
    full: entry(
      id,
      description,
      stated ? { tasks: { value: expectedTasks ?? [], origin: "stated" } } : {},
    ),
    cuts: {
      beforeFence: description.slice(0, beforeFence),
      insideExample: description.slice(0, insideExample),
      afterClosingFence: description.slice(0, afterClosingFence),
      afterCapability: description.slice(0, afterCapability),
    },
    ...(expectedTasks === undefined ? {} : { expectedTasks }),
  };
}

/** Synthetic, hand-labelled fixtures; no source listings or live evidence are bundled. */
export function createClippedCodeExampleFixtures(): ClippedExampleFixture[] {
  const expected = [{ verb: "convert", object: "a PDF to text" }];
  return [
    fixture("inline-example", "inline", "Converts `config.json` to YAML.", [
      { verb: "convert", object: "config.json to YAML" },
    ]),
    fixture(
      "fenced-after",
      "fenced",
      "Converts a PDF to text.\n```sh\nAudit dependencies.\n```",
      expected,
    ),
    fixture(
      "example-only",
      "exampleOnly",
      "```sh\nAudit dependencies.\n```",
      expected,
    ),
    fixture(
      "capability-in-example",
      "fenced",
      "```sh\nConverts a PDF to text.\n```",
      expected,
    ),
    fixture(
      "reversed-order",
      "reversedOrder",
      "```sh\nAudit dependencies.\n```\nConverts a PDF to text.",
      expected,
    ),
    fixture(
      "stated-survives",
      "stated",
      "Converts a PDF to text.\n```sh\nAudit dependencies.\n```",
      expected,
      true,
    ),
    fixture(
      "unlabelled-observation",
      "unlabelled",
      "Converts a PDF to text.\n```sh\nAudit dependencies.\n```",
    ),
  ];
}
