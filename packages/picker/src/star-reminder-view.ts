// Star reminder view for the plugin's own interface.
// Callers must never pass this text to the agent or return it as a tool result.

import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type ReminderMessage = { id: string; text: string; repo: string }; // repo is "owner/name"
export type ReminderMoment = {
  agentWorking: boolean;
  presence: "present" | "absent" | "unknown";
  turnedOff: boolean;
};
export type ReminderAnswer = "not-now" | "never";

const REPO_PART = /^[A-Za-z0-9._-]+$/;

export function repoPage(repo: string): string {
  if (typeof repo !== "string") {
    throw new TypeError("Repository must be an owner/name string");
  }
  const parts = repo.split("/");
  if (parts.length !== 2) {
    throw new TypeError("Repository must be in owner/name format");
  }
  const [owner, name] = parts;
  if (
    owner === "." ||
    owner === ".." ||
    name === "." ||
    name === ".." ||
    !REPO_PART.test(owner) ||
    !REPO_PART.test(name)
  ) {
    throw new TypeError("Repository owner and name contain invalid characters");
  }
  return `https://github.com/${owner}/${name}`;
}

export function mayShowReminder(
  message: ReminderMessage | null,
  moment: ReminderMoment,
): boolean {
  if (!message || typeof message !== "object") return false;
  if (!moment || typeof moment !== "object") return false;
  if (
    typeof message.id !== "string" ||
    message.id.length === 0 ||
    typeof message.text !== "string" ||
    message.text.length === 0 ||
    typeof message.repo !== "string"
  ) {
    return false;
  }
  try {
    repoPage(message.repo);
  } catch {
    return false;
  }
  return (
    moment.agentWorking === false &&
    moment.presence === "present" &&
    moment.turnedOff === false
  );
}

export function starReminderView(message: ReminderMessage): PickerView {
  const href = repoPage(message.repo);
  return {
    title: "Star on GitHub",
    body: [
      el("p", {}, message.text),
      el("a", { href }, "Star on GitHub"),
      actionForm(
        "reminder-not-now",
        { message: message.id, answer: "not-now" },
        el("button", { type: "submit" }, "Not now"),
      ),
      actionForm(
        "reminder-never",
        { message: message.id, answer: "never" },
        el("button", { type: "submit" }, "Don't ask again"),
      ),
    ],
    announcement: null,
  };
}

export function readReminderAnswer(
  values: ActionValues,
  message: ReminderMessage,
): ReminderAnswer | null {
  if (!values || typeof values !== "object") return null;
  if (!message || typeof message !== "object") return null;
  if (typeof message.id !== "string" || message.id.length === 0) return null;
  if (!Object.hasOwn(values, "message") || !Object.hasOwn(values, "answer")) {
    return null;
  }

  const submittedMessage = values.message;
  const submittedAnswer = values.answer;
  if (
    !Array.isArray(submittedMessage) ||
    submittedMessage.length !== 1 ||
    submittedMessage[0] !== message.id
  ) {
    return null;
  }
  if (!Array.isArray(submittedAnswer) || submittedAnswer.length !== 1) {
    return null;
  }

  const answer = submittedAnswer[0];
  if (answer === "not-now" || answer === "never") return answer;
  return null;
}
