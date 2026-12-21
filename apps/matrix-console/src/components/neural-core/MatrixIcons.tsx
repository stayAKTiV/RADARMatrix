/**
 * Matrix icon set — refined 1.5px stroke line icons on a 24px grid.
 * Replaces the unicode glyph pack (◈ ✦ ◎ ⌘ …) with consistent, crisp SVG.
 * All icons inherit `currentColor` and scale with the `size` prop.
 */

import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 18, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function IconOverview(props: IconProps) {
  return <Svg {...props}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg>;
}

export function IconChat(props: IconProps) {
  return <Svg {...props}><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z" /><path d="M8.5 11h7M8.5 14.5h4" /></Svg>;
}

export function IconAgents(props: IconProps) {
  return <Svg {...props}><circle cx="12" cy="8" r="3.2" /><path d="M5 20a7 7 0 0 1 14 0" /><circle cx="19" cy="5" r="1.6" /><circle cx="5" cy="5" r="1.6" /></Svg>;
}

export function IconSkills(props: IconProps) {
  return <Svg {...props}><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" /><path d="M12 12 4 7.5M12 12l8-4.5M12 12v9" /></Svg>;
}

export function IconKnowledge(props: IconProps) {
  return <Svg {...props}><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z" /><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5Z" /><path d="M8.5 7.5h7M8.5 11h5" /></Svg>;
}

export function IconTasks(props: IconProps) {
  return <Svg {...props}><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8.5 12 2.4 2.4 4.6-5" /></Svg>;
}

export function IconIde(props: IconProps) {
  return <Svg {...props}><path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" /></Svg>;
}

export function IconConnections(props: IconProps) {
  return <Svg {...props}><circle cx="6" cy="12" r="2.4" /><circle cx="18" cy="6" r="2.4" /><circle cx="18" cy="18" r="2.4" /><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6" /></Svg>;
}

export function IconOperator(props: IconProps) {
  return <Svg {...props}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3" /><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3" /></Svg>;
}

export function IconCloud(props: IconProps) {
  return <Svg {...props}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></Svg>;
}

export function IconHalo(props: IconProps) {
  return <Svg {...props}><circle cx="12" cy="12" r="8.5" /><ellipse cx="12" cy="12" rx="8.5" ry="3.4" /><path d="M12 3.5v17" /></Svg>;
}

export function IconSend(props: IconProps) {
  return <Svg {...props}><path d="M4 12 20 4l-4 16-4.5-6.5L4 12Z" /><path d="m11.5 13.5 4-4" /></Svg>;
}

export function IconSearch(props: IconProps) {
  return <Svg {...props}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></Svg>;
}

export function IconArrow(props: IconProps) {
  return <Svg {...props}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>;
}

export function IconClose(props: IconProps) {
  return <Svg {...props}><path d="m6 6 12 12M18 6 6 18" /></Svg>;
}

export function IconInfo(props: IconProps) {
  return <Svg {...props}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></Svg>;
}

export function IconSpark(props: IconProps) {
  return <Svg {...props}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" /></Svg>;
}

export const matrixIcons = {
  overview: IconOverview,
  chat: IconChat,
  agents: IconAgents,
  skills: IconSkills,
  knowledge: IconKnowledge,
  tasks: IconTasks,
  ide: IconIde,
  connections: IconConnections,
  operator: IconOperator,
  cloud: IconCloud,
  halo: IconHalo,
} as const;
