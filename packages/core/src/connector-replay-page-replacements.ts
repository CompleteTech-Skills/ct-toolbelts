import type {
  ConnectorResult,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import { compareConnectorReplayListingMultiplicity } from "./connector-replay-listing-multiplicity.ts";
import { compareConnectorReplayListingRelocation } from "../../connectors/src/connector-replay-listing-relocation.ts";

export type ConnectorReplayPageReplacementAttempt = {
  source: string;
  input: SearchInput;
  result: ConnectorResult;
};

export type ConnectorReplayPageReplacementReport = {
  groups: {
    request: {
      source: string;
      owner?: string;
      query: string;
      limit?: number;
      page?: number;
    };
    failedAttempts: number[];
    comparisons: {
      attempts: [number, number];
      relocation: ReturnType<typeof compareConnectorReplayListingRelocation>;
      multiplicity: ReturnType<
        typeof compareConnectorReplayListingMultiplicity
      >;
    }[];
    returns: {
      source: string;
      listingUrl: string;
      absentAttempts: number[];
      lastObserved: {
        attempt: number;
        position: number;
        listing: SourceListing;
      } | null;
      returnedAt: { attempt: number; position: number };
      changedWhileAbsent: boolean | null;
      changedFields: string[] | null;
      ambiguous: boolean;
    }[];
    ambiguousAddresses: {
      source: string;
      listingUrl: string;
      attempts: number[];
      positionsByAttempt: { attempt: number; positions: number[] }[];
    }[];
  }[];
};

type Observed = {
  attempt: number;
  position: number;
  listing: SourceListing;
};

type AddressState = {
  source: string;
  listingUrl: string;
  lastUnique: Observed | null;
  absentAttempts: number[];
  ambiguous: boolean;
};

type GroupState = ConnectorReplayPageReplacementReport["groups"][number] & {
  states: Map<string, AddressState>;
  previousSuccess: {
    attempt: number;
    result: Extract<ConnectorResult, { ok: true }>;
  } | null;
  ambiguousByAddress: Map<
    string,
    {
      attempts: number[];
      positionsByAttempt: { attempt: number; positions: number[] }[];
    }
  >;
};

function addressKey(source: string, listingUrl: string): string {
  return JSON.stringify([source, listingUrl]);
}

function requestKey(attempt: ConnectorReplayPageReplacementAttempt): string {
  return JSON.stringify([
    attempt.source,
    attempt.input.owner ?? null,
    attempt.input.text,
    attempt.input.limit ?? null,
    attempt.input.page ?? null,
  ]);
}

function changedFields(before: SourceListing, after: SourceListing): string[] {
  const comparison = compareConnectorReplayListingRelocation(
    { ok: true, results: [before], more: false, dropped: 0 },
    { ok: true, results: [after], more: false, dropped: 0 },
  );
  return comparison.comparable
    ? (comparison.matched[0]?.changedFields ?? [])
    : [];
}

/** Trace successful page absences and returns within identical request contexts. */
export function analyzeConnectorReplayPageReplacements(
  attempts: readonly ConnectorReplayPageReplacementAttempt[],
): ConnectorReplayPageReplacementReport {
  const groups: GroupState[] = [];
  const byRequest = new Map<string, GroupState>();

  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index];
    const attemptNumber = index + 1;
    const key = requestKey(attempt);
    let group = byRequest.get(key);
    if (group === undefined) {
      group = {
        request: {
          source: attempt.source,
          ...(attempt.input.owner === undefined
            ? {}
            : { owner: attempt.input.owner }),
          query: attempt.input.text,
          ...(attempt.input.limit === undefined
            ? {}
            : { limit: attempt.input.limit }),
          ...(attempt.input.page === undefined
            ? {}
            : { page: attempt.input.page }),
        },
        failedAttempts: [],
        comparisons: [],
        returns: [],
        ambiguousAddresses: [],
        states: new Map(),
        previousSuccess: null,
        ambiguousByAddress: new Map(),
      };
      byRequest.set(key, group);
      groups.push(group);
    }

    if (!attempt.result.ok) {
      group.failedAttempts.push(attemptNumber);
      continue;
    }

    if (group.previousSuccess !== null) {
      group.comparisons.push({
        attempts: [group.previousSuccess.attempt, attemptNumber],
        relocation: compareConnectorReplayListingRelocation(
          group.previousSuccess.result,
          attempt.result,
        ),
        multiplicity: compareConnectorReplayListingMultiplicity(
          group.previousSuccess.result,
          attempt.result,
        ),
      });
    }
    group.previousSuccess = { attempt: attemptNumber, result: attempt.result };

    const positions = new Map<
      string,
      {
        source: string;
        listingUrl: string;
        rows: { position: number; listing: SourceListing }[];
      }
    >();
    for (
      let rowIndex = 0;
      rowIndex < attempt.result.results.length;
      rowIndex += 1
    ) {
      const listing = attempt.result.results[rowIndex];
      const id = addressKey(listing.source, listing.listingUrl);
      let entry = positions.get(id);
      if (entry === undefined) {
        entry = {
          source: listing.source,
          listingUrl: listing.listingUrl,
          rows: [],
        };
        positions.set(id, entry);
      }
      entry.rows.push({ position: rowIndex + 1, listing });
    }

    for (const [id, entry] of positions) {
      let state = group.states.get(id);
      if (state === undefined) {
        state = {
          source: entry.source,
          listingUrl: entry.listingUrl,
          lastUnique: null,
          absentAttempts: [],
          ambiguous: false,
        };
        group.states.set(id, state);
      }
      if (entry.rows.length > 1) {
        state.ambiguous = true;
        let evidence = group.ambiguousByAddress.get(id);
        if (evidence === undefined) {
          evidence = { attempts: [], positionsByAttempt: [] };
          group.ambiguousByAddress.set(id, evidence);
        }
        evidence.attempts.push(attemptNumber);
        evidence.positionsByAttempt.push({
          attempt: attemptNumber,
          positions: entry.rows.map((row) => row.position),
        });
        if (state.absentAttempts.length > 0) {
          group.returns.push({
            source: entry.source,
            listingUrl: entry.listingUrl,
            absentAttempts: [...state.absentAttempts],
            lastObserved: null,
            returnedAt: {
              attempt: attemptNumber,
              position: entry.rows[0].position,
            },
            changedWhileAbsent: null,
            changedFields: null,
            ambiguous: true,
          });
          state.absentAttempts = [];
        }
        continue;
      }

      const observed = { attempt: attemptNumber, ...entry.rows[0] };
      if (state.absentAttempts.length > 0) {
        const baseline = state.ambiguous ? null : state.lastUnique;
        const fields =
          baseline === null
            ? null
            : changedFields(baseline.listing, observed.listing);
        group.returns.push({
          source: entry.source,
          listingUrl: entry.listingUrl,
          absentAttempts: [...state.absentAttempts],
          lastObserved: baseline === null ? null : structuredClone(baseline),
          returnedAt: { attempt: attemptNumber, position: observed.position },
          changedWhileAbsent: fields === null ? null : fields.length > 0,
          changedFields: fields,
          ambiguous: state.ambiguous,
        });
        state.absentAttempts = [];
      }
      state.ambiguous = false;
      state.lastUnique = structuredClone(observed);
    }

    for (const [id, state] of group.states) {
      if (
        !positions.has(id) &&
        (state.lastUnique !== null || state.ambiguous)
      ) {
        state.absentAttempts.push(attemptNumber);
      }
    }
  }

  return {
    groups: groups.map((state) => ({
      request: state.request,
      failedAttempts: state.failedAttempts,
      comparisons: state.comparisons,
      returns: state.returns,
      ambiguousAddresses: [...state.ambiguousByAddress.entries()].map(
        ([id, evidence]) => {
          const address = state.states.get(id);
          return {
            source: address?.source ?? "",
            listingUrl: address?.listingUrl ?? "",
            attempts: evidence.attempts,
            positionsByAttempt: evidence.positionsByAttempt,
          };
        },
      ),
    })),
  };
}
