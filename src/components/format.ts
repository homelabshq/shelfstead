const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const dateTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
});

/** 21673012 -> "21.7M" */
export const formatCount = (value: number) => compact.format(value);

export const formatDateTime = (date: Date) => dateTime.format(date);

/** "2026-08", "2026-08-25" or "2026-08a" -> "Aug 2026" */
export function formatMonth(date: string): string {
  const [year, month] = date.split("-").map((part) => parseInt(part, 10));
  return new Date(year, month - 1).toLocaleString("en", {
    month: "short",
    year: "numeric",
  });
}

/** "40 s", "5 min", "2 h 10 min" or "1 d 4 h" */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(Math.ceil(seconds), 1)} s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}
