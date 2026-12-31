import { personIsPresent } from "../../src/adapter-contract.ts";
import type { ActionValues } from "../../../picker/src/picker-view.ts";
import {
  startReminderIdleDelivery,
  type ReminderIdleDeliveryOptions,
} from "../../../picker/src/reminder-idle-delivery.ts";
import {
  repoPage,
  type ReminderMessage,
} from "../../../picker/src/star-reminder-view.ts";
import {
  createPiBracketedPasteScreen,
  type PiScreen,
} from "./pi-bracketed-paste.ts";
import type { ScreenView } from "./screen.ts";

export type PiIdleReminderScreen = Pick<PiScreen, "render" | "handleInput">;

export type PiIdleReminderOptions = Omit<
  ReminderIdleDeliveryOptions,
  "show"
> & {
  /** Mount in the Pi terminal only. A null screen dismisses the reminder. */
  onScreenChange(screen: PiIdleReminderScreen | null): void | Promise<void>;
  openDestination(url: string): void | Promise<void>;
};

function reminderView(title: string, message: ReminderMessage): ScreenView {
  return {
    title,
    query: "",
    notices: [message.text],
    rows: [
      {
        id: "repository",
        text: message.repo,
        detail: "Opens separately on GitHub",
        selected: false,
      },
    ],
    actions: [
      { id: "star", label: title, enabled: true, confirm: false },
      { id: "not-now", label: "Not now", enabled: true, confirm: false },
      {
        id: "never",
        label: "Don't ask again",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

/** The host signals work resumption with markWorkStarted and disposes on exit. */
export function startPiIdleReminderActions(options: PiIdleReminderOptions) {
  const {
    onScreenChange,
    openDestination,
    getMessage,
    onError,
    adapter,
    isAgentWorking,
    isTurnedOff,
  } = options;
  let active: PiIdleReminderScreen | null = null;
  let cancelPendingMount: (() => void) | undefined;

  function report(error: unknown): void {
    try {
      onError?.(error);
    } catch {
      // An optional reminder must not interrupt the session.
    }
  }

  // Invalidate input immediately, but give the host only one change at a time.
  let hostScreen: PiIdleReminderScreen | null = null;
  let changing = false;
  const waiting: (() => void)[] = [];
  const settled: (() => void)[] = [];

  // The picker's checks preceded the wait for the previous host update.
  async function recheck(screen: PiIdleReminderScreen): Promise<boolean> {
    const idle = () =>
      active === screen && (!isAgentWorking || isAgentWorking() === false);
    if (!idle() || (await isTurnedOff()) !== false) return false;
    if (!idle() || !(await personIsPresent(adapter))) return false;
    return idle() && (await isTurnedOff()) === false;
  }

  async function changeScreen(
    mount: { screen: PiIdleReminderScreen; cancelled: Promise<void> } | null,
  ): Promise<void> {
    const next = mount?.screen ?? null;
    const queued = changing;
    if (queued) await new Promise<void>((resume) => waiting.push(resume));
    changing = true;
    try {
      if (next === hostScreen || (next && next !== active)) return;
      if (queued && mount) {
        // Only eligibility is interruptible. The host still owns the terminal
        // until its actual mount or clear callback settles.
        const eligible = await Promise.race([
          recheck(mount.screen),
          mount.cancelled,
        ]);
        if (next !== active) return;
        if (!eligible || (isAgentWorking && isAgentWorking() !== false)) {
          dismiss();
          return;
        }
      }
      if (next) cancelPendingMount = undefined;
      hostScreen = next;
      await onScreenChange(next);
    } finally {
      const resume = waiting.shift();
      if (resume) resume();
      else {
        changing = false;
        for (const resolve of settled.splice(0)) resolve();
      }
    }
  }

  function retire(): void {
    active = null;
    cancelPendingMount?.();
    cancelPendingMount = undefined;
  }

  function dismiss(values?: ActionValues): void {
    if (!active) return;
    retire();
    // The host may dispose synchronously when it unmounts the screen.
    if (values) void delivery.handleAnswer(values).catch(report);
    void changeScreen(null).catch(report);
  }

  const delivery = startReminderIdleDelivery({
    ...options,
    async getMessage() {
      // Keep the destination and both answers bound to the same snapshot.
      const message = await getMessage();
      return message && { ...message };
    },
    async show(view, message, cancelBeforeDisplay) {
      const destination = repoPage(message.repo);
      let opening = false;
      async function open(): Promise<void> {
        if (opening) return;
        opening = true;
        try {
          await openDestination(destination);
        } catch (error) {
          report(error);
        } finally {
          opening = false;
        }
      }

      const keyboard = createPiBracketedPasteScreen(
        reminderView(view.title, message),
        (event) => {
          // Escape may arrive after the paste handler's timeout.
          if (active !== screen) return;
          if (event.type === "close") {
            dismiss();
          } else if (event.type === "action") {
            if (event.actionId === "star") {
              void open();
            } else {
              dismiss({ message: [message.id], answer: [event.actionId] });
            }
          }
        },
      );

      // A host may retain an old screen across dismissal or replacement.
      let pendingEscape = false;
      const screen: PiIdleReminderScreen = {
        render: (width) => (active === screen ? keyboard.render(width) : []),
        handleInput(data) {
          if (active !== screen || !data) return;
          // A separate key after Escape cannot continue a paste marker.
          if (pendingEscape && !data.startsWith("[")) {
            dismiss();
            return;
          }
          pendingEscape = data === "\x1b" && !keyboard.hasPendingPaste();
          keyboard.handleInput(data);
        },
      };
      retire();
      active = screen;
      const cancelled = new Promise<void>((resolve) => {
        cancelPendingMount = () => {
          cancelBeforeDisplay();
          resolve();
        };
      });
      try {
        await changeScreen({ screen, cancelled });
      } catch (error) {
        if (active === screen) dismiss();
        throw error;
      }
    },
  });

  return {
    subscribed: delivery.subscribed,
    ...(!delivery.subscribed && { reason: delivery.reason }),
    markWorkStarted() {
      delivery.markWorkStarted();
      dismiss();
    },
    /** Safe to await inside onScreenChange, even during dismissal. */
    dispose() {
      const disposed = delivery.dispose();
      dismiss();
      return disposed;
    },
    /** After dispose(), await this outside onScreenChange before reusing the terminal. */
    waitForScreenUpdates(): Promise<void> {
      if (!changing) return Promise.resolve();
      return new Promise((resolve) => settled.push(resolve));
    },
  };
}
