import { actionForm, el } from "./picker-view.ts";
import type { ActionValues, ViewElement } from "./picker-view.ts";

export type RetainedItem = {
  id: string;
  kind: "skill" | "tool";
  name: string;
  tokens: number;
  estimated?: boolean;
};

export type ItemInSession = RetainedItem & {
  loaded: boolean;
  inContext: boolean;
  definitionInContext?: boolean;
};

export type NewSessionSupport =
  { supported: true } | { supported: false; reason: string };

function sortedChecked<T extends RetainedItem>(items: readonly T[]): T[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (!Number.isFinite(item.tokens) || item.tokens < 0) {
      throw new RangeError("Item tokens must be a finite, non-negative number");
    }
    if (ids.has(item.id)) {
      throw new RangeError(`Repeated item id: ${item.id}`);
    }
    ids.add(item.id);
  }
  return [...items].sort(
    (left, right) =>
      right.tokens - left.tokens ||
      (left.name < right.name ? -1 : left.name > right.name ? 1 : 0) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
}

export function findRetained(items: readonly ItemInSession[]): RetainedItem[] {
  const checked = sortedChecked(items);
  return checked
    .filter(
      (item) =>
        !item.loaded &&
        item.inContext &&
        !(item.kind === "tool" && item.definitionInContext === false),
    )
    .map(({ id, kind, name, tokens, estimated }) => ({
      id,
      kind,
      name,
      tokens,
      ...(estimated === undefined ? {} : { estimated }),
    }));
}

type DisambiguatedItem = {
  item: RetainedItem;
  suffix: string;
};

function disambiguateRetained(
  sorted: readonly RetainedItem[],
): DisambiguatedItem[] {
  const counts = new Map<RetainedItem["kind"], Map<string, number>>();
  for (const item of sorted) {
    let byName = counts.get(item.kind);
    if (!byName) {
      byName = new Map<string, number>();
      counts.set(item.kind, byName);
    }
    byName.set(item.name, (byName.get(item.name) ?? 0) + 1);
  }

  const seen = new Map<RetainedItem["kind"], Map<string, number>>();
  return sorted.map((item) => {
    const total = counts.get(item.kind)?.get(item.name) ?? 1;
    if (total <= 1) {
      return { item, suffix: "" };
    }
    let byName = seen.get(item.kind);
    if (!byName) {
      byName = new Map<string, number>();
      seen.set(item.kind, byName);
    }
    const index = (byName.get(item.name) ?? 0) + 1;
    byName.set(item.name, index);
    return { item, suffix: ` (${index} of ${total})` };
  });
}

export function retainedSection(
  items: readonly RetainedItem[],
  newSession: NewSessionSupport,
): ViewElement | null {
  const sorted = sortedChecked(items);
  if (sorted.length === 0) return null;

  const totalTokens = sorted.reduce((sum, item) => sum + item.tokens, 0);
  const rows = disambiguateRetained(sorted).map(({ item, suffix }) =>
    el(
      "li",
      {},
      suffix
        ? el("strong", {}, item.kind, ": ", item.name, suffix)
        : el("strong", {}, item.kind, ": ", item.name),
      el(
        "p",
        {},
        item.estimated === false
          ? `${item.tokens} tokens (reported)`
          : `about ${item.tokens} tokens (estimate)`,
      ),
      el("p", {}, "Unloaded, still in context"),
    ),
  );
  const newSessionContent = newSession.supported
    ? actionForm(
        "new-session",
        { confirm: "yes" },
        el("button", { type: "submit" }, "Start a new session"),
        el("p", {}, "The new session starts without this conversation."),
      )
    : el(
        "div",
        {},
        el("p", {}, newSession.reason),
        el("p", {}, "Start a new session in your agent."),
      );

  return el(
    "section",
    {},
    el("h2", {}, "Still in the conversation"),
    el(
      "p",
      {},
      "These items were unloaded, still use context and still count in the load score until a new session starts.",
    ),
    el(
      "p",
      {},
      `A new session would clear an estimated ${totalTokens} ${totalTokens === 1 ? "token" : "tokens"} from these items.`,
    ),
    el("ul", {}, ...rows),
    newSessionContent,
  );
}

export function retainedAnnouncement(
  items: readonly RetainedItem[],
): string | null {
  const sorted = sortedChecked(items);
  if (sorted.length === 0) return null;
  return `Still in the conversation: ${sorted
    .map(({ kind, name }) => `${kind} ${name}`)
    .join(
      ", ",
    )}. These unloaded items still use context and count in the load score.`;
}

export function isNewSessionRequest(values: ActionValues): boolean {
  return values.confirm?.length === 1 && values.confirm[0] === "yes";
}
