/** Набор простых векторных значков (без внешних библиотек). */

import type { JSX } from 'react';
import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 18, children, ...rest }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
      {children}
    </svg>
  );
}

export const IconPlay = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconPause = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="6" y="4.5" width="4.2" height="15" rx="1" fill="currentColor" stroke="none" />
    <rect x="13.8" y="4.5" width="4.2" height="15" rx="1" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconStop = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="5.5" y="5.5" width="13" height="13" rx="2" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconRestart = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 12a8 8 0 1 0 2.6-5.9" />
    <path d="M4 4v5h5" />
  </Svg>
);

export const IconSkipStart = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M6 5v14" />
    <path d="M19 5.5v13L9 12z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconSkipEnd = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M18 5v14" />
    <path d="M5 5.5v13L15 12z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconFullscreen = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 9V4h5" />
    <path d="M20 9V4h-5" />
    <path d="M4 15v5h5" />
    <path d="M20 15v5h-5" />
  </Svg>
);

export const IconFullscreenExit = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M9 4v5H4" />
    <path d="M15 4v5h5" />
    <path d="M9 20v-5H4" />
    <path d="M15 20v-5h5" />
  </Svg>
);

export const IconWindow = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 9h18" />
  </Svg>
);

export const IconPlus = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Svg>
);

export const IconEdit = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17z" />
    <path d="M13.5 6.5l3 3" />
  </Svg>
);

export const IconTrash = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 7h16" />
    <path d="M9 7V4h6v3" />
    <path d="M6 7l1 13h10l1-13" />
  </Svg>
);

export const IconCheck = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
);

export const IconClose = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M6 6l12 12" />
    <path d="M18 6L6 18" />
  </Svg>
);

export const IconMusic = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M9 18V6l10-2v12" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="16.5" cy="16" r="2.5" />
  </Svg>
);

export const IconFilm = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" />
  </Svg>
);

export const IconAlert = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 4l9 16H3z" />
    <path d="M12 10v4" />
    <path d="M12 17.5v.5" />
  </Svg>
);

export const IconTest = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M9 3h6" />
    <path d="M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3" />
    <path d="M7.5 15h9" />
  </Svg>
);

export const IconDownload = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 4v11" />
    <path d="M7 11l5 5 5-5" />
    <path d="M5 20h14" />
  </Svg>
);

export const IconUpload = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 15V4" />
    <path d="M7 8l5-5 5 5" />
    <path d="M5 20h14" />
  </Svg>
);

export const IconFolder = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
);

export const IconTarget = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
  </Svg>
);

export const IconFrame = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M8 9.5v5l5-2.5z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconPower = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 3v9" />
    <path d="M6.5 7a8 8 0 1 0 11 0" />
  </Svg>
);

export function Logo({ size = 34 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="flare-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFC107" />
          <stop offset="100%" stopColor="#FF7A00" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="46" height="46" rx="12" fill="#141414" stroke="#2A2A2A" />
      <path d="M25 7c1 7-7 9-7 17 0 2 1 4 2.5 5.2C19 26 21 24 23 23c-1 5 5 6 5 11 0 4-3 7-7 7-6 0-10-4.5-10-11 0-8 9-11 14-23z" fill="url(#flare-g)" />
    </svg>
  );
}
