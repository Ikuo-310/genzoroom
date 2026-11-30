import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import i18n, { changeAppLanguage, currentLanguagePreference, SUPPORTED_LANGUAGES, type LanguagePreference } from './i18n';
import { ANSHITSU_INITIAL_SELECTIONS, effectiveAnshitsuSelection, DATE_LOCALES, DATE_LOCALE_CHOICES, ZOOM_NAVIGATOR_POSITIONS, updateSetting, useAppSettings, type AnshitsuInitialSelection, type DateLocale, type InitialImage, type WeekStart, type ZoomNavigatorPosition } from './appSettings';
import { useRawCapability } from './useRawCapability';
import { useWorkspaceGpu, type GpuAvailability } from './useWorkspaceGpu';
import { WebGpuControl } from './WebGpuControl';
import { BinaryRadioChoice } from './BinaryRadioChoice';
import { isPrimaryModifier } from './shortcutModifiers';
import { formatNativeEditMenuShortcuts, formatNativeScopeMenuShortcuts } from './shortcutDisplay';
import { BUILD_INFO } from './buildInfo';
import { WindowsConnectionSettings } from './WindowsConnectionSettings';
import { LensDatabaseDialog } from './LensDatabaseDialog';

type GpuStatus = { enabled: boolean; availability: GpuAvailability; active: boolean; setPreference: (value: boolean) => void };
const SettingsContext = createContext({ open: () => {}, isOpen: false, publishGpu: (_value: GpuStatus | null) => {} });
export const useSettingsDialog = () => useContext(SettingsContext);
export function SettingsButton() {
  const { open } = useSettingsDialog(); const { t } = useTranslation();
  return <button type="button" className="tool-button settings-button" aria-label={t('settings.title')} title={t('settings.title')} onClick={event => {
    if (isPrimaryModifier(event.nativeEvent)) {
      // Keep the popup inside the synchronous click gesture for browser popup policies.
      window.open('/developer', '_blank', 'noopener,noreferrer');
      return;
    }
    open();
  }}>
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m9 3-.6 2.4-2 .9-2.2-.6-2 3.5 1.7 1.8v2L2.2 15l2 3.5 2.2-.6 2 .9L9 21h4l.6-2.2 2-.9 2.2.6 2-3.5-1.7-2v-2l1.7-1.8-2-3.5-2.2.6-2-.9L13 3Z"/><circle cx="11" cy="12" r="3"/></svg>
  </button>;
}
export function SettingsProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const [isLensDatabaseOpen, setLensDatabaseOpen] = useState(false);
  const [isAboutOpen, setAboutOpen] = useState(false);
  const [gpu, publishGpu] = useState<GpuStatus | null>(null);
  const open = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    const openSettings = () => open();
    const showAbout = () => setAboutOpen(true);
    const openLensDatabase = () => {
      if (window.__GENZOROOM_DESKTOP__) {
        setOpen(false);
        setAboutOpen(false);
        setLensDatabaseOpen(true);
      }
    };
    window.addEventListener('genzoroom:open-settings', openSettings);
    window.addEventListener('genzoroom:show-about', showAbout);
    window.addEventListener('genzoroom:open-lens-database', openLensDatabase);
    return () => {
      window.removeEventListener('genzoroom:open-settings', openSettings);
      window.removeEventListener('genzoroom:show-about', showAbout);
      window.removeEventListener('genzoroom:open-lens-database', openLensDatabase);
    };
  }, [open]);
  useEffect(() => {
    const setMenuLanguage = window.__GENZOROOM_DESKTOP__?.setMenuLanguage;
    if (!setMenuLanguage) return;
    const synchronize = (language = i18n.resolvedLanguage ?? i18n.language) => {
      const resolved = language.toLowerCase().split('-')[0];
      if (resolved === 'en' || resolved === 'ja') {
        void setMenuLanguage(resolved, formatNativeEditMenuShortcuts(), formatNativeScopeMenuShortcuts()).catch(() => {});
      }
    };
    synchronize();
    i18n.on('languageChanged', synchronize);
    return () => { i18n.off('languageChanged', synchronize); };
  }, []);
  return <SettingsContext.Provider value={{ open, isOpen: isOpen || isLensDatabaseOpen, publishGpu }}>
    {children}
    {isOpen && <SettingsDialog gpu={gpu} onClose={close} />}
    {isLensDatabaseOpen && window.__GENZOROOM_DESKTOP__ && <LensDatabaseDialog onClose={() => setLensDatabaseOpen(false)} />}
    {isAboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
  </SettingsContext.Provider>;
}
function AboutDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>('button')?.focus();
    // Native modal inertness does not suppress application-level window shortcuts.
    const blockOutside = (event: KeyboardEvent) => {
      if (event.target instanceof Node && element.contains(event.target)) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', blockOutside, true);
    window.addEventListener('keyup', blockOutside, true);
    return () => {
      window.removeEventListener('keydown', blockOutside, true);
      window.removeEventListener('keyup', blockOutside, true);
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="settings-dialog" aria-modal="true" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}>
    <header><h2 id={title}>{t('about.title')}</h2><button type="button" className="tool-button" onClick={onClose}>{t('about.close')}</button></header>
    <section aria-label={t('about.title')}>
      <dl>
        <div><dt>{t('about.application')}</dt><dd>{BUILD_INFO.name}</dd></div>
        <div><dt>{t('about.version')}</dt><dd>{BUILD_INFO.version}</dd></div>
        <div><dt>{t('about.build')}</dt><dd>{applicationBuildLabel(BUILD_INFO, t)}</dd></div>
        {BUILD_INFO.commit && <div><dt>{t('about.commit')}</dt><dd>{BUILD_INFO.commit.slice(0, 7)}</dd></div>}
        <div><dt>{t('about.license')}</dt><dd>AGPL-3.0-only</dd></div>
      </dl>
    </section>
  </dialog>;
}
function HomeGpuControl() {
  // A full pipeline probe is released immediately; Home never owns a live renderer.
  const gpu = useWorkspaceGpu('settings-home', true);
  return <WebGpuControl {...gpu} onChange={gpu.setPreference} />;
}
export function applicationBuildLabel(info: typeof BUILD_INFO, translate: (key: string) => string): string {
  if (info.channel === 'development') return translate('settings.development');
  if (info.channel === 'validation') return `${translate('settings.validation')} (${info.commit?.slice(0, 7)})`;
  return `${translate('settings.stable')} · ${info.version}`;
}
function ConnectionInformation() {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [backend, setBackend] = useState('checking');
  const [immich, setImmich] = useState('checking');
  const [about, setAbout] = useState<{ version?: string; build?: string; sourceRef?: string; error_code?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    setBackend('checking'); setImmich('checking'); setAbout(null);
    async function load(path: string) {
      const response = await fetch(`/api/${path}`, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Connection request failed');
      return response.json();
    }
    void Promise.allSettled([
      load('health').then(data => { if (active) setBackend(data.status === 'ok' ? 'connected' : 'failed'); }).catch(() => { if (active) setBackend('failed'); }),
      load('immich/status').then(data => { if (active) setImmich(data.connected === true ? 'connected' : data.configured === false ? 'notConfigured' : 'failed'); }).catch(() => { if (active) setImmich('failed'); }),
      load('immich/about').then(data => {
        if (!data || typeof data !== 'object' || (typeof data.version !== 'string' && typeof data.error_code !== 'string')) throw new Error('Invalid server information');
        if (active) setAbout(data);
      }).catch(() => { if (active) setAbout({ error_code: 'unreachable' }); }),
    ]).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [attempt]);
  return <>
    <div className="settings-connection-groups">
      <div className="settings-connection-group">
        <h4>{BUILD_INFO.name}</h4>
        <p>{applicationBuildLabel(BUILD_INFO, t)}</p>
        <p role="status">Backend: {t(`connection.${backend}`)}</p>
      </div>
      <div className="settings-connection-group">
        <h4>Immich</h4>
        <p role="status">{t(`connection.${immich}`)}</p>
        {about ? about.error_code ? <p className="error-text" role="status">{t(about.error_code === 'authentication_failed' ? 'settings.aboutPermission' : 'settings.aboutFailed')}</p>
          : <dl>{(['version', 'build', 'sourceRef'] as const).map(key => typeof about[key] === 'string' && <div key={key}><dt>{t(`settings.${key}`)}</dt><dd>{about[key]}</dd></div>)}</dl>
          : <p role="status">{t('connection.checking')}</p>}
        <button type="button" className="tool-button" onClick={() => setAttempt(value => value + 1)}>{t('settings.refresh')}</button>
      </div>
      <LightCraftInformation attempt={attempt} />
    </div>
  </>;
}

function LightCraftInformation({ attempt }: { attempt: number }) {
  const { t } = useTranslation();
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    setLabel(null);
    void fetch('/api/raw/capabilities', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('LightCraft unavailable');
      const data: unknown = await response.json();
      if (!active || controller.signal.aborted) return;
      const value = data as { state?: unknown; version?: unknown; artifact?: Record<string, unknown> } | null;
      const artifact = value?.artifact;
      // Only the backend's receipt/SHA-verified process identity may claim an installed version.
      const valid = value?.state === 'ready' && artifact && typeof artifact.version === 'string'
        && /^\d+\.\d+\.\d+$/.test(artifact.version) && artifact.version === value.version
        && typeof artifact.upstreamCommit === 'string' && /^[a-f0-9]{40}$/.test(artifact.upstreamCommit)
        && artifact.managedPatch === true && artifact.wholeFrameContract === 1;
      setLabel(valid ? artifact.version as string : null);
    }).catch(() => { if (active) setLabel(null); }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [attempt]);
  return <div className="settings-connection-group">
    <h4>LightCraft</h4>
    <p role="status">{label ? `LightCraft ${label}` : t('connection.unavailable')}</p>
  </div>;
}
export function SettingsDialog({ gpu, onClose }: { gpu: GpuStatus | null; onClose: () => void }) {
  const { t } = useTranslation(); const settings = useAppSettings();
  const rawAvailable = useRawCapability();
  const [language, setLanguage] = useState(currentLanguagePreference);
  const dialog = useRef<HTMLDialogElement>(null); const title = useId();
  const backdropPointerDown = useRef(false);
  const [selectionInfoOpen, setSelectionInfoOpen] = useState(false);
  const selectionInfo = useRef<HTMLButtonElement>(null);
  const selectionInfoPopover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectionInfoOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !selectionInfoPopover.current?.contains(event.target)
        && !selectionInfo.current?.contains(event.target)) setSelectionInfoOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [selectionInfoOpen]);
  const isBackdropPointer = (event: ReactPointerEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return false;
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom;
  };
  useLayoutEffect(() => {
    const element = dialog.current!; const previous = document.activeElement;
    element.showModal(); element.querySelector<HTMLElement>('button')?.focus();
    // Match existing modal isolation: native inertness alone does not stop window shortcuts.
    const blockOutside = (event: KeyboardEvent) => {
      if (event.target instanceof Node && element.contains(event.target)) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', blockOutside, true); window.addEventListener('keyup', blockOutside, true);
    return () => {
      window.removeEventListener('keydown', blockOutside, true); window.removeEventListener('keyup', blockOutside, true);
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="settings-dialog" aria-modal="true" aria-labelledby={title}
    onPointerDown={event => {
      event.stopPropagation();
      backdropPointerDown.current = event.button === 0 && isBackdropPointer(event);
    }}
    onPointerUp={event => {
      event.stopPropagation();
      const closeFromBackdrop = backdropPointerDown.current && isBackdropPointer(event);
      backdropPointerDown.current = false;
      if (closeFromBackdrop) onClose();
    }}
    onPointerCancel={event => { event.stopPropagation(); backdropPointerDown.current = false; }}
    onCancel={event => { event.preventDefault(); onClose(); }} onKeyUp={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled)'));
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
    <header><h2 id={title}>{t('settings.title')}</h2><button type="button" className="tool-button" onClick={onClose}>{t('settings.close')}</button></header>
    <section aria-labelledby={`${title}-general`}><h3 id={`${title}-general`}>{t('settings.general')}</h3>
      <label>{t('language.label')}<select value={language} onChange={event => { const value = event.target.value as LanguagePreference; setLanguage(value); void changeAppLanguage(value); }}>
        <option value="auto">{t('settings.autoLanguage')}</option>
        {SUPPORTED_LANGUAGES.map(code => <option key={code} value={code}>{t('language.nativeName', { lng: code, defaultValue: code })}</option>)}
      </select></label>
      <label>{t('settings.dateLocale')}<select value={settings.dateLocale} onChange={event => {
        const value = event.target.value as DateLocale;
        if (DATE_LOCALE_CHOICES.includes(value)) updateSetting('dateLocale', value);
      }}>
        <option value="auto">{t('settings.autoLocale')}</option>
        <option value="auto-language">{t('settings.autoLocaleLanguage')}</option>
        <option value="" disabled>────────────</option>
        {DATE_LOCALES.map(locale => <option key={locale} value={locale}>{t(`settings.regions.${locale}`)}</option>)}
      </select></label>
      <label>{t('settings.weekStart')}<select value={settings.weekStart} onChange={event => updateSetting('weekStart', event.target.value as WeekStart)}>
        <option value="auto">{t('settings.autoWeek')}</option><option value="sunday">{t('settings.sunday')}</option><option value="monday">{t('settings.monday')}</option>
      </select></label>
      <label>{t('settings.zoomNavigatorPosition')}<select value={settings.zoomNavigatorPosition} onChange={event => {
        const value = event.target.value as ZoomNavigatorPosition;
        if (ZOOM_NAVIGATOR_POSITIONS.includes(value)) updateSetting('zoomNavigatorPosition', value);
      }}>
        {ZOOM_NAVIGATOR_POSITIONS.map(value => <option key={value} value={value}>{t(`settings.zoomNavigatorPositions.${value}`)}</option>)}
      </select></label>
      <BinaryRadioChoice label={t('settings.showKeyboardShortcuts')} value={settings.showKeyboardShortcuts}
        onChange={value => updateSetting('showKeyboardShortcuts', value)} onLabel={t('settings.on')} offLabel={t('settings.off')} />
      <div className="anshitsu-initial-selection-row" onKeyDown={event => {
        if (event.key === 'Escape' && selectionInfoOpen) {
          event.preventDefault(); event.stopPropagation(); setSelectionInfoOpen(false); selectionInfo.current?.focus();
        }
      }}>
        <div className="anshitsu-initial-selection-label">
          <span>{t('settings.anshitsuInitialSelection')}</span>
          <button ref={selectionInfo} type="button" className="anshitsu-selection-info-button"
            aria-label={t('settings.anshitsuInitialSelectionInfoLabel')} aria-expanded={selectionInfoOpen}
            aria-controls={`${title}-anshitsu-selection-info`} onClick={() => setSelectionInfoOpen(open => !open)}>ⓘ</button>
          {selectionInfoOpen && <div ref={selectionInfoPopover} id={`${title}-anshitsu-selection-info`}
            className="anshitsu-selection-info" role="note">{t('settings.anshitsuInitialSelectionInfo')}</div>}
        </div>
        <div className="anshitsu-selection-options" role="radiogroup" aria-label={t('settings.anshitsuInitialSelection')}>
          {ANSHITSU_INITIAL_SELECTIONS.map(value => <label key={value}>
            <input type="radio" name={`${title}-anshitsu-initial-selection`} value={value}
              checked={effectiveAnshitsuSelection(settings.anshitsuInitialSelection, rawAvailable) === value}
              disabled={value !== 'nonRaw' && !rawAvailable}
              onChange={() => updateSetting('anshitsuInitialSelection', value as AnshitsuInitialSelection)} />
            <span>{t(`settings.anshitsuPresets.${value}`)}</span>
          </label>)}
        </div>
      </div>
    </section>
    <section aria-labelledby={`${title}-processing`}><h3 id={`${title}-processing`}>{t('settings.processing')}</h3>
      <div className="settings-webgpu-row">
        <span>WebGPU</span>
        {gpu ? <WebGpuControl {...gpu} onChange={gpu.setPreference} /> : <HomeGpuControl />}
      </div>
      <label>{t('settings.initialImage')}<select value={settings.initialImage} onChange={event => updateSetting('initialImage', event.target.value as InitialImage)}>
        <option value="auto">{t('settings.auto')}</option><option value="original">{t('settings.original')}</option><option value="preview">{t('settings.preview')}</option>
      </select></label>
    </section>
    <section aria-labelledby={`${title}-connection`}><h3 id={`${title}-connection`}>{t('settings.connection')}</h3>
      {window.__GENZOROOM_DESKTOP__ && <WindowsConnectionSettings onClose={onClose} />}
      <ConnectionInformation /></section>
  </dialog>;
}
