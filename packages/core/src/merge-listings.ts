/** Fields supplied by one site's listing of a skill. */
export type MergeableListing = {
  source: string;
  name: string;
  listingUrl: string;
  repo?: string;
  path?: string;
  refAndPath?: string;
  contentHash?: string;
};

export type MergedListing<L extends MergeableListing> = {
  id: string;
  name: string;
  origin: { repo: string; path?: string } | null;
  foundOn: string[];
  listings: L[];
};

type ReversePathNode = {
  match?: number;
  children: Map<string, ReversePathNode>;
};

type RepoNamePathIndex = {
  rootMatch?: number;
  trie: ReversePathNode;
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function key(...parts: string[]): string {
  return JSON.stringify(parts);
}

function listingFields(item: MergeableListing): (string | null)[] {
  return [
    item.source,
    item.name,
    item.listingUrl,
    item.repo ?? null,
    item.path ?? null,
    item.refAndPath ?? null,
    item.contentHash ?? null,
  ];
}

function compareFieldArrays(
  a: (string | null)[],
  b: (string | null)[],
): number {
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index]!;
    const y = b[index]!;
    const order =
      x === null ? (y === null ? 0 : -1) : y === null ? 1 : compare(x, y);
    if (order !== 0) return order;
  }
  return 0;
}

// Sort preserved data by its contents, rather than property insertion order.
function dataKey(value: unknown, ancestors = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "function" || typeof value === "symbol")
    throw new TypeError("Unsupported preserved listing data");
  if (typeof value !== "object")
    return JSON.stringify([
      typeof value,
      Object.is(value, -0) ? "-0" : String(value),
    ]);
  if (ancestors.has(value)) throw new TypeError("Circular listing data");
  const prototype = Object.getPrototypeOf(value) as unknown;
  const names = Reflect.ownKeys(value);
  if (names.some((name) => typeof name !== "string"))
    throw new TypeError("Unsupported preserved listing data");
  if (prototype === Date.prototype) {
    if (names.length !== 0) throw new TypeError("Unsupported Date properties");
    return JSON.stringify(["date", String(Date.prototype.getTime.call(value))]);
  }
  const array = Array.isArray(value);
  if (
    (array && prototype !== Array.prototype) ||
    (!array && prototype !== Object.prototype && prototype !== null)
  )
    throw new TypeError("Unsupported preserved listing data");
  const keys = names as string[];
  if (array && (keys.length !== value.length + 1 || !keys.includes("length")))
    throw new TypeError("Unsupported array properties or holes");
  const properties = keys.filter((name) => !(array && name === "length"));
  if (array && properties.some((name, index) => name !== String(index)))
    throw new TypeError("Unsupported array properties or holes");
  for (const name of properties) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name)!;
    if (!descriptor.enumerable || !("value" in descriptor))
      throw new TypeError("Unsupported preserved listing property");
  }
  ancestors.add(value);
  const result = array
    ? JSON.stringify([
        "array",
        value.map((item: unknown) => dataKey(item, ancestors)),
      ])
    : JSON.stringify([
        prototype === null ? "null-prototype object" : "object",
        properties
          .sort(compare)
          .map((name) => [
            name,
            dataKey((value as Record<string, unknown>)[name], ancestors),
          ]),
      ]);
  ancestors.delete(value);
  return result;
}

function stableId(value: string): string {
  // FNV-1a, using two 32-bit lanes to keep IDs compact and deterministic.
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `listing-${first.toString(16).padStart(8, "0")}${second
    .toString(16)
    .padStart(8, "0")}`;
}

/**
 * Merge duplicate listings with deterministic, order-free output.
 * Preserved data supports primitives except symbols, dense arrays, Dates, and
 * plain or null-prototype objects, recursively. Properties must be enumerable
 * string-keyed data properties. Cycles, accessors and other objects are rejected;
 * property descriptors and shared references are not part of the ordering.
 */
export function mergeListings<L extends MergeableListing>(
  listings: readonly L[],
): MergedListing<L>[] {
  // Validate even single listings, which may never reach a sort comparator.
  // Reuse these keys for sorting and group tie-breaking within this call only.
  const dataKeys = listings.map((listing) => dataKey(listing));
  const fieldsByIndex = listings.map((item) => listingFields(item));
  const parent = listings.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[index] !== index) {
      const next = parent[index]!;
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const join = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot)
      parent[Math.max(leftRoot, rightRoot)] = Math.min(leftRoot, rightRoot);
  };
  const groupBy = (
    indices: number[],
    getKey: (index: number) => string | undefined,
  ): Map<string, number[]> => {
    const groups = new Map<string, number[]>();
    for (const index of indices) {
      const itemKey = getKey(index);
      if (itemKey === undefined) continue;
      const group = groups.get(itemKey) ?? [];
      group.push(index);
      groups.set(itemKey, group);
    }
    return groups;
  };
  const joinBuckets = (buckets: Map<string, number[]>): void => {
    for (const bucket of buckets.values()) {
      for (let offset = 1; offset < bucket.length; offset += 1) {
        join(bucket[0]!, bucket[offset]!);
      }
    }
  };

  // Rule 1: exact path within a case-insensitive repo.
  joinBuckets(
    groupBy(
      listings.map((_, index) => index),
      (index) => {
        const item = listings[index]!;
        return item.repo !== undefined && item.path !== undefined
          ? key(item.repo.toLowerCase(), item.path)
          : undefined;
      },
    ),
  );

  // Rule 2: a pathless ref can identify the single matching known path suffix.
  // Rule 1 already joined every listing at a path, so one index per name suffices.
  // Index known folder segments in reverse order per normalized repo and exact skill
  // name to avoid constructing every suffix string of a combined ref and path.
  const pathIndexByRepoName = new Map<string, RepoNamePathIndex>();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index]!;
    if (item.repo === undefined || item.path === undefined) continue;
    const repoNameKey = key(item.repo.toLowerCase(), item.name);
    let entry = pathIndexByRepoName.get(repoNameKey);
    if (entry === undefined) {
      entry = { trie: { children: new Map() } };
      pathIndexByRepoName.set(repoNameKey, entry);
    }
    if (item.path === ".") entry.rootMatch = index;
    const parts = item.path.split("/");
    let node = entry.trie;
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const segment = parts[partIndex]!;
      let child = node.children.get(segment);
      if (child === undefined) {
        child = { children: new Map() };
        node.children.set(segment, child);
      }
      node = child;
    }
    node.match = index;
  }
  const refBuckets = groupBy(
    listings.map((_, index) => index),
    (index) => {
      const item = listings[index]!;
      return item.repo !== undefined &&
        item.path === undefined &&
        item.refAndPath !== undefined
        ? key(item.repo.toLowerCase(), item.refAndPath, item.name)
        : undefined;
    },
  );
  joinBuckets(refBuckets);
  for (const [refKey, bucket] of refBuckets) {
    const [repo, ref, name] = JSON.parse(refKey) as [string, string, string];
    const entry = pathIndexByRepoName.get(key(repo, name));
    if (entry === undefined) continue;
    // A whole ref can also be a branch name for a root skill. If a
    // non-root suffix matches as well, the branch/path boundary is unknown.
    const rootMatch = ref ? entry.rootMatch : undefined;
    let match = rootMatch;
    let ambiguous = false;
    const refParts = ref.split("/");
    let node: ReversePathNode | undefined = entry.trie;
    // Trying every branch prefix exposes ambiguous branch/path boundaries.
    for (let index = refParts.length - 1; index >= 1; index -= 1) {
      node = node.children.get(refParts[index]!);
      if (node === undefined) break;
      const suffixMatch = node.match;
      if (suffixMatch === undefined) continue;
      if (match === undefined) {
        match = suffixMatch;
      } else if (match !== suffixMatch) {
        ambiguous = true;
        break;
      }
    }
    if (!ambiguous && match !== undefined) join(bucket[0]!, match);
  }

  // Rule 3: listings lacking both path forms can join one uniquely named group.
  const noPathByRepoName = groupBy(
    listings.map((_, index) => index),
    (index) => {
      const item = listings[index]!;
      return item.repo !== undefined &&
        item.path === undefined &&
        item.refAndPath === undefined
        ? key(item.repo.toLowerCase(), item.name)
        : undefined;
    },
  );
  const knownByRepoName = new Map<string, Set<number>>();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index]!;
    if (
      item.repo === undefined ||
      (item.path === undefined && item.refAndPath === undefined)
    )
      continue;
    const itemKey = key(item.repo.toLowerCase(), item.name);
    const roots = knownByRepoName.get(itemKey) ?? new Set<number>();
    roots.add(find(index));
    knownByRepoName.set(itemKey, roots);
  }
  for (const [repoNameKey, bucket] of noPathByRepoName) {
    const roots = knownByRepoName.get(repoNameKey) ?? new Set<number>();
    if (roots.size === 1) {
      const candidate = roots.values().next().value as number;
      for (const index of bucket) join(index, candidate);
    } else if (roots.size === 0) {
      for (let offset = 1; offset < bucket.length; offset += 1) {
        join(bucket[0]!, bucket[offset]!);
      }
    }
  }

  // Rule 4: repo-less hashes join a single known-repo group, when one exists.
  const repoLessHashes = groupBy(
    listings.map((_, index) => index),
    (index) => {
      const item = listings[index]!;
      return item.repo === undefined &&
        item.contentHash !== undefined &&
        item.contentHash !== ""
        ? item.contentHash
        : undefined;
    },
  );
  const knownByHash = new Map<string, Set<number>>();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index]!;
    if (
      item.repo === undefined ||
      item.contentHash === undefined ||
      item.contentHash === ""
    )
      continue;
    const roots = knownByHash.get(item.contentHash) ?? new Set<number>();
    roots.add(find(index));
    knownByHash.set(item.contentHash, roots);
  }
  for (const [hash, bucket] of repoLessHashes) {
    const knownRoots = knownByHash.get(hash) ?? new Set<number>();
    if (knownRoots.size === 1) {
      const candidate = knownRoots.values().next().value as number;
      for (const index of bucket) join(index, candidate);
    } else if (knownRoots.size === 0) {
      for (let offset = 1; offset < bucket.length; offset += 1) {
        join(bucket[0]!, bucket[offset]!);
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let index = 0; index < listings.length; index += 1) {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(index);
    groups.set(root, group);
  }

  const merged = [...groups.values()].map((indices) => {
    const sortedIndices = indices
      .slice()
      .sort(
        (left, right) =>
          compareFieldArrays(fieldsByIndex[left]!, fieldsByIndex[right]!) ||
          compare(dataKeys[left]!, dataKeys[right]!),
      );
    const sortedListings = sortedIndices.map((index) => listings[index]!);
    const sortedFields = sortedIndices.map((index) => fieldsByIndex[index]!);
    const known = sortedListings.find((item) => item.repo !== undefined);
    const paths = new Set(
      sortedListings.flatMap((item) =>
        item.repo === undefined ||
        item.repo.toLowerCase() !== known?.repo?.toLowerCase() ||
        item.path === undefined
          ? []
          : [item.path],
      ),
    );
    const origin =
      known === undefined
        ? null
        : {
            repo: known.repo!.toLowerCase(),
            ...(paths.size === 1
              ? { path: paths.values().next().value as string }
              : {}),
          };
    const sources = [
      ...new Set(sortedListings.map((item) => item.source)),
    ].sort(compare);
    const name = sortedListings[0]!.name;
    const signature = JSON.stringify(sortedFields);
    return {
      signature,
      fields: sortedFields,
      data: JSON.stringify(sortedIndices.map((index) => dataKeys[index]!)),
      value: {
        id: stableId(signature),
        name,
        origin,
        foundOn: sources,
        listings: sortedListings,
      },
    };
  });
  merged.sort((left, right) => {
    const a = left.fields;
    const b = right.fields;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      const order = compareFieldArrays(a[index]!, b[index]!);
      if (order !== 0) return order;
    }
    return a.length - b.length || compare(left.data, right.data);
  });
  const usedIds = new Map<string, number>();
  return merged.map(({ value }) => {
    const count = usedIds.get(value.id) ?? 0;
    usedIds.set(value.id, count + 1);
    return count === 0 ? value : { ...value, id: `${value.id}-${count + 1}` };
  });
}
