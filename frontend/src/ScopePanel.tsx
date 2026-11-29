import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Histogram } from './histogram';
import { isNativeEditingTarget, matchesShortcut } from './editShortcuts';
import { HistogramGraph } from './HistogramGraph';
import { WaveformGraph } from './WaveformGraph';
import { useShortcutDisplay } from './useShortcutDisplay';
import type { ShortcutId } from './editShortcuts';

type Props = { histogram: Histogram | null; waveform?: Uint16Array | null; view?: 'histogram' | 'waveform' | 'parade'; keyboardBlocked?: boolean };
type Channel = 'r' | 'g' | 'b';
type Channels = Record<Channel, boolean>;

function toggleChannel(current: Channels, channel: Channel): Channels {
  if (current[channel] && Object.values(current).filter(Boolean).length === 1) return current;
  return { ...current, [channel]: !current[channel] };
}

export function ScopePanel({ histogram, waveform = null, view = 'histogram', keyboardBlocked = false }: Props) {
  const { t } = useTranslation();
  const shortcut = useShortcutDisplay();
  const channelShortcut: Record<Channel, ShortcutId> = { r: 'scopeRed', g: 'scopeGreen', b: 'scopeBlue' };
  const [channels, setChannels] = useState({ r: true, g: true, b: true });
  const [yOnly, setYOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [magnified, setMagnified] = useState(false);
  const isParade = view === 'parade';
  const usesWaveformScale = view !== 'histogram';
  const scale = usesWaveformScale ? magnified : expanded;
  const scaleLabel = t(isParade ? 'workspace.rgbParadeScale' : usesWaveformScale ? 'workspace.waveformScale' : 'workspace.histogramScale');
  const normalLabel = t('workspace.histogramNormal');
  const expandedLabel = t(usesWaveformScale ? 'workspace.waveformMagnified' : 'workspace.histogramExpanded');
  const channelNames = { r: t('workspace.histogramRed'), g: t('workspace.histogramGreen'), b: t('workspace.histogramBlue') };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const channel = isParade ? null : matchesShortcut(event, 'scopeRed') ? 'r' : matchesShortcut(event, 'scopeGreen') ? 'g' : matchesShortcut(event, 'scopeBlue') ? 'b' : null;
      const isYToggle = !isParade && matchesShortcut(event, 'scopeYOnly');
      const isScaleToggle = matchesShortcut(event, 'scopeScale');
      if ((!channel && !isYToggle && !isScaleToggle) || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey
        || event.metaKey || event.shiftKey || isNativeEditingTarget(event.target) || keyboardBlocked
        || document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], details.edit-settings-menu[open]')) return;
      event.preventDefault();
      if (event.repeat) return;
      if (isScaleToggle) {
        if (usesWaveformScale) setMagnified((current) => !current);
        else setExpanded((current) => !current);
      }
      else if (isYToggle) setYOnly((current) => !current);
      else if (channel) {
        if (yOnly) setYOnly(false);
        else setChannels((current) => toggleChannel(current, channel));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [keyboardBlocked, yOnly, usesWaveformScale, isParade]);

  return <div className="scope-panel">
    <div className="scope-panel-toolbar">
      <div className="histogram-channel-controls" role="group" aria-label={isParade ? scaleLabel : t('workspace.histogramChannels')}>
        <button type="button" className="tool-button before-after-controls histogram-scale-toggle"
          aria-label={scaleLabel} aria-description={t(scale ? (usesWaveformScale ? 'workspace.waveformMagnified' : 'workspace.histogramExpanded') : 'workspace.histogramNormal')}
          title={shortcut.title(scaleLabel, 'scopeScale')}
          aria-pressed={scale} onClick={() => usesWaveformScale ? setMagnified((current) => !current) : setExpanded((current) => !current)}>
          <span className={!scale ? 'active' : undefined}>{normalLabel}</span>
          <span className={scale ? 'active' : undefined}>{expandedLabel}</span>
        </button>
        {!isParade && (['r', 'g', 'b'] as const).map((channel) => <button key={channel} type="button"
          className={`histogram-channel-button channel-${channel}${channels[channel] ? ' selected' : ''}`}
          aria-label={channelNames[channel]} aria-pressed={channels[channel]} disabled={yOnly}
          title={shortcut.title(channelNames[channel], channelShortcut[channel])}
          onClick={() => setChannels((current) => toggleChannel(current, channel))}>
          {channel.toUpperCase()}
        </button>)}
        {!isParade && <button type="button" className={`histogram-y-button${yOnly ? ' selected' : ''}`} aria-pressed={yOnly}
          title={shortcut.title(t('workspace.yOnly'), 'scopeYOnly')}
          onClick={() => setYOnly((current) => !current)}>{t('workspace.yOnly')}</button>}
      </div>
    </div>
    {usesWaveformScale
      ? <WaveformGraph waveform={waveform} channels={channels} yOnly={yOnly} magnified={magnified}
        label={t(isParade ? 'workspace.rgbParadeGraph' : 'workspace.waveformGraph')} mode={isParade ? 'parade' : 'waveform'} />
      : <HistogramGraph histogram={histogram} channels={channels} yOnly={yOnly} expanded={expanded} />}
  </div>;
}
