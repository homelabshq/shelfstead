// Shapes from Lucide (https://lucide.dev, ISC license), drawn on a 24px grid
const SHAPES = {
  search: ["m21 21-4.3-4.3", "M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16"],
  download: ["M12 3v12", "m7 10 5 5 5-5", "M5 21h14"],
  pause: ["M9 5v14", "M15 5v14"],
  play: ["m7 4 13 8-13 8z"],
  close: ["M18 6 6 18", "m6 6 12 12"],
  trash: ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 13h10l1-13", "M9 7V4h6v3"],
  refresh: ["M21 12a9 9 0 1 1-2.6-6.4L21 8", "M21 3v5h-5"],
  external: ["M15 3h6v6", "M10 14 21 3", "M18 13v7H4V6h7"],
  book: ["M12 7v14", "M3 5h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5v13h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3H3z"],
  library: ["M5 4v16", "M10 4v16", "m15 5 4 15"],
  plus: ["M12 5v14", "M5 12h14"],
  globe: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18", "M3 12h18", "M12 3c3 3 4 6 4 9s-1 6-4 9c-3-3-4-6-4-9s1-6 4-9"],
  link: ["M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19"],
  archive: ["M3 4h18v5H3z", "M5 9v11h14V9", "M10 13h4"],
  settings: ["M4 7h10", "M18 7h2", "M4 17h2", "M10 17h10", "M16 5v4", "M8 15v4"],
  check: ["m5 12 5 5 9-10"],
  files: ["M14 3H6v18h12V7z", "M14 3v4h4"],
};

export type IconName = keyof typeof SHAPES;

/** Decorative: always goes with a text */
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      class="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {SHAPES[name].map((d) => (
        <path d={d} />
      ))}
    </svg>
  );
}
