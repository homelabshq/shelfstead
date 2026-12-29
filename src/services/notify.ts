import { getSetting } from "./settings.js";

/** Send a message to the configured ntfy topic (https://ntfy.sh) */
export async function sendNotification(
  title: string,
  message: string
): Promise<void> {
  const url = getSetting("notifyUrl");
  if (!url) return;

  const response = await fetch(url, {
    method: "POST",
    headers: { Title: title }, // Headers are ASCII only, so book names go in the body
    body: message,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Server answered ${response.status} ${response.statusText}`);
  }
}

/** Like sendNotification, for messages that must not hold anything up */
export function notify(title: string, message: string): void {
  sendNotification(title, message).catch((err: Error) =>
    console.error("Could not send notification:", err.message)
  );
}
