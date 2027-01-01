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

type PrimitiveDataKind =
  "bigint" | "boolean" | "date" | "null" | "number" | "string" | "undefined";

type DataNode =
  | { kind: PrimitiveDataKind; value: string }
  | { kind: "array"; items: DataNode[] }
  | { kind: "null-prototype object" | "object"; entries: [string, DataNode][] };

type NormalizeFrame =
  | { type: "visit"; value: unknown; assign: (node: DataNode) => void }
  | { type: "finalize"; source: object; node: DataNode };

type CompareFrame =
  | { type: "node"; left: DataNode; right: DataNode }
  | {
      type: "entry";
      leftKey: string;
      rightKey: string;
      leftValue: DataNode;
      rightValue: DataNode;
    }
  | { type: "length"; diff: number }
  | { type: "equal"; left: DataNode; right: DataNode };

const DATA_KIND_ORDER: Record<DataNode["kind"], number> = {
  array: 0,
  bigint: 1,
  boolean: 2,
  date: 3,
  "null-prototype object": 4,
  number: 5,
  object: 6,
  string: 7,
  undefined: 8,
  null: 9,
};

// Normalize preserved data into a reusable structure without nested JSON escaping.
function normalizeData(root: unknown, cache: Map<object, DataNode>): DataNode {
  let result: DataNode | undefined;
  const ancestors = new Set<object>();
  const stack: NormalizeFrame[] = [
    {
      type: "visit",
      value: root,
      assign(node) {
        result = node;
      },
    },
  ];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.type === "finalize") {
      ancestors.delete(frame.source);
      cache.set(frame.source, frame.node);
      continue;
    }
    const { value, assign } = frame;
    if (value === null) {
      assign({ kind: "null", value: "null" });
      continue;
    }
    if (typeof value === "function" || typeof value === "symbol")
      throw new TypeError("Unsupported preserved listing data");
    if (typeof value !== "object") {
      assign({
        kind: typeof value as PrimitiveDataKind,
        value: Object.is(value, -0) ? "-0" : String(value),
      });
      continue;
    }
    if (ancestors.has(value)) throw new TypeError("Circular listing data");
    const cached = cache.get(value);
    if (cached !== undefined) {
      assign(cached);
      continue;
    }
    const prototype = Object.getPrototypeOf(value) as unknown;
    const names = Reflect.ownKeys(value);
    if (names.some((name) => typeof name !== "string"))
      throw new TypeError("Unsupported preserved listing data");
    if (prototype === Date.prototype) {
      if (names.length !== 0)
        throw new TypeError("Unsupported Date properties");
      const node: DataNode = {
        kind: "date",
        value: String(Date.prototype.getTime.call(value)),
      };
      cache.set(value, node);
      assign(node);
      continue;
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
    const childValues = new Map<string, unknown>();
    for (const name of properties) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name)!;
      if (!descriptor.enumerable || !("value" in descriptor))
        throw new TypeError("Unsupported preserved listing property");
      childValues.set(name, descriptor.value);
    }
    ancestors.add(value);
    if (array) {
      const items = new Array<DataNode>(value.length);
      const node: DataNode = { kind: "array", items };
      assign(node);
      stack.push({ type: "finalize", source: value, node });
      for (let index = value.length - 1; index >= 0; index -= 1) {
        const slot = index;
        stack.push({
          type: "visit",
          value: childValues.get(String(slot)),
          assign(child) {
            items[slot] = child;
          },
        });
      }
    } else {
      properties.sort(compare);
      const entries = new Array<[string, DataNode]>(properties.length);
      const node: DataNode = {
        kind: prototype === null ? "null-prototype object" : "object",
        entries,
      };
      assign(node);
      stack.push({ type: "finalize", source: value, node });
      for (let index = properties.length - 1; index >= 0; index -= 1) {
        const slot = index;
        const name = properties[slot]!;
        stack.push({
          type: "visit",
          value: childValues.get(name),
          assign(child) {
            entries[slot] = [name, child];
          },
        });
      }
    }
  }
  return result!;
}

function recordEqual(
  knownEqual: Map<DataNode, Set<DataNode>>,
  left: DataNode,
  right: DataNode,
): void {
  let seen = knownEqual.get(left);
  if (seen === undefined) {
    seen = new Set<DataNode>();
    knownEqual.set(left, seen);
  }
  seen.add(right);
}

function compareDataNodes(leftRoot: DataNode, rightRoot: DataNode): number {
  if (leftRoot === rightRoot) return 0;
  const knownEqual = new Map<DataNode, Set<DataNode>>();
  const stack: CompareFrame[] = [
    { type: "node", left: leftRoot, right: rightRoot },
  ];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.type === "length") {
      if (frame.diff !== 0) return frame.diff;
      continue;
    }
    if (frame.type === "equal") {
      recordEqual(knownEqual, frame.left, frame.right);
      continue;
    }
    if (frame.type === "entry") {
      const keyOrder = compare(frame.leftKey, frame.rightKey);
      if (keyOrder !== 0) return keyOrder;
      stack.push({
        type: "node",
        left: frame.leftValue,
        right: frame.rightValue,
      });
      continue;
    }
    const { left, right } = frame;
    if (left === right || knownEqual.get(left)?.has(right)) continue;
    const kindOrder = DATA_KIND_ORDER[left.kind] - DATA_KIND_ORDER[right.kind];
    if (kindOrder !== 0) return kindOrder;
    if (left.kind === "array" && right.kind === "array") {
      const limit = Math.min(left.items.length, right.items.length);
      if (left.items.length !== right.items.length) {
        stack.push({
          type: "length",
          diff: left.items.length - right.items.length,
        });
      } else {
        stack.push({ type: "equal", left, right });
      }
      for (let index = limit - 1; index >= 0; index -= 1) {
        stack.push({
          type: "node",
          left: left.items[index]!,
          right: right.items[index]!,
        });
      }
      continue;
    }
    if (
      (left.kind === "object" || left.kind === "null-prototype object") &&
      (right.kind === "object" || right.kind === "null-prototype object")
    ) {
      const limit = Math.min(left.entries.length, right.entries.length);
      if (left.entries.length !== right.entries.length) {
        stack.push({
          type: "length",
          diff: left.entries.length - right.entries.length,
        });
      } else {
        stack.push({ type: "equal", left, right });
      }
      for (let index = limit - 1; index >= 0; index -= 1) {
        const [leftKey, leftValue] = left.entries[index]!;
        const [rightKey, rightValue] = right.entries[index]!;
        stack.push({
          type: "entry",
          leftKey,
          rightKey,
          leftValue,
          rightValue,
        });
      }
      continue;
    }
    const valueOrder = compare(
      (left as { value: string }).value,
      (right as { value: string }).value,
    );
    if (valueOrder !== 0) return valueOrder;
  }
  return 0;
}

function compareDataNodeLists(
  left: readonly DataNode[],
  right: readonly DataNode[],
): number {
  const limit = Math.min(left.length, right.length);
  for (let index = 0; index < limit; index += 1) {
    const order = compareDataNodes(left[index]!, right[index]!);
    if (order !== 0) return order;
  }
  return left.length - right.length;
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
  // Reuse normalized nodes for sorting and group tie-breaking within this call only.
  const dataCache = new Map<object, DataNode>();
  const dataNodes = listings.map((listing) =>
    normalizeData(listing, dataCache),
  );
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

  // Rule 2: a pathless ref can identify the longest known path suffix.
  // Rule 1 already joined every listing at a path, so one index per name suffices.
  const byRepoPathName = new Map<string, number>();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index]!;
    if (item.repo === undefined || item.path === undefined) continue;
    byRepoPathName.set(
      key(item.repo.toLowerCase(), item.path, item.name),
      index,
    );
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
    const refParts = ref.split("/");
    const suffixMatches = new Set<number>();
    // Trying every branch prefix exposes ambiguous branch/path boundaries.
    for (let start = 1; start < refParts.length; start += 1) {
      const path = refParts.slice(start).join("/");
      const suffixMatch = byRepoPathName.get(key(repo, path, name));
      if (suffixMatch !== undefined) suffixMatches.add(suffixMatch);
    }
    // A whole ref can also be a branch name for a root skill. If a
    // non-root suffix matches as well, the branch/path boundary is unknown.
    const rootMatch = ref
      ? byRepoPathName.get(key(repo, ".", name))
      : undefined;
    if (
      rootMatch !== undefined &&
      suffixMatches.size > 0 &&
      [...suffixMatches].some((suffixMatch) => rootMatch !== suffixMatch)
    )
      continue;
    const match = suffixMatches.size === 1 ? [...suffixMatches][0] : rootMatch;
    if (match !== undefined) join(bucket[0]!, match);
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
          compareDataNodes(dataNodes[left]!, dataNodes[right]!),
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
      data: sortedIndices.map((index) => dataNodes[index]!),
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
    return a.length - b.length || compareDataNodeLists(left.data, right.data);
  });
  const usedIds = new Map<string, number>();
  return merged.map(({ value }) => {
    const count = usedIds.get(value.id) ?? 0;
    usedIds.set(value.id, count + 1);
    return count === 0 ? value : { ...value, id: `${value.id}-${count + 1}` };
  });
}
