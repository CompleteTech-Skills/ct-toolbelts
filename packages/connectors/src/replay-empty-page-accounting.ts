import {
  checkEmptyResultContract,
  type EmptyResultExpectation,
} from "./empty-result-contract.ts";
import {
  checkPageAccounting,
  type PageAccountingCase,
  type PageAccountingReport,
} from "./connector-page-accounting-kit.ts";
import {
  diagnoseConnectorReplayDrops,
  type ConnectorReplayDropDiagnostics,
} from "./connector-replay-drop-diagnostics.ts";
import {
  UnexpectedRequestError,
  type ConnectorResult,
} from "./connector-contract.ts";

export type ReplayEmptyPageCase = PageAccountingCase & {
  expectedEmptyResult: EmptyResultExpectation;
  candidates: readonly unknown[];
};

export type ReplayEmptyPageAccountingReport = {
  ok: boolean;
  pages: PageAccountingReport[];
  emptyResults: Awaited<ReturnType<typeof checkEmptyResultContract>>;
  drops: ConnectorReplayDropDiagnostics[];
};

/** Checks each recorded page once against result, accounting, and drop contracts. */
export async function checkReplayEmptyPageAccounting(
  source: string,
  search: (input: PageAccountingCase["input"]) => Promise<ConnectorResult>,
  cases: readonly ReplayEmptyPageCase[],
): Promise<ReplayEmptyPageAccountingReport> {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new RangeError("At least one replay page case is required.");
  }
  const pages: PageAccountingReport[] = [];
  const emptyFixtures: Parameters<
    typeof checkEmptyResultContract
  >[0][number][] = [];
  const drops: ConnectorReplayDropDiagnostics[] = [];

  for (const entry of cases) {
    let settled = false;
    let failed = false;
    let result: ConnectorResult | undefined;
    let thrown: unknown;
    const run = async (): Promise<unknown> => {
      if (settled) {
        if (failed) throw thrown;
        return result;
      }
      try {
        result = await search(entry.input);
        settled = true;
        return result;
      } catch (error) {
        thrown = error;
        failed = true;
        settled = true;
        throw error;
      }
    };

    const pageReport = await checkPageAccounting(
      { source, search: async () => run() as Promise<ConnectorResult> },
      [{ id: entry.id, input: entry.input, expected: entry.expected }],
    );
    pages.push(pageReport);
    emptyFixtures.push({
      name: entry.id,
      expected: entry.expectedEmptyResult,
      run,
    });
    let checkedResult: unknown;
    try {
      checkedResult = await run();
    } catch (error) {
      if (error instanceof UnexpectedRequestError) throw error;
      checkedResult = undefined;
    }
    const resultRecord =
      typeof checkedResult === "object" &&
      checkedResult !== null &&
      !Array.isArray(checkedResult)
        ? (checkedResult as Record<string, unknown>)
        : undefined;
    if (
      resultRecord &&
      typeof resultRecord.ok === "boolean" &&
      (resultRecord.ok === false ||
        (Array.isArray(resultRecord.results) &&
          typeof resultRecord.dropped === "number" &&
          Number.isSafeInteger(resultRecord.dropped) &&
          resultRecord.dropped >= 0))
    ) {
      drops.push(
        diagnoseConnectorReplayDrops(
          [{ candidates: entry.candidates }],
          resultRecord as ConnectorResult,
        ),
      );
    } else {
      drops.push(
        diagnoseConnectorReplayDrops([{ candidates: entry.candidates }], {
          ok: false,
          kind: "bad-response",
          message: "Invalid result.",
        }),
      );
    }
  }

  const emptyResults = await checkEmptyResultContract(emptyFixtures);
  return {
    ok:
      pages.every((page) => page.ok) &&
      emptyResults.ok &&
      drops.every((report) => report.differences.length === 0),
    pages,
    emptyResults,
    drops,
  };
}
