import type {
  Connector,
  ConnectorResult,
  FetchLike,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import { createReplayFetch } from "../../connectors/src/replay-fetch.ts";

export type OptionalFacetFixture = {
  name: string;
  rows: readonly unknown[];
  expected: readonly SourceListing[];
};

export type OptionalFacetConnectorFactory = (
  fetch: FetchLike,
  fixture: string,
) => Pick<Connector, "search">;

export type OptionalFacetDifference = {
  fixture: string;
  row: number;
  field: string;
  kind: "dropped" | "invented" | "moved" | "changed";
  label?: string;
  expected: unknown;
  actual: unknown;
};

export type OptionalFacetIndependenceReport = {
  equal: boolean;
  checked: number;
  differences: OptionalFacetDifference[];
};

const endpoint = "https://fixture.example.test/optional-facets";
const input: SearchInput = { text: "optional facet independence" };
const optionalFacetFields = ["tags", "categories"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function stringCounts(value: unknown): Map<string, number> {
  const counts = new Map<string, number>();
  if (!Array.isArray(value)) return counts;
  for (const item of value) {
    if (typeof item === "string") counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

function add(
  differences: OptionalFacetDifference[],
  difference: OptionalFacetDifference,
): void {
  differences.push(difference);
}

function compareRow(
  fixture: string,
  row: number,
  expected: SourceListing,
  actual: SourceListing,
  differences: OptionalFacetDifference[],
): void {
  const expectedCounts = new Map(
    optionalFacetFields.map((field) => [field, stringCounts(expected[field])]),
  );
  const actualCounts = new Map(
    optionalFacetFields.map((field) => [field, stringCounts(actual[field])]),
  );
  const moved = new Set<string>();

  for (const from of optionalFacetFields) {
    const to = from === "tags" ? "categories" : "tags";
    for (const [label, count] of expectedCounts.get(from)!) {
      const lost = count - (actualCounts.get(from)!.get(label) ?? 0);
      const gained =
        (actualCounts.get(to)!.get(label) ?? 0) -
        (expectedCounts.get(to)!.get(label) ?? 0);
      if (lost > 0 && gained > 0 && !moved.has(`${from}\0${label}`)) {
        moved.add(`${from}\0${label}`);
        add(differences, {
          fixture,
          row,
          field: `${from}->${to}`,
          kind: "moved",
          label,
          expected: expected[from],
          actual: actual[to],
        });
      }
    }
  }

  for (const field of optionalFacetFields) {
    const before = expectedCounts.get(field)!;
    const after = actualCounts.get(field)!;
    const labels = [...new Set([...before.keys(), ...after.keys()])].sort();
    for (const label of labels) {
      if (
        moved.has(`${field}\0${label}`) ||
        moved.has(`${field === "tags" ? "categories" : "tags"}\0${label}`)
      )
        continue;
      const delta = (after.get(label) ?? 0) - (before.get(label) ?? 0);
      for (let occurrence = 0; occurrence < Math.abs(delta); occurrence += 1) {
        add(differences, {
          fixture,
          row,
          field,
          kind: delta < 0 ? "dropped" : "invented",
          label,
          expected: expected[field],
          actual: actual[field],
        });
      }
    }
    if (
      canonical(expected[field]) !== canonical(actual[field]) &&
      before.size === after.size &&
      [...before].every(([label, count]) => after.get(label) === count)
    ) {
      add(differences, {
        fixture,
        row,
        field,
        kind: "changed",
        expected: expected[field],
        actual: actual[field],
      });
    }
  }

  const fields = new Set<keyof SourceListing>([
    ...(Object.keys(expected) as (keyof SourceListing)[]),
    ...(Object.keys(actual) as (keyof SourceListing)[]),
  ]);
  for (const field of [...fields].sort()) {
    if (
      (optionalFacetFields as readonly (keyof SourceListing)[]).includes(field)
    )
      continue;
    if (canonical(expected[field]) !== canonical(actual[field])) {
      add(differences, {
        fixture,
        row,
        field: String(field),
        kind: "changed",
        expected: expected[field],
        actual: actual[field],
      });
    }
  }
}

function assertResult(
  value: ConnectorResult,
  fixture: string,
): asserts value is Extract<ConnectorResult, { ok: true }> {
  if (!value.ok) throw new Error(`Fixture ${fixture} failed: ${value.kind}.`);
}

export async function checkOptionalFacetIndependence(
  factory: OptionalFacetConnectorFactory,
  fixtures: readonly OptionalFacetFixture[],
): Promise<OptionalFacetIndependenceReport> {
  if (typeof factory !== "function")
    throw new TypeError("factory must be a function.");
  const names = new Set<string>();
  const differences: OptionalFacetDifference[] = [];
  let checked = 0;

  for (const fixture of fixtures) {
    if (
      !isRecord(fixture) ||
      typeof fixture.name !== "string" ||
      fixture.name.length === 0 ||
      names.has(fixture.name) ||
      !Array.isArray(fixture.rows) ||
      !Array.isArray(fixture.expected)
    ) {
      throw new TypeError(
        "Each fixture needs a unique name, rows, and expected listings.",
      );
    }
    names.add(fixture.name);
    if (fixture.expected.length !== fixture.rows.length) {
      throw new RangeError(
        `Fixture ${fixture.name} expected row count must match input rows.`,
      );
    }

    const replay = createReplayFetch(
      {
        exchanges: [
          {
            request: { method: "GET", url: endpoint, auth: "none" },
            response: { status: 200, body: { rows: fixture.rows } },
          },
        ],
      },
      { mode: "sequential", trackCompletion: true },
    );
    const connector = factory(replay, fixture.name);
    const result = await connector.search(input);
    assertResult(result, fixture.name);
    replay.assertComplete?.();
    if (result.results.length !== fixture.expected.length) {
      throw new RangeError(
        `Fixture ${fixture.name} mapped row count does not match expected row count.`,
      );
    }
    for (let index = 0; index < fixture.expected.length; index += 1) {
      compareRow(
        fixture.name,
        index + 1,
        fixture.expected[index],
        result.results[index],
        differences,
      );
      checked += 1;
    }
  }

  return { equal: differences.length === 0, checked, differences };
}
