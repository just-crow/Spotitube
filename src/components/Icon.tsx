import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'home'
  | 'search'
  | 'library'
  | 'plus'
  | 'import'
  | 'heart'
  | 'heart-filled'
  | 'more'
  | 'play'
  | 'pause'
  | 'prev'
  | 'next'
  | 'shuffle'
  | 'repeat'
  | 'repeat-one'
  | 'queue'
  | 'lyrics'
  | 'volume'
  | 'volume-low'
  | 'mute'
  | 'download'
  | 'downloaded'
  | 'check'
  | 'close'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'external'
  | 'clock'
  | 'drag'
  | 'trash'
  | 'edit'
  | 'radio'
  | 'device'
  | 'music'
  | 'user'
  | 'sort'
  | 'grid'
  | 'list'
  | 'folder'
  | 'video'
  | 'arrow-left'
  | 'arrow-right'
  | 'settings'
  | 'info'
  | 'share'
  | 'people'
  | 'crown'
  | 'sparkle'
  | 'thumb-up'
  | 'thumb-down';

const paths: Record<IconName, ReactNode> = {
  home: <><path d="M3 10.8 12 3l9 7.8" /><path d="M5.5 9.5V21h13V9.5" /><path d="M9.5 21v-6h5v6" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
  library: <><path d="M4 3v18" /><path d="M9 3v18" /><path d="m14 4 6 16" /><path d="m17.5 3 3 9" /></>,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  import: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M4 19v2h16v-2" /></>,
  heart: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z" />,
  'heart-filled': <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z" fill="currentColor" stroke="none" />,
  more: <><circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" /></>,
  play: <path d="M7.5 4.3a1 1 0 0 1 1.5-.86l11 7.7a1 1 0 0 1 0 1.72l-11 7.7a1 1 0 0 1-1.5-.86Z" fill="currentColor" stroke="none" />,
  pause: <><rect x="6.5" y="4" width="3.8" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="13.7" y="4" width="3.8" height="16" rx="1" fill="currentColor" stroke="none" /></>,
  prev: <><path d="M19 5v14" /><path d="M6 5v14" /><path d="M17 12 8 5.5v13Z" fill="currentColor" stroke="none" /></>,
  next: <><path d="M5 5v14" /><path d="M18 5v14" /><path d="M7 12 16 5.5v13Z" fill="currentColor" stroke="none" /></>,
  shuffle: <><path d="M3 7h3c4 0 6 10 10 10h5" /><path d="m18 14 3 3-3 3" /><path d="M3 17h3c1.4 0 2.6-1.1 3.8-2.8" /><path d="M14 7.8C15 7.3 16 7 17 7h4" /><path d="m18 4 3 3-3 3" /></>,
  repeat: <><path d="m17 3 3 3-3 3" /><path d="M4 11V9a3 3 0 0 1 3-3h13" /><path d="m7 21-3-3 3-3" /><path d="M20 13v2a3 3 0 0 1-3 3H4" /></>,
  'repeat-one': <><path d="m17 3 3 3-3 3" /><path d="M4 11V9a3 3 0 0 1 3-3h13" /><path d="m7 21-3-3 3-3" /><path d="M20 13v2a3 3 0 0 1-3 3H4" /><path d="M11 10h1v5" /><path d="M10 15h3" /></>,
  queue: <><path d="M4 6h11" /><path d="M4 12h11" /><path d="M4 18h7" /><path d="m16 14 4 3-4 3Z" fill="currentColor" stroke="none" /></>,
  lyrics: <><path d="M5 5h14v10H9l-4 4Z" /><path d="M9 9h6" /><path d="M9 12h4" /></>,
  volume: <><path d="M11 5 6 9H3v6h3l5 4Z" /><path d="M15 9a4 4 0 0 1 0 6" /><path d="M17.5 6.5a8 8 0 0 1 0 11" /></>,
  'volume-low': <><path d="M11 5 6 9H3v6h3l5 4Z" /><path d="M15 9a4 4 0 0 1 0 6" /></>,
  mute: <><path d="M11 5 6 9H3v6h3l5 4Z" /><path d="m16 9 5 6" /><path d="m21 9-5 6" /></>,
  download: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M4 19h16" /></>,
  downloaded: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.7 2.7L16.5 9" /></>,
  check: <path d="m5 12 4.5 4.5L19 6.5" />,
  close: <><path d="m5 5 14 14" /><path d="m19 5-14 14" /></>,
  'chevron-left': <path d="m15 5-7 7 7 7" />,
  'chevron-right': <path d="m9 5 7 7-7 7" />,
  'chevron-down': <path d="m5 9 7 7 7-7" />,
  external: <><path d="M14 4h6v6" /><path d="m20 4-9 9" /><path d="M19 14v6H4V5h6" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  drag: <><circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none" /></>,
  trash: <><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="m6 7 1 14h10l1-14" /><path d="M10 11v6" /><path d="M14 11v6" /></>,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16Z" /><path d="m13.5 6.5 4 4" /></>,
  radio: <><circle cx="12" cy="12" r="2" /><path d="M7.8 7.8a6 6 0 0 0 0 8.4" /><path d="M16.2 7.8a6 6 0 0 1 0 8.4" /><path d="M4.9 4.9a10 10 0 0 0 0 14.2" /><path d="M19.1 4.9a10 10 0 0 1 0 14.2" /></>,
  device: <><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" /></>,
  music: <><path d="M9 18V5l10-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="16" cy="16" r="3" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  sort: <><path d="M4 6h16" /><path d="M4 12h10" /><path d="M4 18h5" /></>,
  grid: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
  list: <><path d="M9 6h11" /><path d="M9 12h11" /><path d="M9 18h11" /><circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" /></>,
  folder: <path d="M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
  video: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m10 9 5 3-5 3Z" fill="currentColor" stroke="none" /></>,
  'arrow-left': <><path d="M20 12H4" /><path d="m10 6-6 6 6 6" /></>,
  'arrow-right': <><path d="M4 12h16" /><path d="m14 6 6 6-6 6" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.1.4.3.8.6 1 .3.3.7.4 1.1.4h.09v4h-.09a1.7 1.7 0 0 0-1.7.6Z" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><circle cx="12" cy="7.5" r=".8" fill="currentColor" stroke="none" /></>,
  share: <><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.7 10.7 6.6-3.4" /><path d="m8.7 13.3 6.6 3.4" /></>,
  people: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5" /><circle cx="17.5" cy="9" r="2.5" /><path d="M16.2 15.1c2.4.3 4.3 1.8 5 4.9" /></>,
  crown: <><path d="m3 17 2.5-8L10 13l2-6 2 6 4.5-4L21 17Z" /><path d="M4 20h16" /></>,
  sparkle: <><path d="M12 3v4" /><path d="M12 17v4" /><path d="M3 12h4" /><path d="M17 12h4" /><path d="m5.6 5.6 2.8 2.8" /><path d="m15.6 15.6 2.8 2.8" /><path d="m18.4 5.6-2.8 2.8" /><path d="m8.4 15.6-2.8 2.8" /></>,
  'thumb-up': <><path d="M7 21v-9" /><path d="M7 12 12 3.5c1.2 0 2 .9 1.9 2L13.2 9H20a2 2 0 0 1 2 2.4l-1.1 7.2A2 2 0 0 1 18.9 20H8a1 1 0 0 1-1-1Z" /></>,
  'thumb-down': <><path d="M17 3v9" /><path d="M17 12 12 20.5c-1.2 0-2-.9-1.9-2l.7-3.5H4a2 2 0 0 1-2-2.4l1.1-7.2A2 2 0 0 1 5.1 4H16a1 1 0 0 1 1 1Z" /></>,
};

export function Icon({ name, size = 24, className = '', ...props }: { name: IconName; size?: number; className?: string } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  return (
    <svg
      className={'icon-svg ' + className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}
