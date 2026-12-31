import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type OfferCounts = {
  readonly server: string;
  readonly kind: ServerOffer["kind"];
  readonly toolCount: number;
};

export type ServerSetupCounts = {
  readonly counts: {
    readonly offers: number;
    readonly programs: number;
    readonly addresses: number;
    readonly present: number;
    readonly blocked: number;
    readonly tools: number;
  };
  readonly offers: readonly OfferCounts[];
  readonly view: PickerView;
};

function count(n: number, noun: string, plural = noun + "s"): string {
  return `${n} ${n === 1 ? noun : plural}`;
}

function serverEffect(n: number, action: string): string {
  return `${count(n, "server would", "servers would each")} ${action}.`;
}

function offerRow({ server, kind, toolCount }: OfferCounts): ViewNode {
  const name = server.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
  const source = kind === "runs-program" ? "local program" : "HTTPS address";
  return el(
    "li",
    {},
    el("code", {}, name),
    ` (${source}) — ${count(toolCount, "named tool")}`,
  );
}

/** Preview each offer independently, even when servers share a source or tool name. */
export function serverSetupCounts(plan: ServerPlan): ServerSetupCounts {
  const offers: OfferCounts[] = [];
  let programs = 0;
  let addresses = 0;
  let tools = 0;
  for (const offer of plan.offers) {
    if (offer.kind === "runs-program") programs++;
    else addresses++;
    const toolCount = offer.tools.length;
    tools += toolCount;
    offers.push({ server: offer.server, kind: offer.kind, toolCount });
  }

  const present = plan.present.length;
  const blocked = plan.blocked.length;
  const summary = [
    offers.length === 0
      ? "No server offers to review."
      : `${count(offers.length, "server offer")} for ${count(tools, "named tool")}. Each server needs your approval.`,
  ];
  if (programs > 0)
    summary.push(serverEffect(programs, "run a program on this computer"));
  if (addresses > 0)
    summary.push(serverEffect(addresses, "contact an HTTPS address"));
  summary.push(
    `${count(present, "server")} already present. ${count(blocked, "blocked entry", "blocked entries")}.`,
  );

  const announcement = summary.join(" ");
  const body: ViewNode[] = [el("p", {}, announcement)];
  if (offers.length > 0) body.push(el("ul", {}, ...offers.map(offerRow)));

  return {
    counts: {
      offers: offers.length,
      programs,
      addresses,
      present,
      blocked,
      tools,
    },
    offers,
    view: { title: "Server setup preview", body, announcement },
  };
}
