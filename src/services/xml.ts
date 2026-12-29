const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

export function escapeXml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ESCAPES[char]);
}
