import { getSetting } from "./settings.js";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isValidTime = (value: string) => TIME.test(value);

/** The hours downloads may run, or null if they always may */
export function getDownloadHours(): { from: string; to: string } | null {
  const from = getSetting("downloadFrom");
  const to = getSetting("downloadTo");
  return from && to && from !== to ? { from, to } : null;
}

export function isDownloadTime(now = new Date()): boolean {
  const hours = getDownloadHours();
  if (!hours) return true;

  const time =
    String(now.getHours()).padStart(2, "0") +
    ":" +
    String(now.getMinutes()).padStart(2, "0");
  const { from, to } = hours;
  return from < to
    ? time >= from && time < to
    : time >= from || time < to; // Past midnight, e.g. 23:00 to 07:00
}
