import type { Connector, ConnectorResult } from "./connector-contract.ts";
import {
  checkPageAccounting,
  type PageAccountingCase,
  type PageAccountingReport,
} from "./connector-page-accounting-kit.ts";

export type ExpectedListingIdentity = {
  listingUrl: string;
  repo?: string;
  path?: string;
  sourceVersion?: string;
};

export type OwnerPageGridCase = PageAccountingCase & {
  expected: PageAccountingCase["expected"] & {
    identities?: readonly ExpectedListingIdentity[];
  };
};

export type OwnerPageIdentityDifference = {
  caseId: string;
  caseIndex: number;
  page: number;
  position: number;
  field: "listingUrl" | "repo" | "path" | "sourceVersion";
  expected: string | undefined;
  actual: string | undefined;
  message: string;
};

export type OwnerPageGridReport = {
  ok: boolean;
  accounting: PageAccountingReport;
  identityDifferences: OwnerPageIdentityDifference[];
  message: string;
};

const identityFields = ["listingUrl", "repo", "path", "sourceVersion"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snapshotIdentityResult(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.results)) return result;
  return {
    ...result,
    results: result.results.map((row) => {
      if (!isRecord(row)) return row;
      const snapshot: Record<string, unknown> = {};
      for (const field of identityFields) {
        if (Object.hasOwn(row, field)) snapshot[field] = row[field];
      }
      return snapshot;
    }),
  };
}

function validateIdentityCases(cases: readonly OwnerPageGridCase[]): void {
  for (const entry of cases) {
    if (entry.expected.ok === false) {
      if (entry.expected.identities !== undefined) {
        throw new RangeError(
          `Owner page case "${entry.id}" cannot expect listing identities for a failure.`,
        );
      }
      continue;
    }
    const identities = entry.expected.identities;
    if (
      !Array.isArray(identities) ||
      identities.length !== entry.expected.names.length
    ) {
      throw new RangeError(
        `Owner page case "${entry.id}" must specify one identity per expected listing.`,
      );
    }
    for (const identity of identities) {
      if (!isRecord(identity)) {
        throw new RangeError(
          `Owner page case "${entry.id}" has an invalid listing identity.`,
        );
      }
      for (const field of identityFields) {
        if (
          Object.hasOwn(identity, field) &&
          typeof identity[field] !== "string"
        ) {
          throw new RangeError(
            `Owner page case "${entry.id}" has an invalid ${field} identity.`,
          );
        }
      }
      if (typeof identity.listingUrl !== "string") {
        throw new RangeError(
          `Owner page case "${entry.id}" must specify listingUrl for each identity.`,
        );
      }
    }
  }
}

export async function checkOwnerPageGrid(
  connector: Connector,
  cases: readonly OwnerPageGridCase[],
): Promise<OwnerPageGridReport> {
  validateIdentityCases(cases);
  const observed: unknown[] = [];
  const recordingConnector: Connector = {
    source: connector.source,
    async search(input, signal): Promise<ConnectorResult> {
      const observationIndex = observed.push(undefined) - 1;
      const result: unknown = await connector.search(input, signal);
      observed[observationIndex] = snapshotIdentityResult(result);
      return result as ConnectorResult;
    },
  };
  const accounting = await checkPageAccounting(recordingConnector, cases);
  const identityDifferences: OwnerPageIdentityDifference[] = [];

  for (let caseIndex = 0; caseIndex < cases.length; caseIndex += 1) {
    const entry = cases[caseIndex];
    if (entry.expected.ok === false) continue;
    const expected = entry.expected.identities ?? [];
    const result = observed[caseIndex];
    if (
      !isRecord(result) ||
      result.ok !== true ||
      !Array.isArray(result.results)
    )
      continue;
    const page = entry.input.page ?? 1;
    const maxPosition = Math.max(expected.length, result.results.length);
    for (let position = 0; position < maxPosition; position += 1) {
      const want = expected[position];
      const got = result.results[position];
      if (want === undefined || !isRecord(got)) continue;
      for (const field of identityFields) {
        const expectedPresent = Object.hasOwn(want, field);
        const actualPresent = Object.hasOwn(got, field);
        const expectedValue = expectedPresent ? want[field] : undefined;
        const actualValue = actualPresent ? got[field] : undefined;
        if (expectedPresent === actualPresent && expectedValue === actualValue)
          continue;
        const expectedText = expectedPresent
          ? JSON.stringify(expectedValue)
          : "<absent>";
        const actualText = actualPresent
          ? JSON.stringify(actualValue)
          : "<absent>";
        identityDifferences.push({
          caseId: entry.id,
          caseIndex,
          page,
          position: position + 1,
          field,
          expected:
            typeof expectedValue === "string" ? expectedValue : undefined,
          actual: typeof actualValue === "string" ? actualValue : undefined,
          message: `expected ${expectedText}, actual ${actualText}`,
        });
      }
    }
  }

  const ok = accounting.ok && identityDifferences.length === 0;
  const lines = [
    accounting.ok
      ? `Page accounting passed for connector "${accounting.source}" (${accounting.passed}/${accounting.checked} passed).`
      : `Page accounting failed for connector "${accounting.source}" (${accounting.passed}/${accounting.checked} passed).`,
    ...accounting.differences.map(
      (difference) =>
        `- ${difference.caseId} field "${difference.field}": ${difference.message}`,
    ),
    ...identityDifferences.map(
      (difference) =>
        `- ${difference.caseId}, page ${difference.page}, listing ${difference.position}, field "${difference.field}": ${difference.message}`,
    ),
  ];
  return { ok, accounting, identityDifferences, message: lines.join("\n") };
}
