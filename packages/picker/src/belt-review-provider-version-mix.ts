import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

const fullCommit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function groupBy<T, K>(rows: readonly T[], keyFor: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyFor(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

type SkillPin = {
  repo: string;
  path: string;
  item: ApprovalItem;
  status: string;
};

function skillPins(request: ApprovalRequest): SkillPin[] {
  const { ask, covered, blocked } = sortForApproval(request.items);
  const status = new Map<ApprovalItem, string>();
  for (const item of ask) status.set(item, "Needs approval");
  for (const item of covered) status.set(item, "Covered");
  for (const item of blocked) {
    status.set(
      item,
      item.decision.outcome === "paused" ? "Paused" : "Unverified",
    );
  }

  const pins: SkillPin[] = [];
  for (const item of request.items) {
    const origin = item.origin;
    if (
      item.kind !== "skill" ||
      origin?.kind !== "skill" ||
      !origin.repo.trim() ||
      !origin.path.trim() ||
      !fullCommit.test(item.version)
    )
      continue;
    pins.push({
      repo: origin.repo,
      path: origin.path,
      item,
      status: status.get(item)!,
    });
  }
  return pins;
}

function folderNode({ path, status, item }: SkillPin): ViewElement {
  return el(
    "li",
    {},
    el("code", {}, path),
    " — ",
    el("strong", {}, status),
    " · ",
    item.name,
    " · ",
    item.trust,
    " · ",
    item.flags.length ? `Flags — ${item.flags.join(", ")}` : "No flags",
  );
}

function repositoryNodes(pins: readonly SkillPin[]): ViewElement[] {
  const nodes: ViewElement[] = [];
  for (const [repo, rows] of groupBy(pins, (pin) => pin.repo)) {
    const commits = groupBy(rows, (pin) => pin.item.version);
    if (commits.size < 2) continue;
    const versions = [...commits].map(([commit, folders]) =>
      el(
        "li",
        {},
        "Commit ",
        el("code", {}, commit),
        el("ul", {}, ...folders.map(folderNode)),
      ),
    );
    nodes.push(el("h4", {}, el("code", {}, repo)), el("ul", {}, ...versions));
  }
  return nodes;
}

/** Compare original skill pins within each provider, in belt order per repository. */
export function beltReviewProviderVersionMixSection(
  request: ApprovalRequest,
): ViewElement | null {
  const labels = providerDisplayLabels(request.items);
  const providers = groupBy(skillPins(request), (pin) => pin.item.provider);
  const ordered = [...providers].sort(([a], [b]) => {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
  });
  const sections: ViewElement[] = [];
  for (const [provider, pins] of ordered) {
    const repositories = repositoryNodes(pins);
    if (repositories.length > 0) {
      sections.push(
        el("h3", {}, labels.get(providerGroupKey(provider))!),
        ...repositories,
      );
    }
  }
  return sections.length === 0
    ? null
    : el(
        "section",
        {},
        el("h2", {}, "Skill repositories with multiple commits"),
        ...sections,
      );
}

/** Keep the comparison outside both forms and pass all approval options through. */
export function beltReviewProviderVersionMixView(
  ...args: Parameters<typeof beltApprovalView>
): PickerView {
  const base = beltApprovalView(...args);
  const section = beltReviewProviderVersionMixSection(args[0]);
  if (!section) return base;
  return { ...base, body: [base.body[0], section, ...base.body.slice(1)] };
}
