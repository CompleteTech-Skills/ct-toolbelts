import { checkListing, type FailureKind } from "./connector-contract.ts";

export type ConnectorReplaySourcePage =
  | { ok: true; candidates: readonly unknown[] }
  | { ok: false; kind: FailureKind };

export type ConnectorReplaySourceFixture = {
  name: string;
  source: string;
  pages: readonly ConnectorReplaySourcePage[];
};

export type ConnectorReplaySourcePageDiagnostics = {
  page: number;
  outcome: "listings" | "empty" | "all-dropped" | "failure";
  acceptedRows: number[];
  droppedRows: number[];
  misattributedRows: number[];
};

export type ConnectorReplaySourceMisattribution = {
  fixture: string;
  page: number;
  row: number;
  expectedSource: string;
  actualSource: string;
};

export type ConnectorReplaySourceFixtureDiagnostics = {
  name: string;
  source: string;
  pages: ConnectorReplaySourcePageDiagnostics[];
};

export type ConnectorReplaySourceConsistencyReport = {
  ok: boolean;
  fixtures: ConnectorReplaySourceFixtureDiagnostics[];
  misattributions: ConnectorReplaySourceMisattribution[];
};

function validateFixtures(fixtures: readonly ConnectorReplaySourceFixture[]) {
  if (!Array.isArray(fixtures)) {
    throw new TypeError("Replay fixtures must be an array.");
  }
  fixtures.forEach((fixture, index) => {
    if (
      typeof fixture?.name !== "string" ||
      fixture.name.trim() === "" ||
      typeof fixture.source !== "string" ||
      fixture.source.trim() === "" ||
      !Array.isArray(fixture.pages)
    ) {
      throw new TypeError(`Replay fixture ${index + 1} is invalid.`);
    }
    const pages = fixture.pages as readonly ConnectorReplaySourcePage[];
    pages.forEach((page, pageIndex) => {
      if (page?.ok === true) {
        if (!Array.isArray(page.candidates)) {
          throw new TypeError(
            `Replay fixture ${index + 1} page ${pageIndex + 1} must have candidates.`,
          );
        }
      } else if (page?.ok !== false || typeof page.kind !== "string") {
        throw new TypeError(
          `Replay fixture ${index + 1} page ${pageIndex + 1} is invalid.`,
        );
      }
    });
  });
}

/** Compare valid replay rows to their fixture's declared connector identity. */
export function diagnoseConnectorReplaySourceConsistency(
  fixtures: readonly ConnectorReplaySourceFixture[],
): ConnectorReplaySourceConsistencyReport {
  validateFixtures(fixtures);
  const checkedFixtures = fixtures as readonly ConnectorReplaySourceFixture[];
  const misattributions: ConnectorReplaySourceMisattribution[] = [];
  const fixtureReports: ConnectorReplaySourceFixtureDiagnostics[] =
    checkedFixtures.map((fixture) => ({
      name: fixture.name,
      source: fixture.source,
      pages: fixture.pages.map((page: ConnectorReplaySourcePage, pageIndex) => {
        const pageNumber = pageIndex + 1;
        const acceptedRows: number[] = [];
        const droppedRows: number[] = [];
        const misattributedRows: number[] = [];
        if (!page.ok) {
          return {
            page: pageNumber,
            outcome: "failure" as const,
            acceptedRows,
            droppedRows,
            misattributedRows,
          };
        }
        page.candidates.forEach((candidate, rowIndex) => {
          const row = rowIndex + 1;
          const listing = checkListing(candidate);
          if (listing === null) {
            droppedRows.push(row);
          } else if (listing.source !== fixture.source) {
            misattributedRows.push(row);
            misattributions.push({
              fixture: fixture.name,
              page: pageNumber,
              row,
              expectedSource: fixture.source,
              actualSource: listing.source,
            });
          } else {
            acceptedRows.push(row);
          }
        });
        const outcome: ConnectorReplaySourcePageDiagnostics["outcome"] =
          page.candidates.length === 0
            ? "empty"
            : acceptedRows.length + misattributedRows.length > 0
              ? "listings"
              : "all-dropped";
        return {
          page: pageNumber,
          outcome,
          acceptedRows,
          droppedRows,
          misattributedRows,
        };
      }),
    }));

  return {
    ok: misattributions.length === 0,
    fixtures: fixtureReports,
    misattributions,
  };
}
