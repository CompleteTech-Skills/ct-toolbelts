import type { SearchSourcePageReceipts } from "../../core/src/search-source-page-receipts.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import type { ResultRow } from "./search-view.ts";
import type { SelectionSourceCoverageSummary } from "./picker-selection-source-coverage.ts";

export type SelectedSourceStatus = {
  source: string;
  lastContributingPage: number | null;
  skipReason: SkippedSource["reason"];
};

export type SelectedItemSourceStatus = {
  id: string;
  name?: string;
  sources: readonly SelectedSourceStatus[];
};

export type PickerSourceStatusSummary = {
  state: SelectionSourceCoverageSummary["state"];
  items: readonly SelectedItemSourceStatus[];
};

export type PickerSourceStatusBySelectionResult = {
  summary: PickerSourceStatusSummary;
  rows: readonly ResultRow[];
  section: ViewNode;
};

export type PickerSourceStatusBySelectionInput = {
  selection: SelectionSourceCoverageSummary;
  receipts: Pick<SearchSourcePageReceipts<unknown>, "sources">;
};

const REASON_LABELS: Readonly<Record<SkippedSource["reason"], string>> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

/** Join selected source labels, current skip reasons, and recorded page receipts. */
export function pickerSourceStatusBySelection(
  input: PickerSourceStatusBySelectionInput,
): PickerSourceStatusBySelectionResult {
  const receiptBySource = new Map(
    input.receipts.sources.map((receipt) => [receipt.source, receipt]),
  );
  const items: SelectedItemSourceStatus[] = input.selection.items.map(
    (item) => ({
      id: item.id,
      ...(item.name === undefined ? {} : { name: item.name }),
      sources: item.skippedPreviousSources.map(({ source, reason }) => ({
        source,
        lastContributingPage:
          receiptBySource
            .get(source)
            ?.steps.filter((step) => step.newResultCount > 0)
            .at(-1)?.page ?? null,
        skipReason: reason,
      })),
    }),
  );

  const withSkippedSources = items.filter((item) => item.sources.length > 0);
  const children: ViewNode[] = [
    el(
      "p",
      {},
      "A selected result can keep an earlier source label when that source later skips a page.",
    ),
  ];
  if (withSkippedSources.length === 0) {
    children.push(el("p", {}, "No selected source is currently skipped."));
  } else {
    children.push(
      el(
        "ul",
        {},
        ...withSkippedSources.flatMap((item) =>
          item.sources.map((source) => {
            const pageLabel =
              source.lastContributingPage === null
                ? "last contributing page unknown"
                : `contributed through page ${source.lastContributingPage}`;
            return el(
              "li",
              {},
              `${item.name ?? item.id} — ${source.source}: ${pageLabel}; currently ${REASON_LABELS[source.skipReason]}`,
            );
          }),
        ),
      ),
    );
  }

  return {
    summary: { state: input.selection.state, items },
    rows: input.selection.preservedRows,
    section: el(
      "section",
      { "aria-label": "Selected source status" },
      el("h2", {}, "Selected source status"),
      ...children,
    ),
  };
}
