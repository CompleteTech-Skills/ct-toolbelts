import type {
  Availability,
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";

export type RecipientReasonRemainderGroup = {
  reason: UnavailableReason;
  label: string;
  skills: string[];
  servers: { name: string; tools: string[] }[];
  counts: { skills: number; servers: number; tools: number };
};

export type RecipientReasonIntersection = {
  reason: UnavailableReason;
  label: string;
  remainder: RecipientReasonRemainderGroup[];
  counts: { skills: number; servers: number; tools: number };
};

export type RecipientReasonIntersections = {
  label: "Breakdown of current evidence";
  groups: RecipientReasonIntersection[];
};

const reasonOrder: UnavailableReason[] = [
  "repo-no-access",
  "repo-not-checked",
  "server-without-address",
  "server-presence-not-checked",
];

const reasonLabels: Record<UnavailableReason, string> = {
  "repo-no-access": "Repository access unavailable",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

function remainderFor<T extends LoadableItem>(
  availability: Availability<T>,
  excludedReason: UnavailableReason,
): RecipientReasonRemainderGroup[] {
  const groups = new Map<UnavailableReason, RecipientReasonRemainderGroup>();
  for (const entry of availability.unavailable) {
    if (entry.reason === excludedReason) continue;
    let group = groups.get(entry.reason);
    if (group === undefined) {
      group = {
        reason: entry.reason,
        label: reasonLabels[entry.reason],
        skills: [],
        servers: [],
        counts: { skills: 0, servers: 0, tools: 0 },
      };
      groups.set(entry.reason, group);
    }
    if (entry.item.kind === "skill") {
      group.skills.push(entry.item.name);
      group.counts.skills += 1;
    } else {
      group.servers.push({ name: entry.item.server, tools: [...entry.tools] });
      group.counts.servers += 1;
      group.counts.tools += entry.tools.length;
    }
  }
  return reasonOrder.flatMap((reason) => {
    const group = groups.get(reason);
    return group === undefined ? [] : [group];
  });
}

/** Show what other recorded reasons remain in the current availability rows. */
export function recipientReasonIntersections<T extends LoadableItem>(
  availability: Availability<T>,
): RecipientReasonIntersections {
  const presentReasons = reasonOrder.filter((reason) =>
    availability.unavailable.some((entry) => entry.reason === reason),
  );
  return {
    label: "Breakdown of current evidence",
    groups: presentReasons.map((reason) => {
      const remainder = remainderFor(availability, reason);
      return {
        reason,
        label: reasonLabels[reason],
        remainder,
        counts: remainder.reduce(
          (total, group) => ({
            skills: total.skills + group.counts.skills,
            servers: total.servers + group.counts.servers,
            tools: total.tools + group.counts.tools,
          }),
          { skills: 0, servers: 0, tools: 0 },
        ),
      };
    }),
  };
}
