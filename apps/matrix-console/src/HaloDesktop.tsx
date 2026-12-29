import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, SVGProps, ReactNode, FormEvent } from 'react';
import './halo-os.css';
import NeuralBrain from './components/neural-core/NeuralBrainCore';
import { neuralBrainConfig } from './components/neural-core/neuralBrainConfig';
import LgComboChart from './vendor/icons8-liquid-glass-icons/combo-chart';
import LgFolderInvoices from './vendor/icons8-liquid-glass-icons/folder-invoices';
import LgHome from './vendor/icons8-liquid-glass-icons/home';
import LgInfo from './vendor/icons8-liquid-glass-icons/info';
import LgPicture from './vendor/icons8-liquid-glass-icons/picture';
import LgPuzzle from './vendor/icons8-liquid-glass-icons/puzzle';
import LgSearch from './vendor/icons8-liquid-glass-icons/search';
import LgSettings from './vendor/icons8-liquid-glass-icons/settings';
import LgSynchronize from './vendor/icons8-liquid-glass-icons/synchronize';
import { HALO_APPS, getHaloApp } from './haloApps';
import { EMPTY_WINDOW_STATE, activeWindow, backWindow, canGoBack as canGoBackState, closeWindow as closeWindowState, minimiseWindow as minimiseWindowState, openWindow, parseWindowState, restoreWindow, serialiseWindowState } from './haloWindow';
import type { WindowState } from './haloWindow';
import type { HaloApp, HaloAppId } from './haloApps';

const ICONS: Record<HaloAppId, ComponentType<SVGProps<SVGSVGElement>> | undefined> = {
  matrix: LgComboChart,
  browser: LgSearch,
  files: LgFolderInvoices,
  gallery: LgPicture,
  terminal: undefined,
  network: LgSynchronize,
  settings: LgSettings,
  store: LgPuzzle,
  about: LgInfo,
  deck: undefined,
};

const WINDOW_STATE_KEY = 'halo.windowState.v1';
const SETTINGS_KEY = 'halo.settings.v1';

function loadWindowState(): WindowState {
  try {
    return parseWindowState(window.localStorage.getItem(WINDOW_STATE_KEY), (id) => Boolean(getHaloApp(id)));
  } catch {
    return EMPTY_WINDOW_STATE;
  }
}

function saveWindowState(state: WindowState) {
  try {
    window.localStorage.setItem(WINDOW_STATE_KEY, serialiseWindowState(state));
  } catch {
    // Storage may be unavailable (private mode); the session still works.
  }
}

type HaloSettings = { wallpaper: 'lime' | 'lime-portrait' | 'stadium' | 'portrait'; reduceMotion: boolean };

function loadSettings(): HaloSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw) return { wallpaper: 'lime', reduceMotion: false, ...JSON.parse(raw) };
  } catch {
    // fall through to defaults
  }
  return { wallpaper: 'lime', reduceMotion: false };
}

function getTime() {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date());
}
function getDate() {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
}

function AppGlyph({ app, className }: { app: HaloApp; className: string }) {
  const Icon = ICONS[app.id];
  return <span className={`${className} ${app.tint}`} aria-hidden="true">{Icon ? <Icon className="halo-glass-icon" focusable="false" /> : app.glyph}</span>;
}

function isStandaloneDisplay() {
  const safariNavigator = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || safariNavigator.standalone === true;
}

export function HaloDesktop({ renderRoute }: { renderRoute?: (screen: string, navigate: (screen: string) => void) => ReactNode }) {
  const [time, setTime] = useState(getTime);
  const [date, setDate] = useState(getDate);
  const [windowState, setWindowState] = useState<WindowState>(loadWindowState);
  const [startOpen, setStartOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [wifi, setWifi] = useState(true);
  const [volume, setVolume] = useState(68);
  const [brightness, setBrightness] = useState(82);
  const [notifications, setNotifications] = useState(true);
  const [settings, setSettings] = useState<HaloSettings>(loadSettings);
  const [fullscreenAvailable, setFullscreenAvailable] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [installHelpOpen, setInstallHelpOpen] = useState(false);
  const [pwaChecks, setPwaChecks] = useState({ secure: window.isSecureContext, manifest: false, serviceWorker: false, standalone: isStandaloneDisplay() });
  const shellRef = useRef<HTMLElement>(null);

  const activeAppId = activeWindow(windowState);
  const selected = activeAppId ? getHaloApp(activeAppId) : undefined;
  const canGoBack = canGoBackState(windowState);

  useEffect(() => { saveWindowState(windowState); }, [windowState]);
  useEffect(() => {
    try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
  }, [settings]);

  useEffect(() => {
    const tick = () => { setTime(getTime()); setDate(getDate()); };
    const id = window.setInterval(tick, 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const updateFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      setFullscreenAvailable(Boolean(document.fullscreenEnabled && shellRef.current?.requestFullscreen));
    };
    updateFullscreen();
    document.addEventListener('fullscreenchange', updateFullscreen);
    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);

  useEffect(() => {
    let disposed = false;
    const checkInstallability = async () => {
      const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
      let manifestAvailable = false;
      let workerReady = false;
      try {
        if (manifestLink) manifestAvailable = (await fetch(manifestLink.href)).ok;
        if ('serviceWorker' in navigator) {
          const registration = await navigator.serviceWorker.getRegistration('/');
          workerReady = Boolean(registration?.active);
        }
      } catch {
        // Failed checks are displayed without blocking the workspace.
      }
      if (!disposed) setPwaChecks({ secure: window.isSecureContext, manifest: manifestAvailable, serviceWorker: workerReady, standalone: isStandaloneDisplay() });
    };
    void checkInstallability();
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('controllerchange', checkInstallability);
    return () => {
      disposed = true;
      if ('serviceWorker' in navigator) navigator.serviceWorker.removeEventListener('controllerchange', checkInstallability);
    };
  }, []);

  function openApp(id: HaloAppId) {
    const app = getHaloApp(id);
    if (!app) return;
    setStartOpen(false);
    setQuickOpen(false);
    setWindowState((current) => openWindow(current, id));
  }

  function goBack() { setWindowState((current) => backWindow(current)); }
  function closeWindow() { setWindowState((current) => closeWindowState(current)); }
  function minimiseWindow() { setWindowState((current) => minimiseWindowState(current)); }
  function restoreLastWindow() { setWindowState((current) => restoreWindow(current)); }

  useEffect(() => {
    const handleKeyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (installHelpOpen) setInstallHelpOpen(false);
        else if (quickOpen) setQuickOpen(false);
        else if (startOpen) setStartOpen(false);
        else if (activeAppId) closeWindow();
        else setStartOpen(false);
        return;
      }
      if (event.key === 'Backspace' && (event.altKey || event.metaKey) && activeAppId) {
        event.preventDefault();
        goBack();
        return;
      }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      if (!(event.target instanceof HTMLButtonElement)) return;
      const group = event.target.closest('.halo-icon-grid, .halo-start-apps, .halo-taskbar-apps, .halo-quick-toggles');
      if (!group) return;
      const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const currentIndex = buttons.indexOf(event.target);
      const style = getComputedStyle(group);
      const isGrid = style.display === 'grid';
      if (!isGrid && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return;
      const columns = isGrid ? style.gridTemplateColumns.split(' ').length : buttons.length;
      const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -columns : columns;
      const next = buttons[Math.max(0, Math.min(buttons.length - 1, currentIndex + offset))];
      if (next && next !== event.target) {
        event.preventDefault();
        next.focus();
      }
    };
    window.addEventListener('keydown', handleKeyboard);
    return () => window.removeEventListener('keydown', handleKeyboard);
  }, [activeAppId, installHelpOpen, quickOpen, startOpen]);

  const filteredApps = useMemo(
    () => HALO_APPS.filter((app) => `${app.label} ${app.description}`.toLowerCase().includes(search.toLowerCase())),
    [search],
  );

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (shellRef.current?.requestFullscreen) await shellRef.current.requestFullscreen();
    } catch {
      // Fullscreen is optional and may be refused by the browser or TV runtime.
    }
  }

  return (
    <main ref={shellRef} className={`halo-shell ${settings.reduceMotion ? 'halo-reduce-motion' : ''}`} aria-label="Halo OS desktop">
      <div className={`halo-wallpaper ${settings.wallpaper === 'lime-portrait' || settings.wallpaper === 'portrait' ? 'is-portrait' : ''} ${settings.wallpaper === 'stadium' || settings.wallpaper === 'portrait' ? 'is-stadium' : ''}`} />
      <div className="halo-brain-backdrop" aria-hidden="true"><NeuralBrain {...neuralBrainConfig} brainScale={1.12} nodeBrightness={0.58} lineBrightness={0.3} edgeGlow={0.42} pulseInterval={7.2} pulseBrightness={0.58} backgroundParticleCount={58} /></div>
      <div className="halo-wallpaper-shade" />
      <header className="halo-topbar">
        <div className="halo-top-brand"><button type="button" className={`halo-matrix-home ${startOpen ? 'is-open' : ''}`} onClick={() => { setStartOpen((open) => !open); setQuickOpen(false); setInstallHelpOpen(false); }} aria-label={startOpen ? 'Close application menu' : 'Open application menu'} aria-controls="halo-start-panel" aria-expanded={startOpen} title="Applications"><span /><span /><span /></button><span className="halo-brand-name">THE RADARMATRIX</span><small>keepingAKTiV</small></div>
        <div className="halo-top-center"><span className="halo-live-dot" /> RADAR ECOSYSTEM <b>/</b> DESKTOP</div>
        <div className="halo-top-right">
          <span className="halo-top-date">{date}</span>
          <button className="halo-top-icon halo-install-check" onClick={() => { setInstallHelpOpen((v) => !v); setQuickOpen(false); setStartOpen(false); }} aria-label="Show PWA installability checks and iPhone instructions" aria-controls="halo-install-panel" aria-expanded={installHelpOpen}>＋</button>
          <button className="halo-top-icon" onClick={() => { setQuickOpen((v) => !v); setStartOpen(false); setInstallHelpOpen(false); }} aria-label="Open quick settings" aria-controls="halo-quick-panel" aria-expanded={quickOpen}>⌁</button>
          {fullscreenAvailable && <button className="halo-top-icon halo-fullscreen" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? 'Exit full screen presentation' : 'Enter full screen presentation'} title="Full screen presentation">⛶</button>}

        </div>
      </header>

      {installHelpOpen && (
        <section id="halo-install-panel" className="halo-install-panel" role="dialog" aria-label="Halo PWA installation status">
          <div className="halo-quick-heading"><strong>Install Halo</strong><button aria-label="Close install help" onClick={() => setInstallHelpOpen(false)}>×</button></div>
          <p className="halo-quick-note">PWA readiness checks for this browser and origin.</p>
          <div className="halo-install-checks">
            <p><span>Secure HTTPS context</span><b className={pwaChecks.secure ? 'is-ready' : 'is-missing'}>{pwaChecks.secure ? 'Ready' : 'Required'}</b></p>
            <p><span>Web app manifest</span><b className={pwaChecks.manifest ? 'is-ready' : 'is-missing'}>{pwaChecks.manifest ? 'Available' : 'Unavailable'}</b></p>
            <p><span>Service worker</span><b className={pwaChecks.serviceWorker ? 'is-ready' : 'is-missing'}>{pwaChecks.serviceWorker ? 'Registered' : 'Not ready'}</b></p>
            <p><span>Home Screen mode</span><b className={pwaChecks.standalone ? 'is-ready' : ''}>{pwaChecks.standalone ? 'Installed' : 'Not installed'}</b></p>
          </div>
          <p className="halo-install-instructions">On iPhone, open this HTTPS page in Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. iOS uses this manual step instead of a browser install prompt.</p>
        </section>
      )}

      <section className="halo-desktop-area">
        <div className="halo-icon-grid" role="group" aria-label="Desktop applications">
          {HALO_APPS.slice(0, 9).map((app) => (
            <button className="halo-desktop-icon" key={app.id} onClick={() => openApp(app.id)} aria-label={`Open ${app.label}`}>
              <AppGlyph app={app} className="halo-app-glyph" />
              <span>{app.label}</span>
            </button>
          ))}
        </div>

        <aside className="halo-widgets">
          <section className="halo-clock-widget">
            <span className="halo-widget-kicker">YOUR SPACE</span>
            <strong>{time}</strong>
            <span>{date}</span>
            <div className="halo-clock-rule" />
            <div className="halo-clock-footer"><span className="halo-live-dot" /> ALL SYSTEMS AT A GLANCE</div>
          </section>
          <section className="halo-status-widget">
            <div className="halo-widget-heading"><span>RADAR MATRIX</span><span className="halo-status-pill">LIVE</span></div>
            <div className="halo-status-row"><span>Desktop shell</span><b>Active</b></div>
            <div className="halo-status-row"><span>Open windows</span><b>{windowState.stack.length}</b></div>
            <div className="halo-status-row"><span>Agent services</span><b className="is-muted">Plan-only</b></div>
          </section>
        </aside>

        {selected && (
          <section className={`halo-window ${selected.destination.kind === 'surface' ? `halo-window-${selected.destination.surface}` : 'halo-window-route'}`} role="dialog" aria-labelledby="halo-window-title">
            <div className="halo-window-titlebar">
              <div className="halo-window-app">
                <button className="halo-window-back" aria-label="Back to previous window" disabled={!canGoBack} onClick={goBack}>←</button>
                <AppGlyph app={selected} className="halo-window-glyph" /><strong>{selected.label}</strong>
              </div>
              <div className="halo-window-controls">
                <button aria-label="Minimise window" onClick={minimiseWindow}>−</button>
                <button aria-label="Close window" onClick={closeWindow}>×</button>
              </div>
            </div>
            <div className="halo-window-content">
              <span className="halo-window-eyebrow">HALO APPLICATION</span>
              <h2 id="halo-window-title">{selected.label}</h2>
              <p>{selected.description}</p>
              {selected.destination.kind === 'route' && renderRoute?.(selected.destination.screen, (screen) => {
                const destination = HALO_APPS.find((item) => item.destination.kind === 'route' && item.destination.screen === screen);
                if (destination) setWindowState((current) => openWindow(current, destination.id));
              })}
              {selected.destination.kind === 'surface' && selected.destination.surface === 'browser' && <HaloBrowserWorkspace />}
              {selected.destination.kind === 'surface' && selected.destination.surface === 'deck' && <div className="halo-browser-empty"><span>DECK WORKSPACE</span><strong>Artifact renderer not connected</strong><p>RADARMatrix will open and edit decks here when its artifact workspace adapter is connected. No sample deck is being presented as a live project.</p></div>}
              {selected.destination.kind === 'surface' && selected.destination.surface === 'gallery' && (
                <div className="halo-gallery">
                  <figure><img src="/assets/halo-lime-wallpaper.webp" alt="Lime-on-black terminal sphere wallpaper, landscape" loading="lazy" /><figcaption>Lime terminal · landscape</figcaption></figure>
                  <figure><img src="/assets/halo-lime-portrait.webp" alt="Lime-on-black terminal sphere wallpaper, portrait" loading="lazy" /><figcaption>Lime terminal · portrait</figcaption></figure>
                </div>
              )}
              {selected.destination.kind === 'surface' && selected.destination.surface === 'settings' && (
                <div className="halo-settings-preview">
                  <label><span>Wallpaper</span>
                    <select value={settings.wallpaper} onChange={(e) => setSettings((s) => ({ ...s, wallpaper: e.target.value as HaloSettings['wallpaper'] }))}>
                      <option value="lime">Lime terminal</option>
                      <option value="lime-portrait">Lime terminal · portrait</option>
                      <option value="stadium">RADARCharts stadium</option>
                      <option value="portrait">RADARCharts portrait</option>
                    </select>
                  </label>
                  <label><span>Reduce motion</span>
                    <input type="checkbox" checked={settings.reduceMotion} onChange={(e) => setSettings((s) => ({ ...s, reduceMotion: e.target.checked }))} />
                  </label>
                  <label><span>Interface</span><b>Liquid Glass · Dark</b></label>
                  <label><span>Taskbar</span><b>Compact · Floating</b></label>
                </div>
              )}
              {selected.destination.kind === 'surface' && selected.destination.surface === 'network' && (
                <div className="halo-settings-preview">
                  <label><span>Connection</span><b>{navigator.onLine ? 'Online' : 'Offline'}</b></label>
                  <label><span>Effective type</span><b>{(navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType || 'Not reported'}</b></label>
                  <label><span>Service worker</span><b>{pwaChecks.serviceWorker ? 'Registered' : 'Not ready'}</b></label>
                  <label><span>Host network control</span><b>Unavailable in this build</b></label>
                </div>
              )}
              {selected.destination.kind === 'surface' && selected.destination.surface === 'about' && (
                <div className="halo-settings-preview">
                  <label><span>Product</span><b>RADARMatrix · Halo OS</b></label>
                  <label><span>Shell</span><b>PWA · service worker cached</b></label>
                  <label><span>Execution</span><b>Plan-only · no external actions</b></label>
                  <label><span>Host shell</span><b>Unavailable in this build</b></label>
                  <p className="halo-quick-note">Host browser manages extensions. Halo cannot install or manage extensions, embed a separate browser engine, or force desktop-site mode.</p>
                </div>
              )}
            </div>
          </section>
        )}
      </section>

      {startOpen && (
        <section id="halo-start-panel" className="halo-start-panel" role="dialog" aria-label="Start menu">
          <div className="halo-start-head"><div><small>THE RADARMATRIX</small><strong>keepingAKTiV</strong></div><span className="halo-user-avatar">R</span></div>
          <label className="halo-search"><span aria-hidden="true">⌕</span><input aria-label="Search apps and workspace" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search apps and workspace…" /></label>
          <div className="halo-start-label">PINNED APPLICATIONS</div>
          <div className="halo-start-apps">
            {filteredApps.map((app) => <button key={app.id} onClick={() => openApp(app.id)}><AppGlyph app={app} className="halo-app-glyph" /><span>{app.label}</span></button>)}
          </div>
          <div className="halo-start-footer"><span>The RADARMatrix · keepingAKTiV</span><button onClick={() => openApp('settings')}>⚙ Settings</button></div>
        </section>
      )}

      {quickOpen && (
        <section id="halo-quick-panel" className="halo-quick-panel" role="dialog" aria-label="Quick settings preview">
          <div className="halo-quick-heading"><strong>Quick settings</strong><button aria-label="Close quick settings" onClick={() => setQuickOpen(false)}>×</button></div>
          <p className="halo-quick-note">Preview only — these controls do not change device settings.</p>
          <div className="halo-quick-toggles">
            <button className={wifi ? 'enabled' : ''} aria-pressed={wifi} onClick={() => setWifi((v) => !v)}><span aria-hidden="true">⌁</span><b>Wi-Fi preview</b><small>{wifi ? 'On' : 'Off'}</small></button>
            <button className={notifications ? 'enabled' : ''} aria-pressed={notifications} onClick={() => setNotifications((v) => !v)}><span aria-hidden="true">♢</span><b>Focus preview</b><small>{notifications ? 'On' : 'Off'}</small></button>
          </div>
          <label className="halo-slider"><span>☼ <b>Brightness</b></span><input type="range" min="10" max="100" value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} /></label>
          <label className="halo-slider"><span>◖ <b>Volume</b></span><input type="range" min="0" max="100" value={volume} onChange={(e) => setVolume(Number(e.target.value))} /></label>
          <div className="halo-quick-foot"><span>{date}</span><strong>{time}</strong></div>
        </section>
      )}

      <footer className="halo-taskbar">
        <button className={`halo-taskbar-start halo-menu-trigger ${startOpen ? 'is-active' : ''}`} onClick={() => { setStartOpen((v) => !v); setQuickOpen(false); }} aria-label={startOpen ? 'Close application menu' : 'Open application menu'} aria-controls="halo-start-panel" aria-expanded={startOpen}><span /><span /><span /></button>
        <div className="halo-taskbar-divider" />
        <div className="halo-taskbar-apps">
          {HALO_APPS.slice(0, 7).map((app) => (
            <button key={app.id} className={`halo-taskbar-app ${activeAppId === app.id ? 'is-running' : ''}`} onClick={() => (activeAppId === app.id ? minimiseWindow() : openApp(app.id))} aria-label={app.label} title={app.label}>
              <AppGlyph app={app} className="halo-taskbar-glyph" />
              {activeAppId === app.id && <i />}
            </button>
          ))}
        </div>
        <div className="halo-taskbar-spacer" />
        {windowState.stack.length > 0 && windowState.index < 0 && (
          <button className="halo-tray" onClick={restoreLastWindow} aria-label="Restore last window" title="Restore last window">▣</button>
        )}
        <button className="halo-tray" onClick={() => { setQuickOpen((v) => !v); setStartOpen(false); }} aria-label="System tray">
          <span className="halo-tray-network">{wifi ? '⌁' : '×'}</span><span>◖</span><span>▰</span>
        </button>
        <button className="halo-taskbar-clock" onClick={() => { setQuickOpen((v) => !v); setStartOpen(false); }}><strong>{time}</strong><small>{date}</small></button>
      </footer>
      <div className="halo-preview-mark">THE RADARMATRIX · keepingAKTiV</div>
    </main>
  );
}


function HaloBrowserWorkspace() {
  type ViewMode = 'preview' | 'browser' | 'desktop' | 'deck';
  const [mode, setMode] = useState<ViewMode>('preview');
  const [address, setAddress] = useState('https://example.com');
  const [activeUrl, setActiveUrl] = useState('');
  const [error, setError] = useState('');

  function openPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = address.trim();
    try {
      const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
      const host = url.hostname.toLowerCase();
      const privateHost = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
        /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || privateHost) {
        setError('Use a public HTTP(S) address without embedded credentials.');
        return;
      }
      setAddress(url.toString());
      setActiveUrl(url.toString());
      setMode('preview');
      setError('');
    } catch {
      setError('Enter a valid HTTP(S) address.');
    }
  }

  const modes: { id: ViewMode; label: string; available: boolean }[] = [
    { id: 'preview', label: 'Preview', available: true },
    { id: 'browser', label: 'Live browser', available: false },
    { id: 'desktop', label: 'Desktop', available: false },
    { id: 'deck', label: 'Deck', available: false },
  ];

  return <section className="halo-browser-workspace" aria-label="RADAR browser and screen workspace">
    <div className="halo-browser-modebar" role="tablist" aria-label="Workspace view">
      {modes.map((item) => <button key={item.id} type="button" role="tab" aria-selected={mode === item.id}
        className={mode === item.id ? 'is-active' : ''} onClick={() => { setMode(item.id); setError(''); }}>
        {item.label}{!item.available && <small>Pending</small>}
      </button>)}
    </div>
    {mode === 'preview' ? <>
      <form className="halo-browser-address" onSubmit={openPreview}>
        <span aria-hidden="true">⌕</span>
        <input aria-label="Preview address" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Enter a public website address" />
        <button type="submit">Open preview</button>
      </form>
      {error && <p className="halo-browser-error" role="alert">{error}</p>}
      <div className="halo-browser-frame">
        {activeUrl ? <iframe title="Sandboxed website preview" src={activeUrl} sandbox="allow-scripts allow-forms allow-popups" referrerPolicy="no-referrer" /> :
          <div className="halo-browser-empty"><span>RADAR PREVIEW</span><strong>Open a website to begin</strong><p>This isolated preview is not the shared agent browser. Some sites may block embedding.</p></div>}
      </div>
    </> : <div className="halo-browser-empty">
      <span>{mode === 'browser' ? 'LIVE BROWSER SESSION' : mode === 'desktop' ? 'SCREEN VIEW' : 'DECK WORKSPACE'}</span>
      <strong>{mode === 'browser' ? 'Shared browser runtime not connected' : mode === 'desktop' ? 'Remote desktop runtime not connected' : 'Deck renderer not connected'}</strong>
      <p>{mode === 'browser' ? 'The production session service must provide a persistent browser, tab state, a live stream and agent/user input arbitration.' : mode === 'desktop' ? 'A remote desktop host and interactive screen stream are required before an agent or founder can control the same desktop session.' : 'Connect the artifact store and deck renderer to open editable project presentations here.'}</p>
    </div>}
    <div className="halo-browser-ownership">
      <div><span className="halo-live-dot" /><strong>Shared session</strong><small>Not connected</small></div>
      <div><strong>Control owner</strong><small>Unassigned</small></div>
      <button type="button" disabled title="Available when a verified shared session is connected">Take over control</button>
    </div>
    <p className="halo-browser-footnote">Preview pages are untrusted content and cannot access RADARMatrix credentials. Agent/user takeover becomes available only through the authenticated session control plane.</p>
  </section>;
}
