import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Histogram } from './histogram';
import { isNativeEditingTarget, matchesShortcut } from './editShortcuts';
import { HistogramGraph } from './HistogramGraph';
import { WaveformGraph } from './WaveformGraph';
import { VectorscopeGraph } from './VectorscopeGraph';
import { useShortcutDisplay } from './useShortcutDisplay';
import { scopeShortcutIds, type ScopeCommand, type ScopeView } from './shortcutDisplay';
import type { NativeScopeMenuState } from './DesktopLifecycle';
import { frontendLogger } from './frontendLogging';

const scopeCommands = Object.keys(scopeShortcutIds) as ScopeCommand[];
const blockingUi = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], details.edit-settings-menu[open]';

function reportScopeMenuSyncFailure(cause: unknown) {
  try {
    frontendLogger.add({ level: 'warn', component: 'desktop_menu', event: 'scope_state.sync_failed',
      context: { command: 'set_native_scope_menu_state', exceptionType: cause instanceof Error ? cause.name : typeof cause } });
  } catch { /* Diagnostics must not interrupt Scope controls. */ }
}

function publishScopeMenu(setState: NonNullable<NonNullable<Window['__GENZOROOM_DESKTOP__']>['setScopeMenuState']>,
  state: NativeScopeMenuState | null) {
  try { void setState(state).catch(reportScopeMenuSyncFailure); }
  catch (cause) { reportScopeMenuSyncFailure(cause); }
}

type Props = { histogram: Histogram | null; waveform?: Uint16Array | null; vectorscope?: Uint32Array | null; view?: ScopeView; keyboardBlocked?: boolean; canSelectAll?: boolean; selectView?: (view: ScopeView) => void };
type Channel = 'r' | 'g' | 'b';
type Channels = Record<Channel, boolean>;

function toggleChannel(current: Channels, channel: Channel): Channels {
  if (current[channel] && Object.values(current).filter(Boolean).length === 1) return current;
  return { ...current, [channel]: !current[channel] };
}

export function ScopePanel({ histogram, waveform = null, vectorscope = null, view = 'histogram', keyboardBlocked = false, canSelectAll = false, selectView }: Props) {
  const { t } = useTranslation();
  const shortcut = useShortcutDisplay();
  const [channels, setChannels] = useState({ r: true, g: true, b: true });
  const [yOnly, setYOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [magnified, setMagnified] = useState(false);
  const [vectorscopeMagnified, setVectorscopeMagnified] = useState(false);
  const isParade = view === 'parade';
  const isVectorscope = view === 'vectorscope';
  const hasChannelControls = !isParade && !isVectorscope;
  const usesWaveformScale = view === 'waveform' || isParade;
  const scale = isVectorscope ? vectorscopeMagnified : usesWaveformScale ? magnified : expanded;
  const scaleLabel = t(isVectorscope ? 'workspace.vectorscopeScale' : isParade ? 'workspace.rgbParadeScale' : usesWaveformScale ? 'workspace.waveformScale' : 'workspace.histogramScale');
  const normalLabel = t('workspace.histogramNormal');
  const expandedLabel = t(usesWaveformScale || isVectorscope ? 'workspace.waveformMagnified' : 'workspace.histogramExpanded');
  const channelNames = { r: t('workspace.histogramRed'), g: t('workspace.histogramGreen'), b: t('workspace.histogramBlue') };

  const canRun = useCallback((command: ScopeCommand) => {
    switch (command) {
      case 'histogram': return !!selectView;
      case 'waveform':
      case 'parade':
      case 'vectorscope': return !!selectView && canSelectAll;
      case 'r':
      case 'g':
      case 'b': return hasChannelControls && !yOnly;
      case 'yOnly': return hasChannelControls;
      case 'scale': return true;
    }
  }, [canSelectAll, hasChannelControls, selectView, yOnly]);

  const run = useCallback((command: ScopeCommand) => {
    if (!canRun(command)) return;
    switch (command) {
      case 'histogram':
      case 'waveform':
      case 'parade':
      case 'vectorscope':
        if (command !== view) selectView?.(command);
        break;
      case 'r':
      case 'g':
      case 'b':
        setChannels(current => toggleChannel(current, command));
        break;
      case 'yOnly':
        setYOnly(current => !current);
        break;
      case 'scale':
        if (isVectorscope) setVectorscopeMagnified(current => !current);
        else if (usesWaveformScale) setMagnified(current => !current);
        else setExpanded(current => !current);
        break;
    }
  }, [canRun, isVectorscope, selectView, usesWaveformScale, view]);

  useEffect(() => {
    const blocked = () => keyboardBlocked || !!document.querySelector(blockingUi);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isNativeEditingTarget(event.target)) return;
      const command = scopeCommands.find(command => matchesShortcut(event, scopeShortcutIds[command]));
      if (!command || !canRun(command) || blocked()) return;
      event.preventDefault();
      if (!event.repeat) run(command);
    };
    window.addEventListener('keydown', onKeyDown);
    // Like the Edit menu, native events are handled only by the mounted workspace.
    const nativeHandlers = selectView && window.__GENZOROOM_DESKTOP__?.setScopeMenuState
      ? scopeCommands.map(command => {
        const name = 'genzoroom:scope-' + command;
        const handler = () => { if (!blocked()) run(command); };
        window.addEventListener(name, handler);
        return { name, handler };
      }) : [];
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      for (const { name, handler } of nativeHandlers) window.removeEventListener(name, handler);
    };
  }, [canRun, keyboardBlocked, run, selectView]);

  const ownsNativeMenu = !!selectView;
  useEffect(() => {
    const setState = window.__GENZOROOM_DESKTOP__?.setScopeMenuState;
    if (!ownsNativeMenu || !setState) return;
    let lastEnabled: boolean | undefined;
    const publish = () => {
      const enabled = !keyboardBlocked && !document.querySelector(blockingUi);
      if (enabled === lastEnabled) return;
      lastEnabled = enabled;
      publishScopeMenu(setState, { view, enabled, canSelectAll, channels, yOnly, scale });
    };
    publish();
    // Modal visibility can change outside the workspace without rerendering ScopePanel.
    const observer = new MutationObserver(publish);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['open', 'role'] });
    return () => observer.disconnect();
  }, [ownsNativeMenu, view, keyboardBlocked, canSelectAll, channels, yOnly, scale]);

  useEffect(() => {
    const setState = window.__GENZOROOM_DESKTOP__?.setScopeMenuState;
    if (ownsNativeMenu && setState) return () => publishScopeMenu(setState, null);
  }, [ownsNativeMenu]);

  return <div className="scope-panel">
    <div className="scope-panel-toolbar">
      <div className="histogram-channel-controls" role="group" aria-label={!hasChannelControls ? scaleLabel : t('workspace.histogramChannels')}>
        <button type="button" className="tool-button before-after-controls histogram-scale-toggle"
          aria-label={scaleLabel} aria-description={t(scale ? (usesWaveformScale || isVectorscope ? 'workspace.waveformMagnified' : 'workspace.histogramExpanded') : 'workspace.histogramNormal')}
          title={shortcut.title(scaleLabel, 'scopeScale')}
          aria-pressed={scale} onClick={() => run('scale')}>
          <span className={!scale ? 'active' : undefined}>{normalLabel}</span>
          <span className={scale ? 'active' : undefined}>{expandedLabel}</span>
        </button>
        {hasChannelControls && (['r', 'g', 'b'] as const).map((channel) => <button key={channel} type="button"
          className={`histogram-channel-button channel-${channel}${channels[channel] ? ' selected' : ''}`}
          aria-label={channelNames[channel]} aria-pressed={channels[channel]} disabled={yOnly}
          title={shortcut.title(channelNames[channel], scopeShortcutIds[channel])}
          onClick={() => run(channel)}>
          {channel.toUpperCase()}
        </button>)}
        {hasChannelControls && <button type="button" className={`histogram-y-button${yOnly ? ' selected' : ''}`} aria-pressed={yOnly}
          title={shortcut.title(t('workspace.yOnly'), 'scopeYOnly')}
          onClick={() => run('yOnly')}>{t('workspace.yOnly')}</button>}
      </div>
    </div>
    {isVectorscope
      ? <VectorscopeGraph vectorscope={vectorscope} magnified={vectorscopeMagnified} label={t('workspace.vectorscopeGraph')} />
      : usesWaveformScale
      ? <WaveformGraph waveform={waveform} channels={channels} yOnly={yOnly} magnified={magnified}
        label={t(isParade ? 'workspace.rgbParadeGraph' : 'workspace.waveformGraph')} mode={isParade ? 'parade' : 'waveform'} />
      : <HistogramGraph histogram={histogram} channels={channels} yOnly={yOnly} expanded={expanded} />}
  </div>;
}
