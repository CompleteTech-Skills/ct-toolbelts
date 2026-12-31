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
import type { ConnectorResult } from "./connector-contract.ts";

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
    let result: ConnectorResult | undefined;
    let thrown: unknown;
    const run = async (): Promise<unknown> => {
      if (result !== undefined || thrown !== undefined) {
        if (thrown !== undefined) throw thrown;
        return result;
      }
      try {
        result = await search(entry.input);
        return result;
      } catch (error) {
        thrown = error;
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
    const checkedResult = await run();
    if (
      typeof checkedResult === "object" &&
      checkedResult !== null &&
      "ok" in checkedResult &&
      typeof checkedResult.ok === "boolean"
    ) {
      drops.push(
        diagnoseConnectorReplayDrops(
          [{ candidates: entry.candidates }],
          checkedResult as ConnectorResult,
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
