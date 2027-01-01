import {
  fullListingName,
  isUnconfirmedHomeListing,
  stripUnsafe,
} from "../../connectors/src/connector-contract.ts";

export const CATEGORIES = [
  "software-development",
  "testing-and-quality",
  "security",
  "infrastructure",
  "data-and-analysis",
  "documents-and-files",
  "design-and-media",
  "writing-and-content",
  "research-and-search",
  "communication",
  "business-and-finance",
  "other",
] as const;

export type Category = (typeof CATEGORIES)[number];
export type FieldOrigin = "stated" | "worked-out";
export type Marked<T> = { value: T; origin: FieldOrigin };
export type Task = { verb: string; object: string };
export type IndexEntry = {
  id: string;
  name: string;
  /** Complete skills.sh home name verified before shortening the display. */
  identityName?: string;
  /** Original private displays, or false if only the exact ID was private. */
  privateHomeDisplay?: string | string[] | false;
  description?: string;
  version?: string;
  kind: Marked<"skill" | "tool" | "belt">;
  tasks?: Marked<Task[]>;
  category?: Marked<Category>;
  useCases?: Marked<string[]>;
  provider?: Marked<string>;
  sources: Marked<string[]>;
  sourceTags?: string[];
  sourceCategories?: string[];
  private: boolean;
  mayBeSaved: boolean;
};
export type ListingForIndex = {
  name: string;
  identityName?: string;
  listingUrl: string;
  sources: string[];
  description?: string;
  provider?: string;
  repo?: string;
  path?: string;
  version?: string;
  tags?: string[];
  categories?: string[];
};

const MAX_LIST = 20;
const MAX_ID_LENGTH = 500;
const MAX_NAME_LENGTH = 200;
const SKILLS_SH_HOME = "https://skills.sh/";
export const MISSING_HOME_NAME =
  "This skills.sh result has only a display prefix. A fresh search is needed.";
export const LEGACY_HOME_ID = `skill:${JSON.stringify(["url", SKILLS_SH_HOME])}`;
const HOME_ID_START = `skill:["home","${SKILLS_SH_HOME}",`;
const HOME_PREFIX_ID = "skill:home-prefix:";
const origins = ["stated", "worked-out"] as const;
const kinds = ["skill", "tool", "belt"] as const;
const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const fields = new Set([
  "id",
  "name",
  "identityName",
  "privateHomeDisplay",
  "description",
  "version",
  "kind",
  "tasks",
  "category",
  "useCases",
  "provider",
  "sources",
  "sourceTags",
  "sourceCategories",
  "private",
  "mayBeSaved",
]);

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key))
      throw new TypeError(`${field} has unknown key ${key}`);
  }
}

function stringValue(value: unknown, field: string, max: number): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > max
  ) {
    throw new TypeError(
      `${field} must be a non-empty string of at most ${max} characters`,
    );
  }
  return value;
}

function requireDense(value: unknown[], field: string): void {
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index))
      throw new TypeError(`${field}[${index}] is missing`);
  }
}

function stringList(
  value: unknown,
  field: string,
  max: number,
  allowEmpty = false,
): string[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_LIST ||
    (!allowEmpty && value.length === 0)
  ) {
    throw new TypeError(
      `${field} must be a ${allowEmpty ? "list" : "non-empty list"} of at most ${MAX_LIST} values`,
    );
  }
  requireDense(value, field);
  return value.map((item, index) =>
    stringValue(item, `${field}[${index}]`, max),
  );
}

function marked<T>(
  value: unknown,
  field: string,
  parseValue: (input: unknown, name: string) => T,
): Marked<T> {
  const record = object(value, field);
  exactKeys(record, ["value", "origin"], field);
  if (!Object.hasOwn(record, "value"))
    throw new TypeError(`${field}.value is required`);
  if (!origins.includes(record.origin as FieldOrigin)) {
    throw new TypeError(`${field}.origin is invalid`);
  }
  return {
    value: parseValue(record.value, `${field}.value`),
    origin: record.origin as FieldOrigin,
  };
}

function parseTasks(value: unknown, field: string): Task[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST) {
    throw new TypeError(`${field} must contain 1 to ${MAX_LIST} tasks`);
  }
  requireDense(value, field);
  return value.map((item, index) => {
    const taskField = `${field}[${index}]`;
    const task = object(item, taskField);
    exactKeys(task, ["verb", "object"], taskField);
    const verb = stringValue(task.verb, `${taskField}.verb`, 120);
    if (!/^[a-z]+$/.test(verb))
      throw new TypeError(`${taskField}.verb must be one lowercase word`);
    return {
      verb,
      object: stringValue(task.object, `${taskField}.object`, 120),
    };
  });
}

export function checkIndexEntry(value: unknown): IndexEntry {
  const input = object(value, "entry");
  exactKeys(input, [...fields], "entry");
  for (const field of [
    "id",
    "name",
    "kind",
    "sources",
    "private",
    "mayBeSaved",
  ]) {
    if (!Object.hasOwn(input, field))
      throw new TypeError(`entry.${field} is required`);
  }

  const result: IndexEntry = {
    id: stringValue(input.id, "id", MAX_ID_LENGTH),
    name: stringValue(input.name, "name", MAX_NAME_LENGTH),
    kind: marked(input.kind, "kind", (item, field) => {
      if (!kinds.includes(item as (typeof kinds)[number]))
        throw new TypeError(`${field} is invalid`);
      return item as "skill" | "tool" | "belt";
    }),
    sources: marked(input.sources, "sources", (item, field) =>
      stringList(item, field, 120),
    ),
    private: booleanValue(input.private, "private"),
    mayBeSaved: booleanValue(input.mayBeSaved, "mayBeSaved"),
  };

  if (Object.hasOwn(input, "identityName")) {
    const name = stringValue(input.identityName, "identityName", MAX_ID_LENGTH);
    // Copying an entry under a different key must not certify the new ID.
    if (
      result.kind.value === "skill" &&
      name === fullListingName(name) &&
      result.id === homeId(name)
    )
      result.identityName = name;
  }
  if (Object.hasOwn(input, "privateHomeDisplay")) {
    const display = checkedHomeDisplay(input.privateHomeDisplay, result);
    if (display !== undefined) result.privateHomeDisplay = display;
  }
  if (Object.hasOwn(input, "description"))
    result.description = stringValue(input.description, "description", 2000);
  if (Object.hasOwn(input, "version"))
    result.version = stringValue(input.version, "version", 120);
  if (Object.hasOwn(input, "provider")) {
    result.provider = marked(input.provider, "provider", (item, field) =>
      stringValue(item, field, 120),
    );
  }
  if (Object.hasOwn(input, "tasks"))
    result.tasks = marked(input.tasks, "tasks", parseTasks);
  if (Object.hasOwn(input, "category")) {
    result.category = marked(input.category, "category", (item, field) => {
      if (typeof item !== "string" || !categorySet.has(item))
        throw new TypeError(`${field} is invalid`);
      return item as Category;
    });
  }
  if (Object.hasOwn(input, "useCases")) {
    result.useCases = marked(input.useCases, "useCases", (item, field) =>
      stringList(item, field, 120),
    );
  }
  if (Object.hasOwn(input, "sourceTags"))
    result.sourceTags = stringList(input.sourceTags, "sourceTags", 120, true);
  if (Object.hasOwn(input, "sourceCategories"))
    result.sourceCategories = stringList(
      input.sourceCategories,
      "sourceCategories",
      120,
      true,
    );
  return result;
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== "boolean")
    throw new TypeError(`${field} must be a boolean`);
  return value;
}

function shorten(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  return listingTextPrefix(value, max).text || undefined;
}

type ListingTextPrefix = {
  text: string;
  surrogateBoundaryAdjusted: boolean;
};

export function listingTextPrefix(
  value: string,
  max: number,
): ListingTextPrefix {
  const prefix = boundedPrefix(value, max);
  return prefix.text.trim().length > 0
    ? prefix
    : boundedPrefix(value.trimStart(), max);
}

function boundedPrefix(value: string, max: number): ListingTextPrefix {
  if (value.length <= max)
    return { text: value, surrogateBoundaryAdjusted: false };
  const last = value.charCodeAt(max - 1);
  const next = value.charCodeAt(max);
  const surrogateBoundaryAdjusted =
    last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return {
    text: value.slice(0, surrogateBoundaryAdjusted ? max - 1 : max),
    surrogateBoundaryAdjusted,
  };
}

function homeId(name: string, identityName?: string): string {
  return `skill:${JSON.stringify(["home", SKILLS_SH_HOME, fullListingName(name, identityName)])}`;
}

function storedHomeName(id: string): string | undefined {
  if (!id.startsWith(HOME_ID_START)) return undefined;
  try {
    const parts: unknown = JSON.parse(id.slice("skill:".length));
    if (
      Array.isArray(parts) &&
      parts.length === 3 &&
      typeof parts[2] === "string"
    )
      return parts[2];
  } catch {
    // Index IDs outside the listing converter are opaque strings.
  }
  return undefined;
}

function hasSkillsShSource(sources: readonly string[]): boolean {
  return sources.some(
    (source) =>
      typeof source === "string" && stripUnsafe(source).trim() === "skills.sh",
  );
}

export function usesHomeName(listing: ListingForIndex): boolean {
  return (
    !(listing.repo && listing.path) &&
    listing.listingUrl === SKILLS_SH_HOME &&
    typeof listing.name === "string" &&
    Array.isArray(listing.sources) &&
    hasSkillsShSource(listing.sources)
  );
}

export function listingEntryId(listing: ListingForIndex): string {
  if (listing.repo && listing.path) {
    return `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`;
  }
  // Bare domains share the skills.sh home URL. Use the full listing name
  // before shortening display text, even when only one result was returned.
  if (usesHomeName(listing)) {
    return homeId(listing.name, listing.identityName);
  }
  return `skill:${JSON.stringify(["url", listing.listingUrl])}`;
}

// A batch may have removed any amount of whitespace from a shortened name.
// Below the display boundary only a matching long ID reveals the ambiguity.
export function trimmedHomeDisplays(
  entries: Iterable<IndexEntry>,
): Set<string> {
  const displays = new Set<string>();
  for (const entry of entries) {
    if (entry.kind.value !== "skill") continue;
    if (isLegacyHomePrefix(entry)) {
      displays.add(fullListingName(entry.name));
      continue;
    }
    const name = storedHomeName(entry.id);
    if (name === undefined || name.length <= MAX_NAME_LENGTH) continue;
    const display = shorten(fullListingName(name), MAX_NAME_LENGTH)?.trimEnd();
    if (display && display.length < MAX_NAME_LENGTH - 1) displays.add(display);
  }
  return displays;
}

export function upgradeLegacyListing(
  entry: IndexEntry,
  confirmed = false,
  displays?: ReadonlySet<string>,
): IndexEntry {
  if (entry.kind.value !== "skill") return entry;
  if (entry.id !== LEGACY_HOME_ID) {
    // Earlier named IDs used the uncleaned name. Read it from the ID,
    // since the display field may have lost the end of the name.
    const name = storedHomeName(entry.id);
    if (name === undefined) return entry;
    const clean = fullListingName(name);
    // An older key longer than the display is proof even when cleaning it
    // yields a name short enough to look like a legacy batch result.
    if (!clean) return entry;
    if (entry.identityName === clean && name === clean) return entry;
    if (confirmed || name.length > MAX_NAME_LENGTH) {
      return { ...entry, id: homeId(clean), identityName: clean };
    }
    if (name.length >= MAX_NAME_LENGTH - 1 || displays?.has(clean)) {
      return { ...entry, id: HOME_PREFIX_ID + entry.name };
    }
    return name !== clean ? { ...entry, id: homeId(clean) } : entry;
  }
  if (!hasSkillsShSource(entry.sources.value)) return entry;

  // shorten can stop one code unit early to avoid splitting a surrogate pair.
  // Keep unresolved display text apart from both full IDs and other sites.
  if (
    entry.name.length >= MAX_NAME_LENGTH - 1 ||
    displays?.has(fullListingName(entry.name))
  ) {
    return { ...entry, id: HOME_PREFIX_ID + entry.name };
  }
  const id = homeId(entry.name);
  return id.length <= MAX_ID_LENGTH ? { ...entry, id } : entry;
}

export function isHomeListing(entry: IndexEntry): boolean {
  return (
    isLegacyHomePrefix(entry) ||
    (entry.kind.value === "skill" && storedHomeName(entry.id) !== undefined)
  );
}

export function isLegacyHomePrefix(entry: IndexEntry): boolean {
  return (
    entry.kind.value === "skill" && entry.id === HOME_PREFIX_ID + entry.name
  );
}

/** Return the bounded text that could have served as a legacy display. */
export function legacyHomeDisplay(entry: IndexEntry): string | undefined {
  if (entry.kind.value !== "skill") return undefined;
  if (isLegacyHomePrefix(entry)) return entry.name;
  const name = storedHomeName(entry.id);
  return name !== undefined && name.length <= MAX_NAME_LENGTH
    ? name
    : undefined;
}

export function sameHomeDisplay(display: string, entry: IndexEntry): boolean {
  const name = legacyHomeDisplay(entry);
  return (
    name !== undefined && fullListingName(display) === fullListingName(name)
  );
}

export function checkedHomeDisplay(
  value: unknown,
  entry: IndexEntry,
): IndexEntry["privateHomeDisplay"] {
  if (value === undefined || !entry.private || !isHomeListing(entry))
    return undefined;
  if (value === false) return false;
  const candidates = Array.isArray(value) ? value : [value];
  const valid = candidates.filter(
    (name): name is string =>
      typeof name === "string" &&
      name.length <= MAX_NAME_LENGTH &&
      sameHomeDisplay(name, entry),
  );
  return valid.length > 1 ? [...new Set(valid)] : valid[0];
}

// An exact restriction can outlive the original padding. Any leading space
// count could have reduced the old display limit to the cleaned prefix.
export function possibleHomeId(id: string, display: string): boolean {
  return (
    id.length <= MAX_ID_LENGTH &&
    storedHomeName(id)?.startsWith(fullListingName(display)) === true
  );
}

// Compare against the same display limit that shortened the old name.
// Group by the space left after leading whitespace, so each full name
// normally needs just one prefix lookup, regardless of the number of scopes.
export function indexLegacyHomePrefixes(
  prefixes: Iterable<string>,
): (id: string) => string[] {
  const exact = new Map<string, string[]>();
  const byLimit = new Map<number, Map<string, string[]>>();
  const add = (names: Map<string, string[]>, key: string, prefix: string) => {
    const matches = names.get(key) ?? [];
    matches.push(prefix);
    names.set(key, matches);
  };
  for (const prefix of prefixes) {
    add(exact, homeId(prefix), prefix);
    // A refresh can have only old displays on both sides. The batch
    // converter trimmed the same bounded text that direct saves retained.
    add(exact, HOME_PREFIX_ID + fullListingName(prefix), prefix);
    const start = stripUnsafe(prefix).trimStart();
    const limit = MAX_NAME_LENGTH - (prefix.length - start.length);
    const names = byLimit.get(limit) ?? new Map<string, string[]>();
    add(names, start, prefix);
    byLimit.set(limit, names);
  }
  return (id) => {
    const key = id.startsWith(HOME_PREFIX_ID)
      ? HOME_PREFIX_ID + fullListingName(id.slice(HOME_PREFIX_ID.length))
      : id;
    const matches = new Set(exact.get(key));
    const name = storedHomeName(id);
    if (name !== undefined) {
      for (const [limit, names] of byLimit) {
        const display = shorten(name, limit);
        if (display === undefined) continue;
        // Direct saves retained the bounded text. Batches trimmed it again.
        for (const key of [display, display.trimEnd()]) {
          for (const prefix of names.get(key) ?? []) matches.add(prefix);
        }
      }
    }
    return [...matches];
  };
}

export function legacyHomeMatcher(
  prefixes: Set<string>,
): (id: string) => boolean {
  if (prefixes.size === 0) return () => false;
  const find = indexLegacyHomePrefixes(prefixes);
  return (id) => find(id).length > 0;
}

export function entryFromListing(
  listing: ListingForIndex,
  options: { mayBeSaved: boolean; private?: boolean },
): IndexEntry {
  // Direct raw names can be exactly 199 or 200 units. A connector row
  // passed through with its source label has already been display-bounded.
  if (
    ("source" in listing || "scores" in listing) &&
    usesHomeName(listing) &&
    isUnconfirmedHomeListing(listing)
  )
    throw new TypeError(MISSING_HOME_NAME);
  const category =
    listing.categories?.length === 1 &&
    listing.categories[0] !== "other" &&
    categorySet.has(listing.categories[0] ?? "")
      ? (listing.categories[0] as Category)
      : undefined;
  const entry: IndexEntry = {
    id: listingEntryId(listing),
    name: shorten(listing.name, MAX_NAME_LENGTH)!,
    kind: { value: "skill", origin: "stated" },
    sources: { value: listing.sources, origin: "stated" },
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved,
  };
  if (usesHomeName(listing))
    entry.identityName = fullListingName(listing.name, listing.identityName);
  const description = shorten(listing.description, 2000);
  const version = shorten(listing.version, 120);
  const provider = shorten(listing.provider, 120);
  if (description !== undefined) entry.description = description;
  if (version !== undefined) entry.version = version;
  if (provider !== undefined)
    entry.provider = { value: provider, origin: "stated" };
  if (category !== undefined)
    entry.category = { value: category, origin: "stated" };
  if (listing.tags !== undefined) entry.sourceTags = listing.tags;
  if (listing.categories !== undefined)
    entry.sourceCategories = listing.categories;
  return checkIndexEntry(entry);
}

export function taskText(task: Task): string {
  return `${task.verb} ${task.object}`;
}
