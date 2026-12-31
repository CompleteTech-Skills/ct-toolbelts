import type { LoadScore } from "../../core/src/load-score.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
} from "./score-warning.ts";

type WarningAnnouncement = {
  key: string;
  text: string;
};

type ViewQueue = {
  rendered: boolean;
  pending: WarningAnnouncement | null;
  lastDeliveredKey: string | null;
};

export type WarningChangeAnnouncementQueue = {
  update(viewId: string, score: LoadScore, options: DescribeScoreOptions): void;
  markRendered(viewId: string): void;
  abandon(viewId: string): void;
};

export function createWarningChangeAnnouncementQueue(
  deliver: (viewId: string, text: string) => void,
): WarningChangeAnnouncementQueue {
  const views = new Map<string, ViewQueue>();

  function deliverIfChanged(viewId: string, view: ViewQueue): void {
    const announcement = view.pending;
    if (announcement === null) return;
    if (announcement.key !== view.lastDeliveredKey) {
      deliver(viewId, announcement.text);
      view.lastDeliveredKey = announcement.key;
    }
    view.pending = null;
  }

  return {
    update(viewId, score, options) {
      let view = views.get(viewId);
      if (view === undefined) {
        view = { rendered: false, pending: null, lastDeliveredKey: null };
        views.set(viewId, view);
      }

      const warning = describeScore(score, options);
      const text = scoreWarningText(warning);
      const announcement = {
        // Confirmation state is not included in the established warning copy,
        // but a change in it still needs a fresh delivery at the same score.
        key: JSON.stringify([text, warning.confirm]),
        text,
      };
      if (
        view.pending?.key === announcement.key ||
        (view.pending === null && view.lastDeliveredKey === announcement.key)
      ) {
        return;
      }
      view.pending = announcement;
      if (view.rendered) deliverIfChanged(viewId, view);
    },

    markRendered(viewId) {
      let view = views.get(viewId);
      if (view === undefined) {
        view = { rendered: true, pending: null, lastDeliveredKey: null };
        views.set(viewId, view);
        return;
      }
      view.rendered = true;
      deliverIfChanged(viewId, view);
    },

    abandon(viewId) {
      views.delete(viewId);
    },
  };
}
