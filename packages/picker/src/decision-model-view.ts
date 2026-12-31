import { actionForm, el } from "./picker-view.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type ModelScreen = {
  receiver: { id: string; name: string; host: string };
  on: boolean;
  allowPrivate: boolean;
  hosted: boolean;
  example: {
    job: string;
    options: readonly {
      kind: "skill" | "tool" | "belt";
      name: string;
      description?: string;
    }[];
  };
  usage: {
    requests: number;
    inputTokens: number;
    estimatedCostUsd: number | null;
  } | null;
};

function count(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
}

function usageView(usage: ModelScreen["usage"]): ReturnType<typeof el>[] {
  if (usage === null) return [el("p", {}, "Not used yet")];
  count(usage.requests, "Requests");
  count(usage.inputTokens, "Input tokens");
  if (usage.estimatedCostUsd !== null) {
    count(usage.estimatedCostUsd, "Estimated cost");
  }
  const cost =
    usage.estimatedCostUsd === null
      ? "Cost not known"
      : usage.estimatedCostUsd === 0
        ? "Estimated cost: $0.00 USD"
        : usage.estimatedCostUsd < 0.01
          ? "Estimated cost: under $0.01 USD"
          : `Estimated cost: ${new Intl.NumberFormat("en-US", {
              style: "currency",
              currency: "USD",
            }).format(usage.estimatedCostUsd)} USD`;
  return [
    el("p", {}, `Requests: ${usage.requests}`),
    el("p", {}, `Input tokens: ${usage.inputTokens}`),
    el("p", {}, cost),
  ];
}

export function decisionModelView(
  s: ModelScreen,
  problem?: string,
): PickerView {
  const body = [
    el("p", {}, `Decision model: ${s.on ? "On" : "Off"}`),
    el("p", {}, `Receiver: ${s.receiver.name} (${s.receiver.host})`),
    el(
      "p",
      {},
      s.hosted
        ? "The job description and the short list leave this computer."
        : "The model runs on this computer.",
    ),
    el("p", {}, "File contents, keys and the conversation are never added."),
    el(
      "p",
      {},
      "The model only suggests. It never approves, trusts or overrides anything.",
    ),
    el("h2", {}, "Example of what is sent"),
    el("p", {}, s.example.job),
    el(
      "ul",
      {},
      ...s.example.options.map((option) =>
        el(
          "li",
          {},
          `${option.kind}: ${option.name}${option.description === undefined ? "" : ` — ${option.description}`}`,
        ),
      ),
    ),
  ];

  if (s.on) {
    body.push(
      el(
        "p",
        {},
        s.allowPrivate
          ? "Also sending private skills and belts."
          : "Private skills and belts are not sent.",
      ),
      el("p", {}, "Changing this means turning off and on again."),
      actionForm(
        "model-off",
        { confirm: "yes" },
        el("button", { type: "submit" }, "Turn off"),
      ),
    );
  } else {
    body.push(
      actionForm(
        "model-on",
        { receiver: s.receiver.id, host: s.receiver.host },
        el(
          "label",
          {},
          el("input", {
            type: "checkbox",
            name: "agree",
            value: "yes",
            required: true,
          }),
          "I agree to send the job description and short list to this receiver",
        ),
        el(
          "label",
          {},
          el("input", { type: "checkbox", name: "private", value: "yes" }),
          "Also send private skills and belts",
        ),
        el("button", { type: "submit" }, "Turn on"),
      ),
    );
  }

  body.push(el("h2", {}, "Usage"), ...usageView(s.usage));
  return {
    title: "Decision model",
    body,
    announcement: `Decision model is ${s.on ? "on" : "off"}${problem ? `. ${problem}` : ""}`,
  };
}

export function readModelConsent(
  values: ActionValues,
  receiver: { id: string; host: string },
): { ok: true; allowPrivate: boolean } | { ok: false; message: string } {
  if (values.receiver?.length !== 1 || values.receiver[0] !== receiver.id) {
    return { ok: false, message: "The decision model receiver changed." };
  }
  if (values.host?.length !== 1 || values.host[0] !== receiver.host) {
    return { ok: false, message: "The decision model host changed." };
  }
  if (values.agree?.length !== 1 || values.agree[0] !== "yes") {
    return {
      ok: false,
      message: "Agreement is required to turn on the decision model.",
    };
  }
  const privateValues = values.private;
  if (
    privateValues !== undefined &&
    !(privateValues.length === 1 && privateValues[0] === "yes")
  ) {
    return { ok: false, message: "The private items choice is invalid." };
  }
  return { ok: true, allowPrivate: privateValues !== undefined };
}

export function isTurnOffRequest(values: ActionValues): boolean {
  return (
    values.action?.length === 1 &&
    values.action[0] === "model-off" &&
    values.confirm?.length === 1 &&
    values.confirm[0] === "yes"
  );
}
