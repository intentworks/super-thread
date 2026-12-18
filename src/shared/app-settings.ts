import type { AppSettings } from "./domain";

export const MAX_WORK_THREAD_DOCUMENT_LENGTH = 2_000_000;

export const defaultAppSettings = (): AppSettings => ({
  workThreadTemplate: "## Goal\n\nWhat problem should this work solve, and what outcome do you want?\n\n## Scope\n\nWhat is in scope? What is out of scope?\n\n## Completion Criteria\n\nHow will you know the work is complete? What validation, reviews, or merges are required?\n",
  workThreadReminderDays: 3,
  workThreadStrongReminderDays: 7
});
