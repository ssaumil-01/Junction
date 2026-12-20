// Junction's own line icons: one colour, 24 px grid, 2 px round strokes. Always next to words, so hidden from screen readers.
const O = 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z';
const PATHS = {
  train: 'M7 3h10a3 3 0 0 1 3 3v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V6a3 3 0 0 1 3-3zM4 11h16M12 3v8M8 14.5h.01M16 14.5h.01M8.5 18 6 21M15.5 18l2.5 3',
  change: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  pin: 'M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  calendar: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4',
  clock: `${O}M12 7v5l3.5 2`,
  check: 'M5 12.5 9.5 17 19 7.5',
  ok: `${O}M8 12.3l2.8 2.8L16 9.6`,
  tight: 'M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9',
  warn: 'M12 4 2.8 20h18.4L12 4zM12 10v4.5M12 17.2h.01',
  miss: `${O}M9 9l6 6M15 9l-6 6`,
  left: 'M10 4H5v16h5M9 12h11M16 8l4 4-4 4',
  done: 'M6 21V4h11l-2.5 4L17 12H6',
  ban: `${O}M5.8 5.8l12.4 12.4`,
  divert: 'M3 12h6c4 0 4-6 8-6h3M17 3l3 3-3 3M9 12c4 0 4 6 8 6h3M17 15l3 3-3 3',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 21h4',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  share: 'M12 15V3M8 7l4-4 4 4M5 12v8h14v-8',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.5 4.5',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  walk: 'M13.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12.5 8.5 10.5 14l3.5 2.5 1 5M10.5 14l-3 7M12.5 8.5l-4 2-.5 3M12.5 8.5l2 3 3 1',
  cab: 'M4 16v-4l2-5h12l2 5v4zM4 12h16M7.5 19v-3M16.5 19v-3M10 4h4',
  ticket: 'M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4zM14 6v2.5M14 11v2M14 15.5V18',
  edit: 'M4 20l1-4L16 5l3 3L8 19z',
  stop: `${O}M9 9h6v6H9z`,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true" data-icon={name}>
      <path d={PATHS[name]} />
    </svg>
  );
}
