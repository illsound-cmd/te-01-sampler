import type { SVGProps } from 'react';

export interface TEIconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

const baseProps = (size: number, props: SVGProps<SVGSVGElement>): SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  ...props,
});

export function IconImport({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
      <path d="M12 4v11" />
      <path d="m8 11 4 4 4-4" />
    </svg>
  );
}

export function IconExport({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M13 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7" />
      <path d="M10 12h10" />
      <path d="m16 8 4 4-4 4" />
    </svg>
  );
}

export function IconSelect({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M6 4 18 11l-5.2 1.8L11 18 6 4Z" />
    </svg>
  );
}

export function IconSlice({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m15.5 4.5 4 4-9 9H6.5v-4l9-9Z" />
      <path d="M4 20h16" />
    </svg>
  );
}

export function IconCut({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="7.5" cy="17.5" r="2.5" />
      <circle cx="16.5" cy="17.5" r="2.5" />
      <path d="M9.2 15.6 17 4.5" />
      <path d="M14.8 15.6 7 4.5" />
    </svg>
  );
}

export function IconDelete({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M5 7h14" />
      <path d="M9 7V4.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5V7" />
      <path d="M7 7l1 12.5a.5.5 0 0 0 .5.5h7a.5.5 0 0 0 .5-.5L17 7" />
      <path d="M10 11v5" />
      <path d="M14 11v5" />
    </svg>
  );
}

export function IconFadeIn({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 19h16V5" />
      <path d="M4 19C10.5 18 15.5 12.5 20 5" />
    </svg>
  );
}

export function IconFadeOut({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 5v14h16" />
      <path d="M4 5c4.5 7.5 9.5 13 16 14" />
    </svg>
  );
}

export function IconSilence({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 4v16" />
      <path d="M4 12h5" />
      <path d="m7 9.5 2.5 2.5L7 14.5" />
      <path d="M20 12h-5" />
      <path d="m17 9.5-2.5 2.5L17 14.5" />
    </svg>
  );
}

export function IconMarker({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 20.5s-5.5-5.3-5.5-9.5a5.5 5.5 0 1 1 11 0c0 4.2-5.5 9.5-5.5 9.5Z" />
      <circle cx="12" cy="11" r="1.75" />
    </svg>
  );
}

export function IconAutoBeat({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="4.5" y="4.5" width="4" height="4" rx="0.5" />
      <rect x="15.5" y="4.5" width="4" height="4" rx="0.5" />
      <rect x="4.5" y="15.5" width="4" height="4" rx="0.5" />
      <rect x="15.5" y="15.5" width="4" height="4" rx="0.5" />
      <path d="M8.5 6.5h7" />
      <path d="M8.5 17.5h7" />
      <path d="M6.5 8.5v7" />
      <path d="M17.5 8.5v7" />
      <path d="M10 12h4" />
      <path d="M12 10v4" />
    </svg>
  );
}

export function IconPitchShift({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M7.5 5v14" />
      <path d="m4.5 8 3-3 3 3" />
      <path d="M16.5 19V5" />
      <path d="m13.5 16 3 3 3-3" />
      <path d="M10.5 12h3" />
    </svg>
  );
}

export function IconSaturator({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 14.5 15.5 9" />
      <circle cx="12" cy="14.5" r="1" />
      <path d="M7.5 10.5A5.5 5.5 0 0 1 16.5 10.5" />
    </svg>
  );
}

export function IconMultiband({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M6 4v16" />
      <path d="M12 4v16" />
      <path d="M18 4v16" />
      <path d="M4 9h4" />
      <path d="M10 15h4" />
      <path d="M16 7h4" />
    </svg>
  );
}

export function IconStems({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 12h4" />
      <path d="M8 12l4-6h8" />
      <path d="M8 12l4-2h8" />
      <path d="M8 12l4 2h8" />
      <path d="M8 12l4 6h8" />
    </svg>
  );
}

export function IconUndo({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8.5 13.5 4 9l4.5-4.5" />
      <path d="M4 9h10.5a5 5 0 0 1 0 10H11" />
    </svg>
  );
}

export function IconRedo({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M15.5 13.5 20 9l-4.5-4.5" />
      <path d="M20 9H9.5a5 5 0 0 0 0 10H13" />
    </svg>
  );
}

export function IconZoomIn({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
      <path d="M11 8v6" />
      <path d="M8 11h6" />
    </svg>
  );
}

export function IconZoomOut({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
      <path d="M8 11h6" />
    </svg>
  );
}

export function IconPlay({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M7 5.5 18.5 12 7 18.5V5.5Z" />
    </svg>
  );
}

export function IconPause({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M7.5 5.5h3v13h-3z" />
      <path d="M13.5 5.5h3v13h-3z" />
    </svg>
  );
}

export function IconStop({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="6" y="6" width="12" height="12" rx="1" />
    </svg>
  );
}

export function IconSun({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2" />
      <path d="M12 19.5v2" />
      <path d="M2.5 12h2" />
      <path d="M19.5 12h2" />
      <path d="m5.3 5.3 1.4 1.4" />
      <path d="m17.3 17.3 1.4 1.4" />
      <path d="m18.7 5.3-1.4 1.4" />
      <path d="m6.7 17.3-1.4 1.4" />
    </svg>
  );
}

export function IconMoon({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M20 14.5A8.2 8.2 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

export function IconSpeaker({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4.5 9.5H8l5-4v13l-5-4H4.5v-5Z" />
      <path d="M16.5 9a4 4 0 0 1 0 6" />
      <path d="M19 6.5a7.5 7.5 0 0 1 0 11" />
    </svg>
  );
}

export function IconClose({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </svg>
  );
}

export function IconExpand({ size = 18, ...props }: TEIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M14.5 4.5h5v5" />
      <path d="m19.5 4.5-6 6" />
      <path d="M9.5 19.5h-5v-5" />
      <path d="m4.5 19.5 6-6" />
    </svg>
  );
}
