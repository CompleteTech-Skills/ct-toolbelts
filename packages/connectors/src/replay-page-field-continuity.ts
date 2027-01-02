import type {
  Connector,
  ConnectorResult,
  SearchInput,
  SourceListing,
} from "./connector-contract.ts";

export type ReplayPageFieldVariation = {
  repo: string;
  path: string;
  version: string;
  fromPage: number;
  toPage: number;
  field: string;
  kind: "disappeared" | "appeared" | "changed";
  previous: unknown;
  current: unknown;
};

export type ReplayPageFieldObservation = {
  page: number;
  position: number;
  listing: SourceListing;
};

export type ReplayPageFieldUnpaired = {
  page: number;
  position: number;
  reason: "missing-identity" | "duplicate-identity" | "no-counterpart";
  repo?: string;
  path?: string;
  version?: string;
};

export type ReplayPageFieldDuplicate = {
  repo: string;
  path: string;
  version: string;
  page: number;
  positions: number[];
};

export type ReplayPageFieldError = {
  page: number;
  kind: string;
  message: string;
};

export type ReplayPageFieldContinuityReport = {
  source: string;
  pagesChecked: number;
  observations: ReplayPageFieldObservation[];
  variations: ReplayPageFieldVariation[];
  duplicates: ReplayPageFieldDuplicate[];
  unpaired: ReplayPageFieldUnpaired[];
  errors: ReplayPageFieldError[];
};

type Identity = { repo: string; path: string; version: string };
type IndexedObservation = ReplayPageFieldObservation & Identity;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identityOf(listing: SourceListing): Identity | undefined {
  if (
    typeof listing.repo !== "string" ||
    !listing.repo ||
    typeof listing.path !== "string" ||
    !listing.path ||
    typeof listing.sourceVersion !== "string" ||
    !listing.sourceVersion
  )
    return undefined;
  return {
    repo: listing.repo,
    path: listing.path,
    version: listing.sourceVersion,
  };
}

function identityKey(identity: Identity): string {
  return JSON.stringify([identity.repo, identity.path, identity.version]);
}

function equalValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (
      !Array.isArray(left) ||
      !Array.isArray(right) ||
      left.length !== right.length
    )
      return false;
    return left.every((item, index) => equalValue(item, right[index]));
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) => Object.hasOwn(right, key) && equalValue(left[key], right[key]),
      )
    );
  }
  return false;
}

function compareFields(
  previous: SourceListing,
  current: SourceListing,
  identity: Identity,
  fromPage: number,
  toPage: number,
): ReplayPageFieldVariation[] {
  const variations: ReplayPageFieldVariation[] = [];
  const left = previous as Record<string, unknown>;
  const right = current as Record<string, unknown>;
  const visit = (
    a: unknown,
    b: unknown,
    field: string,
    hasA: boolean,
    hasB: boolean,
  ): void => {
    if (!hasA || !hasB) {
      variations.push({
        ...identity,
        fromPage,
        toPage,
        field,
        kind: hasA ? "disappeared" : "appeared",
        previous: hasA ? a : undefined,
        current: hasB ? b : undefined,
      });
      return;
    }
    if (equalValue(a, b)) return;
    if (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      (a.some(isRecord) || b.some(isRecord))
    ) {
      for (let index = 0; index < a.length; index += 1) {
        visit(a[index], b[index], `${field}[${index}]`, true, true);
      }
      return;
    }
    if (isRecord(a) && isRecord(b)) {
      const fields = [
        ...new Set([...Object.keys(a), ...Object.keys(b)]),
      ].sort();
      for (const child of fields) {
        visit(
          a[child],
          b[child],
          field ? `${field}.${child}` : child,
          Object.hasOwn(a, child),
          Object.hasOwn(b, child),
        );
      }
      return;
    }
    variations.push({
      ...identity,
      fromPage,
      toPage,
      field,
      kind: "changed",
      previous: a,
      current: b,
    });
  };
  const fields = [
    ...new Set([...Object.keys(left), ...Object.keys(right)]),
  ].sort();
  for (const field of fields) {
    if (["repo", "path", "sourceVersion"].includes(field)) continue;
    visit(
      left[field],
      right[field],
      field,
      Object.hasOwn(left, field),
      Object.hasOwn(right, field),
    );
  }
  return variations;
}

function isConnectorResult(value: unknown): value is ConnectorResult {
  if (!isRecord(value) || typeof value.ok !== "boolean") return false;
  if (value.ok === false)
    return typeof value.kind === "string" && typeof value.message === "string";
  return true;
}

/** Replay saved connector pages and report field variation among uniquely identified rows. */
export async function checkReplayPageFieldContinuity(
  connector: Connector,
  inputs: readonly SearchInput[],
): Promise<ReplayPageFieldContinuityReport> {
  if (
    !isRecord(connector) ||
    typeof connector.source !== "string" ||
    typeof connector.search !== "function"
  ) {
    throw new TypeError("A connector with source and search is required.");
  }
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new RangeError("At least one replay page input is required.");
  }
  const observations: ReplayPageFieldObservation[] = [];
  const errors: ReplayPageFieldError[] = [];
  for (const input of inputs) {
    const page = input?.page ?? 1;
    if (!Number.isInteger(page) || page < 1)
      throw new RangeError("Replay page numbers must be positive integers.");
    let raw: unknown;
    try {
      raw = await connector.search(input);
    } catch {
      errors.push({
        page,
        kind: "bad-response",
        message: "Connector search failed.",
      });
      continue;
    }
    if (!isConnectorResult(raw)) {
      errors.push({
        page,
        kind: "bad-response",
        message: "Connector returned an invalid result.",
      });
      continue;
    }
    if (!raw.ok) {
      errors.push({ page, kind: raw.kind, message: raw.message });
      continue;
    }
    if (!Array.isArray(raw.results)) {
      errors.push({
        page,
        kind: "bad-response",
        message: "Connector returned invalid results.",
      });
      continue;
    }
    raw.results.forEach((listing, index) => {
      if (!isRecord(listing)) {
        errors.push({
          page,
          kind: "bad-response",
          message: `Connector returned an invalid listing at position ${index + 1}.`,
        });
        return;
      }
      observations.push({
        page,
        position: index + 1,
        listing: listing as unknown as SourceListing,
      });
    });
  }

  const indexed: IndexedObservation[] = [];
  const unpaired: ReplayPageFieldUnpaired[] = [];
  for (const observation of observations) {
    const identity = identityOf(observation.listing);
    if (identity === undefined) {
      unpaired.push({
        page: observation.page,
        position: observation.position,
        reason: "missing-identity",
      });
    } else {
      indexed.push({ ...observation, ...identity });
    }
  }

  const groups = new Map<string, IndexedObservation[]>();
  for (const row of indexed) {
    const key = identityKey(row);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const variations: ReplayPageFieldVariation[] = [];
  const duplicates: ReplayPageFieldDuplicate[] = [];
  for (const group of groups.values()) {
    const perPage = new Map<number, IndexedObservation[]>();
    for (const row of group) {
      const rows = perPage.get(row.page) ?? [];
      rows.push(row);
      perPage.set(row.page, rows);
    }
    let ambiguous = false;
    for (const [page, rows] of perPage) {
      if (rows.length > 1) {
        ambiguous = true;
        duplicates.push({
          repo: group[0].repo,
          path: group[0].path,
          version: group[0].version,
          page,
          positions: rows.map((row) => row.position),
        });
        for (const row of rows)
          unpaired.push({
            page: row.page,
            position: row.position,
            reason: "duplicate-identity",
            repo: row.repo,
            path: row.path,
            version: row.version,
          });
      }
    }
    if (ambiguous) continue;
    const ordered = [...group].sort(
      (a, b) => a.page - b.page || a.position - b.position,
    );
    if (ordered.length < 2) {
      const row = ordered[0];
      unpaired.push({
        page: row.page,
        position: row.position,
        reason: "no-counterpart",
        repo: row.repo,
        path: row.path,
        version: row.version,
      });
      continue;
    }
    for (let index = 1; index < ordered.length; index += 1) {
      const before = ordered[index - 1];
      const after = ordered[index];
      variations.push(
        ...compareFields(
          before.listing,
          after.listing,
          before,
          before.page,
          after.page,
        ),
      );
    }
  }
  return {
    source: connector.source,
    pagesChecked: inputs.length,
    observations,
    variations,
    duplicates,
    unpaired,
    errors,
  };
}
