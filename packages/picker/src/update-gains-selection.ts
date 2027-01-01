/** Review individual additions before presenting the normal belt update form. */
import { isDeepStrictEqual } from "node:util";
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  readBelt,
  type Belt,
  type BeltItem,
  type SkillItem,
  type ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type {
  BeltUpdateLibrary,
  BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "../../core/src/distinct-belt-update-offer.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";
import {
  originalMatchesReview,
  submitUpdateBelt,
  updateBeltView,
} from "./update-belt-screen.ts";

export const UPDATE_GAINS_ACTION = "update-gains-selection";

export type UpdateGainsOptions = {
  entry: LibraryEntry;
  belt: Belt;
  added: readonly BeltItem[];
  library: BeltUpdateLibrary;
  prompt(view: PickerView): ActionValues | null | Promise<ActionValues | null>;
};

function skillKey(item: SkillItem): string {
  return JSON.stringify(["skill", item.repo, item.path]);
}

function toolKey(server: string, name: string): string {
  return JSON.stringify(["tool", server, name]);
}

function describe(item: BeltItem): string {
  if (item.kind === "skill") {
    return `${item.name} — ${item.repo}/${item.path} at ${item.commit}`;
  }
  const tools = item.tools.map((tool) => `${tool.name} (${tool.fingerprint})`);
  return `${item.server} — ${tools.join(", ")} — ${item.package ?? item.url ?? "local server"}`;
}

type Gain = {
  key: string;
  label: string;
  server?: ToolServerItem;
};

function gainRows(belt: Belt, added: readonly BeltItem[]): Gain[] {
  const merged = mergeBeltItems(belt.items, added);
  // Tool gains carry their fingerprint but the origin lives on the merged server.
  const servers = new Map(
    merged.items
      .filter((item) => item.kind === "tool")
      .map((item) => [item.server, item]),
  );
  return merged.gainedItems.flatMap((item): Gain[] => {
    if (item.kind === "skill")
      return [{ key: skillKey(item), label: describe(item) }];
    const server = servers.get(item.server)!;
    return item.tools.map((tool) => ({
      key: toolKey(item.server, tool.name),
      label: describe({ ...server, tools: [tool] }),
      server,
    }));
  });
}

function selectionView(
  belt: Belt,
  gains: readonly Gain[],
  selected: ReadonlySet<string>,
): PickerView {
  return {
    title: "Choose additions",
    announcement: null,
    body: [
      el(
        "h2",
        {},
        `Original items in ${belt.name} ${belt.version} stay in the belt`,
      ),
      el("ul", {}, ...belt.items.map((item) => el("li", {}, describe(item)))),
      actionForm(
        UPDATE_GAINS_ACTION,
        {},
        el(
          "fieldset",
          {},
          el("legend", {}, "Choose additions to include"),
          ...gains.map((gain, index) => {
            const value = String(index);
            return el(
              "p",
              {},
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "selected",
                  value,
                  ...(selected.has(value) ? { checked: true } : {}),
                }),
                gain.label,
              ),
            );
          }),
        ),
        el(
          "button",
          { type: "submit", name: "choice", value: "review" },
          "Review proposal",
        ),
        el(
          "button",
          { type: "submit", name: "choice", value: "not-now" },
          "Not now",
        ),
      ),
    ],
  };
}

function emptyView(): PickerView {
  const message = "No additions selected. Nothing was saved.";
  return {
    title: "No additions selected",
    announcement: message,
    body: [
      actionForm(
        UPDATE_GAINS_ACTION,
        {},
        el("p", { role: "status" }, message),
        el(
          "button",
          { type: "submit", name: "choice", value: "back" },
          "Return to selection",
        ),
        el(
          "button",
          { type: "submit", name: "choice", value: "not-now" },
          "Not now",
        ),
      ),
    ],
  };
}

function chose(values: ActionValues | null, choice: string): boolean {
  return (
    values?.action?.length === 1 &&
    values.action[0] === UPDATE_GAINS_ACTION &&
    values.choice?.length === 1 &&
    values.choice[0] === choice
  );
}

/** Filter all occurrences of an omitted identity. Keep evidence of conflicts
 * with retained members for the update screen. */
function selectedAdditions(
  belt: Belt,
  added: readonly BeltItem[],
  gains: readonly Gain[],
  selected: ReadonlySet<string>,
): BeltItem[] {
  const excluded = new Set<string>();
  const servers = new Map<string, ToolServerItem>();
  for (const item of belt.items) {
    if (item.kind === "tool") servers.set(item.server, item);
  }
  gains.forEach(({ key, server }, index) => {
    if (!selected.has(String(index))) excluded.add(key);
    else if (server) servers.set(server.server, server);
  });

  const kept: BeltItem[] = [];
  const conflictingOrigins: ToolServerItem[] = [];
  for (const item of added) {
    if (item.kind === "skill") {
      if (!excluded.has(skillKey(item))) kept.push(item);
      continue;
    }
    const server = servers.get(item.server);
    if (!server) continue;
    const tools = item.tools.filter(
      (tool) => !excluded.has(toolKey(item.server, tool.name)),
    );
    if (!tools.length) continue;
    // Removing the first group must never promote a different origin.
    const sameOrigin =
      item.package === server.package && item.url === server.url;
    const group = { ...item, tools };
    if (sameOrigin) kept.push(group);
    else conflictingOrigins.push(group);
  }
  return [...kept, ...conflictingOrigins];
}

/** Each prompt answers only the view just shown. Form indexes refer to this
 * private snapshot, never to display labels or to a later session inventory. */
export async function reviewUpdateGains(
  options: UpdateGainsOptions,
): Promise<BeltUpdateResult> {
  const { prompt, library } = options;
  const entry = { ...options.entry };
  const parsed = readBelt(
    entry.text,
    entry.origin === "imported" ? "portable" : "local",
  );
  if (
    !parsed.ok ||
    parsed.belt.name !== entry.name ||
    parsed.belt.version !== entry.version ||
    !isDeepStrictEqual(parsed.belt, options.belt)
  ) {
    return { status: "changed" };
  }

  const belt = parsed.belt;
  const added = structuredClone(options.added);
  const gains = gainRows(belt, added);
  const cancelled = { status: "not-saved" } as const;
  if (!gains.length) return cancelled;
  const indexes = new Set(gains.map((_, index) => String(index)));
  let selected = indexes;
  while (true) {
    const values = await prompt(selectionView(belt, gains, selected));
    if (!values || !chose(values, "review")) return cancelled;
    const submitted = values.selected ?? [];
    if (
      !Array.isArray(submitted) ||
      submitted.some((value) => !indexes.has(value))
    ) {
      return cancelled;
    }
    selected = new Set(submitted);
    if (selected.size !== submitted.length) return cancelled;

    const offer = offerDistinctBeltUpdate(
      entry,
      belt,
      selectedAdditions(belt, added, gains, selected),
    );
    if (!offer) {
      if (chose(await prompt(emptyView()), "back")) continue;
      return cancelled;
    }

    let requiresFreshOffer = !(await originalMatchesReview(offer, library));
    let view = updateBeltView(offer, { requiresFreshOffer });
    while (true) {
      const answer = await prompt(view);
      if (!answer) return cancelled;
      const submission = await submitUpdateBelt(offer, belt, answer, library, {
        requiresFreshOffer,
        closeOnSave: true,
      });
      requiresFreshOffer = submission.requiresFreshOffer;
      const { result } = submission;
      if (result.status !== "invalid" && result.status !== "name-taken") {
        return result;
      }
      view = submission.view;
    }
  }
}
