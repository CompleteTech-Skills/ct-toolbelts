import { checkListing, type ConnectorResult } from "./connector-contract.ts";

export type ConnectorReplayCandidatePage = {
  candidates: readonly unknown[];
};

export type ConnectorReplayPageOutcome =
  "listings" | "empty" | "all-dropped" | "failure";

export type ConnectorReplayPageDiagnostics = {
  page: number;
  outcome: ConnectorReplayPageOutcome;
  candidateCount: number | null;
  acceptedRows: number[];
  droppedRows: number[];
};

export type ConnectorReplayCountDifference = {
  field: "accepted" | "dropped";
  replay: number;
  connector: number;
};

export type ConnectorReplayDropDiagnostics = {
  comparable: boolean;
  pages: ConnectorReplayPageDiagnostics[];
  replay: { accepted: number; dropped: number };
  connector: { accepted: number; dropped: number } | null;
  differences: ConnectorReplayCountDifference[];
};

/** Summarize listing drops by position and compare totals without retaining row data. */
export function diagnoseConnectorReplayDrops(
  pages: readonly ConnectorReplayCandidatePage[],
  connectorResult: ConnectorResult,
): ConnectorReplayDropDiagnostics {
  let accepted = 0;
  let dropped = 0;
  const pageReports = pages.map((page, pageIndex) => {
    if (!Array.isArray(page.candidates)) {
      throw new TypeError(`Replay page ${pageIndex + 1} must have candidates.`);
    }
    const acceptedRows: number[] = [];
    const droppedRows: number[] = [];
    page.candidates.forEach((candidate, rowIndex) => {
      if (checkListing(candidate) === null) droppedRows.push(rowIndex + 1);
      else acceptedRows.push(rowIndex + 1);
    });
    accepted += acceptedRows.length;
    dropped += droppedRows.length;
    const outcome: ConnectorReplayPageOutcome =
      page.candidates.length === 0
        ? "empty"
        : acceptedRows.length > 0
          ? "listings"
          : "all-dropped";
    return {
      page: pageIndex + 1,
      outcome,
      candidateCount: page.candidates.length,
      acceptedRows,
      droppedRows,
    };
  });

  if (!connectorResult.ok) {
    return {
      comparable: false,
      pages: pageReports.map((page) => ({ ...page, outcome: "failure" })),
      replay: { accepted, dropped },
      connector: null,
      differences: [],
    };
  }

  const connector = {
    accepted: connectorResult.results.length,
    dropped: connectorResult.dropped,
  };
  const differences: ConnectorReplayCountDifference[] = [];
  if (accepted !== connector.accepted) {
    differences.push({
      field: "accepted",
      replay: accepted,
      connector: connector.accepted,
    });
  }
  if (dropped !== connector.dropped) {
    differences.push({
      field: "dropped",
      replay: dropped,
      connector: connector.dropped,
    });
  }
  return {
    comparable: true,
    pages: pageReports,
    replay: { accepted, dropped },
    connector,
    differences,
  };
}
