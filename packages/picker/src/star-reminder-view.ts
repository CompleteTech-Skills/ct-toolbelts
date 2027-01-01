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

function parseRepo(repo: string): { fullName: string; href: string } {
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
  const fullName = `${owner}/${name}`;
  return { fullName, href: `https://github.com/${fullName}` };
}

export function repoPage(repo: string): string {
  return parseRepo(repo).href;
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
  const { fullName, href } = parseRepo(message.repo);
  const label = `Star ${fullName} on GitHub (opens in a new tab)`;
  return {
    title: "Star on GitHub",
    body: [
      el("p", {}, message.text),
      el(
        "p",
        {},
        "Repository: ",
        el("code", {}, fullName),
        ". Opens separately in a new tab.",
      ),
      el("a", { href, "aria-label": label }, `Star ${fullName} on GitHub`),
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
  if (answer !== "not-now" && answer !== "never") return null;

  if (Object.hasOwn(values, "action")) {
    const submittedAction = values.action;
    const expectedAction =
      answer === "not-now" ? "reminder-not-now" : "reminder-never";
    if (
      !Array.isArray(submittedAction) ||
      submittedAction.length !== 1 ||
      submittedAction[0] !== expectedAction
    ) {
      return null;
    }
  }

  return answer;
}
