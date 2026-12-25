/**
 * Halo OS application registry.
 *
 * Every launcher entry has a registered identity and destination. Availability
 * is explicit: unavailable runtimes open a truthful in-Halo capability state
 * rather than pretending that a provider is connected.
 */
export type HaloAppId =
  | 'matrix'
  | 'browser'
  | 'files'
  | 'gallery'
  | 'terminal'
  | 'settings'
  | 'network'
  | 'store'
  | 'about'
  | 'deck';

export type HaloDestination =
  | { kind: 'route'; screen: string }
  | { kind: 'surface'; surface: 'gallery' | 'settings' | 'about' | 'network' | 'browser' | 'deck' };

export type HaloApp = {
  id: HaloAppId;
  label: string;
  glyph: string;
  tint: string;
  description: string;
  destination: HaloDestination;
  /** True when the destination is a real working surface, false when the capability is unavailable. */
  available: boolean;
  unavailableReason?: string;
};

export const HALO_APPS: HaloApp[] = [
  {
    id: 'matrix',
    label: 'RADARMatrix',
    glyph: '◈',
    tint: 'gold',
    description: 'Open RADAR Chat — the live command interface.',
    destination: { kind: 'route', screen: 'chat' },
    available: true,
  },
  {
    id: 'browser',
    label: 'Browser',
    glyph: '◎',
    tint: 'gold',
    description: 'Website preview and the shared browser workspace.',
    destination: { kind: 'surface', surface: 'browser' },
    available: true,
    unavailableReason: 'Live shared browser control awaits the RADAR session runtime.',
  },
  {
    id: 'deck',
    label: 'Deck',
    glyph: '▤',
    tint: 'slate',
    description: 'Project presentations and editable decks.',
    destination: { kind: 'surface', surface: 'deck' },
    available: false,
    unavailableReason: 'The artifact renderer and deck store are not connected yet.',
  },
  {
    id: 'files',
    label: 'Files',
    glyph: '▰',
    tint: 'amber',
    description: 'Knowledge Centre — workspace context, memory and decisions.',
    destination: { kind: 'route', screen: 'knowledge' },
    available: true,
  },
  {
    id: 'gallery',
    label: 'Gallery',
    glyph: '▧',
    tint: 'violet',
    description: 'Halo wallpapers and visual assets shipped with this build.',
    destination: { kind: 'surface', surface: 'gallery' },
    available: true,
  },
  {
    id: 'terminal',
    label: 'Terminal',
    glyph: '>_',
    tint: 'green',
    description: 'Matrix IDE terminal — the in-app workspace terminal. No host shell is connected.',
    destination: { kind: 'route', screen: 'ide' },
    available: true,
  },
  {
    id: 'network',
    label: 'Network',
    glyph: '⌁',
    tint: 'cyan',
    description: 'Live network status reported by this device.',
    destination: { kind: 'surface', surface: 'network' },
    available: true,
  },
  {
    id: 'settings',
    label: 'Settings',
    glyph: '⚙',
    tint: 'slate',
    description: 'Halo preferences stored on this device.',
    destination: { kind: 'surface', surface: 'settings' },
    available: true,
  },
  {
    id: 'store',
    label: 'App Library',
    glyph: '▦',
    tint: 'pink',
    description: 'Skills Library — the registered skill catalog.',
    destination: { kind: 'route', screen: 'skills' },
    available: true,
  },
  {
    id: 'about',
    label: 'About Halo',
    glyph: '✧',
    tint: 'gold',
    description: 'Build, version and capability boundaries.',
    destination: { kind: 'surface', surface: 'about' },
    available: true,
  },
];

export function getHaloApp(id: string): HaloApp | undefined {
  return HALO_APPS.find((app) => app.id === id);
}

export function destinationPath(app: HaloApp): string {
  if (app.destination.kind === 'route') {
    return app.destination.screen === 'overview' ? '/' : `/${app.destination.screen}`;
  }
  return `/?screen=halo&surface=${app.destination.surface}`;
}
