import type { BotStateName } from "./layout";
import { t } from "../i18n/i18n";

export function moodName(mood: BotStateName): string {
  switch (mood) {
    case "idle": return t("Idle");
    case "working": return t("Working");
    case "thinking": return t("Thinking");
    case "searching": return t("Searching");
    case "approval": return t("Waiting for approval");
    case "question": return t("Asking a question");
    case "error": return t("Error");
    case "finished": return t("Finished");
    case "ratelimit": return t("Rate limited");
    case "sleeping": return t("Sleeping");
    case "dizzy": return t("Dizzy");
  }
}
