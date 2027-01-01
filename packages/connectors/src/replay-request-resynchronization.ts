export type ReplayRequestTrace = {
  source: string;
  query: string;
  requests: readonly { url: string }[];
};

export type ReplayRequestResynchronizationDifference = {
  kind:
    | "changed-request"
    | "missing-request"
    | "inserted-request"
    | "missing-retry"
    | "inserted-retry";
  leftPosition: number;
  rightPosition: number;
  fields: ("route" | "query" | "owner" | "limit" | "page" | "other")[];
};

export type ReplayRequestResynchronization =
  | {
      comparable: false;
      reason: "source-mismatch" | "query-mismatch";
    }
  | {
      comparable: true;
      source: string;
      query: string;
      difference: ReplayRequestResynchronizationDifference | null;
      resynchronizedAt: { leftPosition: number; rightPosition: number } | null;
      ambiguous: boolean;
    };

type RequestShape = {
  route: string;
  query: string[] | undefined;
  owner: string[];
  limit: string[];
  page: string[];
  other: string;
};

function shape(request: { url: string }): RequestShape {
  const url = new URL(request.url);
  const remaining = new URLSearchParams(url.searchParams);
  const values = (names: readonly string[], fallback: string): string[] => {
    for (const name of names) {
      const found = url.searchParams.getAll(name);
      if (found.length > 0) {
        remaining.delete(name);
        return found;
      }
    }
    return [fallback];
  };
  const namedValues = (names: readonly string[]): string[] => {
    for (const name of names) {
      const found = url.searchParams.getAll(name);
      if (found.length > 0) {
        remaining.delete(name);
        return [name, ...found];
      }
    }
    return [];
  };
  const result = {
    route: `${url.origin}${url.pathname}`,
    query: (() => {
      for (const name of ["q", "query", "text"]) {
        const found = url.searchParams.getAll(name);
        if (found.length > 0) {
          remaining.delete(name);
          return found;
        }
      }
      return undefined;
    })(),
    owner: namedValues(["owner", "creator"]),
    limit: values(["limit", "per_page"], "10"),
    page: values(["page"], "1"),
    other: "",
  };
  remaining.sort();
  result.other = remaining.toString();
  return result;
}

const fields = ["route", "query", "owner", "limit", "page", "other"] as const;

function differingFields(left: RequestShape, right: RequestShape) {
  return fields.filter((field) => {
    const a = left[field];
    const b = right[field];
    return Array.isArray(a)
      ? !Array.isArray(b) ||
          a.length !== b.length ||
          a.some((value, index) => value !== b[index])
      : a !== b;
  });
}

/** Compare two saved request traces and locate their first later shared request. */
export function diagnoseReplayRequestResynchronization(
  left: ReplayRequestTrace,
  right: ReplayRequestTrace,
): ReplayRequestResynchronization {
  if (left.source !== right.source) {
    return { comparable: false, reason: "source-mismatch" };
  }
  if (left.query !== right.query) {
    return { comparable: false, reason: "query-mismatch" };
  }

  const a = left.requests.map(shape);
  const b = right.requests.map(shape);
  const n = a.length;
  const m = b.length;
  const lengths = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const equal = differingFields(a[i], b[j]).length === 0;
      const matched = equal ? lengths[i + 1][j + 1] + 1 : -1;
      const skippedLeft = lengths[i + 1][j];
      const skippedRight = lengths[i][j + 1];
      const best = Math.max(matched, skippedLeft, skippedRight);
      lengths[i][j] = best;
    }
  }

  // Keep two distinct matched-pair sequences at most; skip-order permutations
  // then collapse to the same alignment.
  const alignments = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => [] as string[]),
  );
  for (let i = n; i >= 0; i -= 1) {
    for (let j = m; j >= 0; j -= 1) {
      if (i === n || j === m || lengths[i][j] === 0) {
        alignments[i][j] = [""];
        continue;
      }
      const candidates: string[] = [];
      const add = (sequence: string) => {
        if (!candidates.includes(sequence) && candidates.length < 2)
          candidates.push(sequence);
      };
      if (
        differingFields(a[i], b[j]).length === 0 &&
        lengths[i][j] === lengths[i + 1][j + 1] + 1
      ) {
        for (const tail of alignments[i + 1][j + 1]) add(`${i},${j};${tail}`);
      }
      if (lengths[i + 1][j] === lengths[i][j]) {
        for (const sequence of alignments[i + 1][j]) add(sequence);
      }
      if (lengths[i][j + 1] === lengths[i][j]) {
        for (const sequence of alignments[i][j + 1]) add(sequence);
      }
      alignments[i][j] = candidates;
    }
  }

  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m && lengths[i][j] > 0) {
    if (
      differingFields(a[i], b[j]).length === 0 &&
      lengths[i][j] === lengths[i + 1][j + 1] + 1
    ) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i += 1;
    else j += 1;
  }

  let prefix = 0;
  while (
    prefix < n &&
    prefix < m &&
    differingFields(a[prefix], b[prefix]).length === 0
  )
    prefix += 1;
  if (prefix === n && prefix === m) {
    return {
      comparable: true,
      source: left.source,
      query: left.query,
      difference: null,
      resynchronizedAt: null,
      ambiguous: false,
    };
  }

  const nextPair = pairs.find(([x, y]) => x >= prefix || y >= prefix);
  const endLeft = nextPair?.[0] ?? n;
  const endRight = nextPair?.[1] ?? m;
  const changed =
    endLeft > prefix && endRight > prefix
      ? differingFields(a[prefix], b[prefix])
      : [];
  let kind: ReplayRequestResynchronizationDifference["kind"];
  if (changed.length > 0) kind = "changed-request";
  else if (endLeft > prefix && endRight === prefix) {
    kind =
      prefix > 0 &&
      a
        .slice(prefix, endLeft)
        .every(
          (request) => differingFields(request, a[prefix - 1]).length === 0,
        )
        ? "missing-retry"
        : "missing-request";
  } else if (endRight > prefix && endLeft === prefix) {
    kind =
      prefix > 0 &&
      b
        .slice(prefix, endRight)
        .every(
          (request) => differingFields(request, b[prefix - 1]).length === 0,
        )
        ? "inserted-retry"
        : "inserted-request";
  } else kind = "changed-request";

  return {
    comparable: true,
    source: left.source,
    query: left.query,
    difference: {
      kind,
      leftPosition: prefix + 1,
      rightPosition: prefix + 1,
      fields: changed,
    },
    resynchronizedAt:
      nextPair === undefined
        ? null
        : { leftPosition: nextPair[0] + 1, rightPosition: nextPair[1] + 1 },
    ambiguous: alignments[0][0].length > 1,
  };
}
