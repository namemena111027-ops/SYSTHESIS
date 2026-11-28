import type { JSX, SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 18, ...rest }: P) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  ...rest,
});

export const Icon = {
  plus: (p: P) => (<svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>),
  send: (p: P) => (<svg {...base(p)}><path d="M12 19V5M6 11l6-6 6 6" /></svg>),
  stop: (p: P) => (<svg {...base(p)}><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" /></svg>),
  clip: (p: P) => (<svg {...base(p)}><path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" /></svg>),
  x: (p: P) => (<svg {...base(p)}><path d="M6 6l12 12M18 6L6 18" /></svg>),
  menu: (p: P) => (<svg {...base(p)}><path d="M4 7h16M4 12h16M4 17h16" /></svg>),
  search: (p: P) => (<svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>),
  chevron: (p: P) => (<svg {...base(p)}><path d="M9 6l6 6-6 6" /></svg>),
  chevronLeft: (p: P) => (<svg {...base(p)}><path d="M15 6l-6 6 6 6" /></svg>),
  chevronDown: (p: P) => (<svg {...base(p)}><path d="M6 9l6 6 6-6" /></svg>),
  more: (p: P) => (<svg {...base(p)}><circle cx="6" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="18" cy="12" r="1.2" fill="currentColor" /></svg>),
  copy: (p: P) => (<svg {...base(p)}><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>),
  check: (p: P) => (<svg {...base(p)}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>),
  refresh: (p: P) => (<svg {...base(p)}><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4.5h-4.5" /></svg>),
  edit: (p: P) => (<svg {...base(p)}><path d="M14.5 5.5l4 4L8 20H4v-4L14.5 5.5z" /></svg>),
  trash: (p: P) => (<svg {...base(p)}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>),
  pin: (p: P) => (<svg {...base(p)}><path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" /></svg>),
  archive: (p: P) => (<svg {...base(p)}><rect x="3" y="4" width="18" height="5" rx="1.5" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" /></svg>),
  download: (p: P) => (<svg {...base(p)}><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>),
  settings: (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>),
  memory: (p: P) => (<svg {...base(p)}><path d="M12 3a6 6 0 0 0-6 6c0 2.2 1.2 3.6 2 4.6.6.7 1 1.5 1 2.4v1h6v-1c0-.9.4-1.7 1-2.4.8-1 2-2.4 2-4.6a6 6 0 0 0-6-6zM9.5 20.5h5" /></svg>),
  gauge: (p: P) => (<svg {...base(p)}><path d="M4.9 18a8.5 8.5 0 1 1 14.2 0" /><path d="M12 13.5l4-4.5" /><circle cx="12" cy="14" r="1.4" fill="currentColor" /></svg>),
  flask: (p: P) => (<svg {...base(p)}><path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3M7.5 15h9" /></svg>),
  folder: (p: P) => (<svg {...base(p)}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></svg>),
  file: (p: P) => (<svg {...base(p)}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z" /><path d="M14 3v5h5" /></svg>),
  image: (p: P) => (<svg {...base(p)}><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-8 8" /></svg>),
  video: (p: P) => (<svg {...base(p)}><rect x="3" y="6" width="13" height="12" rx="2.5" /><path d="M16 10l5-3v10l-5-3" /></svg>),
  logout: (p: P) => (<svg {...base(p)}><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></svg>),
  sun: (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>),
  moon: (p: P) => (<svg {...base(p)}><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>),
  info: (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>),
  alert: (p: P) => (<svg {...base(p)}><path d="M12 4l9 16H3L12 4z" /><path d="M12 10v4M12 17h.01" /></svg>),
  checkCircle: (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.7 2.7L16 9.8" /></svg>),
  xCircle: (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></svg>),
  tool: (p: P) => (<svg {...base(p)}><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.1-.6-.6-2.1 2.5-2.5z" /></svg>),
  link: (p: P) => (<svg {...base(p)}><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>),
  table: (p: P) => (<svg {...base(p)}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M9 10v9" /></svg>),
  // mode icons
  bolt: (p: P) => (<svg {...base(p)}><path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" /></svg>),
  sparkle: (p: P) => (<svg {...base(p)}><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" /></svg>),
  brain: (p: P) => (<svg {...base(p)}><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 0V5.5A1.5 1.5 0 0 0 10.5 4H9zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 0" /></svg>),
  council: (p: P) => (<svg {...base(p)}><circle cx="12" cy="5.5" r="2.2" /><circle cx="5.5" cy="18" r="2.2" /><circle cx="18.5" cy="18" r="2.2" /><path d="M12 7.7v4.3M12 12l-5 4.3M12 12l5 4.3" /></svg>),
  palette: (p: P) => (<svg {...base(p)}><path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z" /><circle cx="7.5" cy="11" r="1.1" fill="currentColor" /><circle cx="10" cy="7" r="1.1" fill="currentColor" /><circle cx="15" cy="7.5" r="1.1" fill="currentColor" /></svg>),
  code: (p: P) => (<svg {...base(p)}><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></svg>),
  agent: (p: P) => (<svg {...base(p)}><rect x="3.5" y="3.5" width="7" height="7" rx="2" /><rect x="13.5" y="13.5" width="7" height="7" rx="3.5" /><path d="M10.5 7h4a3 3 0 0 1 3 3v3.5" /></svg>),
  shield: (p: P) => (<svg {...base(p)}><path d="M12 3l7 3v6c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6l7-3z" /><path d="M9 12l2 2 4-4" /></svg>),
  omega: (p: P) => (<svg {...base(p)}><path d="M5 19h4.2v-1.6A6.6 6.6 0 0 1 5.4 11a6.6 6.6 0 0 1 13.2 0 6.6 6.6 0 0 1-3.8 6.4V19H19" /></svg>),
  wave: (p: P) => (<svg {...base(p)}><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" /></svg>),
  offline: (p: P) => (<svg {...base(p)}><path d="M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 12.6a10 10 0 0 1 4.2-2.4M12 9.5c2.5 0 4.9 1 6.9 2.9M2 8.8a15 15 0 0 1 4-2.6M10.5 5.6A15 15 0 0 1 22 8.8" /><circle cx="12" cy="20" r="0.9" fill="currentColor" /></svg>),
  sliders: (p: P) => (<svg {...base(p)}><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>),
};

export function ModeIcon({ name, size }: { name: string; size?: number }) {
  const C = (Icon as Record<string, (p: P) => JSX.Element>)[name] ?? Icon.sparkle;
  return <C size={size} />;
}

/** SYNTHESIS Ω mark: an Ω drawn from converging strokes on an ink squircle. */
export function Mark({ className, size = 28 }: { className?: string; size?: number }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="var(--mark-bg)" />
      <path d="M17 46h9.5v-3.6C20.6 39.6 17 34 17 28a15 15 0 0 1 30 0c0 6-3.6 11.6-9.5 14.4V46H47" fill="none" stroke="var(--mark-ink)" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="32" cy="28" r="3.4" fill="var(--accent)" />
    </svg>
  );
}
