// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { AnshitsuPage } from './AnshitsuPage';
import { RawEditHistory } from './RawEditHistory';
import { commitAdjustmentEdits, isRegisteredAdjustment, keyboardAdjustment } from './adjustmentFocus';
import { SettingsProvider } from './SettingsDialog';
import i18n from './i18n';
import type { AssetDetail } from './assets';
import * as rawApi from './rawApi';
import * as editApi from './editStateApi';
import * as queueApi from './exportQueueApi';
import { rawSettings } from './test/rawSettings';
import { rawHistoryResult, rawHistoryData, fakeRawHistory } from './test/rawHistory';
import type { NativeScopeMenuState } from './DesktopLifecycle';
import { DesktopLifecycleProvider } from './DesktopLifecycle';
import { defaultRawDevelopmentPanelUi, RAW_DEVELOPMENT_PANEL_UI_KEY, updateSetting } from './appSettings';
import { isJpegEditClipboard, readEditClipboard } from './editClipboard';
import { frontendLogger } from './frontendLogging';
import './style.css';

function previewScopes(histogram: Omit<rawApi.RawPreviewScopes['histogram'], 'samples'>, marker: number): rawApi.RawPreviewScopes {
  const waveform = new Uint16Array(32768); waveform[marker] = marker;
  const vectorscope = new Uint32Array(257 * 257); vectorscope[marker] = marker * 100_000 + 7;
  return { histogram: { ...histogram, samples: marker }, waveform, vectorscope };
}

const base: AssetDetail = { id: '12345678-1234-4234-9234-123456789abc', filename: 'a.DNG',
  date: '2026-10-22', thumbnail_url: '/thumb', preview_url: '/immich-viewing', format: 'DNG', is_raw: true, exif: {} };
const jpeg = { ...base, id: '87654321-4321-4321-8321-cba987654321', filename: 'b.jpg', format: 'JPEG', is_raw: false };
const rawB = { ...base, id: '22222222-2222-4222-8222-222222222222', filename: 'c.DNG' };
const adjusted = vi.hoisted(() => vi.fn());
const developmentPolicy = vi.hoisted(() => ({ engine: 'lightcraft' as 'lightcraft' | 'jpeg' | null, loading: false }));
vi.mock('./useDevelopmentEngine', () => ({ useDevelopmentEngine: () => developmentPolicy }));
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(),
  fetchAssetDetail: vi.fn(async id => [base, jpeg, rawB].find(asset => asset.id === id)) }));
vi.mock('./editStateApi', async original => ({ ...await original<typeof import('./editStateApi')>(),
  getAssetEditState: vi.fn(async () => ({ state: null })), getAssetEditStatuses: vi.fn(async () => ({})),
  getRawAssetEditStatuses: vi.fn(async () => ({ [rawB.id]: true })) }));
vi.mock('./exportQueueApi', async original => ({ ...await original<typeof import('./exportQueueApi')>(), listExportQueue: vi.fn(async () => []), enqueueExportAssets: vi.fn(), dequeueExportAsset: vi.fn(async () => {}) }));
vi.mock('./AdjustedImage', () => ({ AdjustedImage: (props: unknown) => { adjusted(props); return <div data-jpeg-renderer />; } }));
vi.mock('./rawApi', async original => ({ ...await original<typeof import('./rawApi')>(),
  rawCapability: vi.fn(), createRawWorkspace: vi.fn(async () => 'workspace'), openRawDocument: vi.fn(async (workspaceId, assetId) => ({
    workspaceId, assetId, handle: 'handle', generation: 1, documentToken: 'token', revision: 1 })),
  closeRawDocument: vi.fn(async () => {}),
  discardRawWorkspace:vi.fn(async()=>{}), beginRawGeometry:vi.fn(), updateRawGeometry:vi.fn(), rawPreview: vi.fn(), readRawDocument: vi.fn(async doc => doc), readRawSettings: vi.fn(async doc => rawSettings(doc)),
  setRawControls: vi.fn(async (doc, patch) => ({ ...rawSettings(doc), revision: doc.revision + 1,
    settingsFingerprint: String(doc.revision + 1).padStart(64, '0'),
    values: { ...rawSettings(doc).values, ...patch } })), releaseRawWorkspace: vi.fn(async () => {}),
  readRawHistory: vi.fn(), saveRawHistory: vi.fn(),
  beginRawPointColorInteraction: vi.fn(async () => 'a'.repeat(32)),
  updateRawPointColorInteraction: vi.fn(async (_doc, _serial, _signal, _target, interaction) => interaction.sequence),
  cancelRawPointColorInteraction: vi.fn(async () => {}),
  beginRawCurveInteraction: vi.fn(async () => 'a'.repeat(32)), cancelRawCurveInteraction: vi.fn(async () => {}) }));
const commitHistory = vi.fn(async (request: rawApi.RawHistoryRequest): Promise<rawApi.RawHistoryResult> => rawHistoryResult(request));
let root: Root, host: HTMLDivElement;
function RouteHistoryControls() {
  const navigate = useNavigate();
  return <><button data-testid="route-back" onClick={() => navigate(-1)}>Back route</button>
    <button data-testid="route-forward" onClick={() => navigate(1)}>Forward route</button></>;
}
async function flush() { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); }); }
function dispatchPointer(target: Element, type: string, pointerId: number, clientX: number, clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId, button: 0, clientX, clientY });
  act(() => target.dispatchEvent(event));
}
async function mount(activeAssetId = base.id) {
  await act(async () => root.render(<MemoryRouter initialEntries={[{ pathname: `/anshitsu/${activeAssetId}`,
    state: { selectedAssets: [base, jpeg, rawB], activeAssetId } }]}><DesktopLifecycleProvider><SettingsProvider><Routes>
    <Route path="/anshitsu/:assetId" element={<><AnshitsuPage /><RouteHistoryControls /></>} />
    <Route path="/" element={<div data-gallery />} />
  </Routes></SettingsProvider></DesktopLifecycleProvider></MemoryRouter>));
  await flush();
}
beforeEach(async () => {
  developmentPolicy.engine = 'lightcraft'; developmentPolicy.loading = false;
  updateSetting('rawDevelopmentPanelUi', defaultRawDevelopmentPanelUi());
  vi.mocked(rawApi.readRawHistory).mockReset().mockImplementation(async doc => rawHistoryData(doc));
  vi.clearAllMocks();
  vi.mocked(queueApi.listExportQueue).mockResolvedValue([]);
  vi.mocked(queueApi.enqueueExportAssets).mockReset().mockImplementation(async ids => ids.map(assetId => ({ assetId, status: 'queued', queuedAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z' })));
  vi.mocked(editApi.getRawAssetEditStatuses).mockReset().mockResolvedValue({ [rawB.id]: true });
  await i18n.changeLanguage('en');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('Image', class { src = ''; naturalWidth = 16; naturalHeight = 12; decode() { return Promise.resolve(); } removeAttribute() {} });
  vi.stubGlobal('URL', class extends URL { static createObjectURL = () => 'blob:lightcraft'; static revokeObjectURL = vi.fn(); });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })));
  vi.mocked(rawApi.rawCapability).mockResolvedValue(true);
  vi.mocked(rawApi.openRawDocument).mockReset().mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
    handle: 'handle', generation: 1, documentToken: 'token', revision: 1 }));
  vi.mocked(rawApi.closeRawDocument).mockReset().mockResolvedValue();
  vi.mocked(rawApi.readRawSettings).mockReset().mockImplementation(async doc => rawSettings(doc));
  vi.mocked(rawApi.setRawControls).mockReset().mockImplementation(async (doc, patch) => ({ ...rawSettings(doc),
    revision: doc.revision + 1, settingsFingerprint: String(doc.revision + 1).padStart(64, '0'),
    values: { ...((doc as rawApi.RawSettings).values ?? rawSettings(doc).values), ...patch } }));
  vi.mocked(rawApi.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null});
  commitHistory.mockReset().mockImplementation(async request => rawHistoryResult(request));
  vi.mocked(rawApi.saveRawHistory).mockReset().mockImplementation(async request => request.action === 'initialize'
    ? rawHistoryResult(request) : commitHistory(request));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { act(() => root.unmount()); await flush(); host.remove(); delete window.__GENZOROOM_DESKTOP__; vi.useRealTimers(); vi.unstubAllGlobals(); updateSetting('rawDevelopmentPanelUi', defaultRawDevelopmentPanelUi()); window.localStorage.removeItem(RAW_DEVELOPMENT_PANEL_UI_KEY); frontendLogger.clear(); frontendLogger.setLevel('off'); });

async function editRaw() {
  const number = host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')!.closest('.adjustment-control')!
    .querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    number.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '1.25');
    number.dispatchEvent(new Event('input', { bubbles: true }));
    number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await flush();
}
async function clickText(text: string, scope: ParentNode = host) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!;
  expect(button).toBeDefined(); act(() => button.click()); await flush();
}
function thumbnailPosts() {
  return vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith('/rendered-thumbnail') && init?.method === 'POST');
}

it('routes a non-RAW asset through Native without fetching or rendering the legacy JPEG original', async () => {
  await mount(jpeg.id);
  expect(host.querySelector('.raw-camera-local-tone input')).not.toBeNull();
  expect(vi.mocked(rawApi.openRawDocument)).toHaveBeenCalledWith('workspace', jpeg.id);
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`/assets/${jpeg.id}/original`))).toBe(false);
  expect(host.querySelector('[data-jpeg-renderer]')).toBeNull();
  expect(host.querySelector('.viewer-panel img')?.getAttribute('src')).toBe('blob:lightcraft');
});

it('keeps the Native Histogram shortcut available and plots the adopted Native data', async () => {
  const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), y = new Uint32Array(256);
  r[42] = 100; g[88] = 80; b[173] = 60; y[120] = 50;
  vi.mocked(rawApi.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1,
    scopeData: previewScopes({ r, g, b, y }, 42) });
  await mount();
  const red = host.querySelector<HTMLButtonElement>('.histogram-channel-button.channel-r')!;
  expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toContain('42,14');
  expect(red.getAttribute('aria-pressed')).toBe('true');
  const event = new KeyboardEvent('keydown', { key: 'Unidentified', code: 'Numpad1', bubbles: true, cancelable: true });
  act(() => window.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(red.getAttribute('aria-pressed')).toBe('false');
});

function scopeKey(code: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init });
  act(() => target.dispatchEvent(event));
  return event.defaultPrevented;
}

it('shares Scope operations across the selector, keypad and Native View menu without requesting Preview', async () => {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const setScopeMenuState = vi.fn(async (_state: NativeScopeMenuState | null) => {});
  window.__GENZOROOM_DESKTOP__ = { respond: vi.fn(async () => {}), setScopeMenuState };
  const command = (id: string) => act(() => window.dispatchEvent(new Event('genzoroom:scope-' + id)));
  const state = () => setScopeMenuState.mock.lastCall?.[0];
  await mount();
  expect(state()).toMatchObject({ view: 'histogram', enabled: true, canSelectAll: true, scale: false, yOnly: false });
  const select = host.querySelector<HTMLSelectElement>('.scope-type-select')!;
  const scale = () => host.querySelector<HTMLButtonElement>('.histogram-scale-toggle')!;
  const previewCalls = vi.mocked(rawApi.rawPreview).mock.calls.length;
  const syncCalls = setScopeMenuState.mock.calls.length;
  command('histogram');
  expect(setScopeMenuState).toHaveBeenCalledTimes(syncCalls);
  expect(scopeKey('Digit4', { key: '4' })).toBe(false);
  expect(scopeKey('Numpad4', { shiftKey: true })).toBe(false);
  expect(scopeKey('Numpad4', { key: 'ArrowLeft' }, select)).toBe(false);
  expect(scopeKey('Numpad4', { repeat: true })).toBe(true);
  expect(select.value).toBe('histogram');
  expect(scopeKey('Numpad4', { key: 'ArrowLeft' })).toBe(true);
  expect(select.value).toBe('waveform');

  command('r');
  expect(state()?.channels.r).toBe(false);
  command('yOnly');
  expect(state()?.yOnly).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('.channel-r')?.disabled).toBe(true);
  command('r');
  expect(scopeKey('Numpad1')).toBe(false);
  expect(state()).toMatchObject({ yOnly: true, channels: { r: false } });
  scopeKey('Numpad0');
  expect(state()).toMatchObject({ yOnly: false, channels: { r: false } });

  command('scale');
  expect(state()?.scale).toBe(true);
  expect(scopeKey('Numpad5')).toBe(true);
  expect(state()).toMatchObject({ view: 'parade', scale: true });
  command('yOnly');
  expect(state()?.yOnly).toBe(false);
  expect(scopeKey('Numpad6')).toBe(true);
  expect(state()).toMatchObject({ view: 'vectorscope', scale: false });
  act(() => scale().click());
  expect(state()?.scale).toBe(true);
  expect(scopeKey('Numpad7')).toBe(true);
  expect(state()).toMatchObject({ view: 'histogram', scale: false });
  command('scale');
  expect(scale().getAttribute('aria-pressed')).toBe('true');
  command('vectorscope');
  expect(state()).toMatchObject({ view: 'vectorscope', scale: true });
  act(() => { select.value = 'waveform'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(state()).toMatchObject({ view: 'waveform', scale: true });
  expect(vi.mocked(rawApi.rawPreview)).toHaveBeenCalledTimes(previewCalls);

  const modal = document.createElement('div');
  modal.setAttribute('role', 'dialog');
  act(() => document.body.append(modal));
  await flush();
  expect(state()?.enabled).toBe(false);
  expect(scopeKey('Numpad7')).toBe(false);
  act(() => modal.remove());
  await flush();
  expect(state()?.enabled).toBe(true);

  act(() => window.dispatchEvent(new Event('genzoroom:open-settings')));
  await flush();
  expect(state()?.enabled).toBe(false);
  command('histogram');
  scopeKey('Numpad7');
  expect(select.value).toBe('waveform');

  act(() => root.render(<div data-gallery />));
  await flush();
  expect(state()).toBeNull();
  const gallerySyncs = setScopeMenuState.mock.calls.length;
  command('scale');
  expect(scopeKey('Numpad7')).toBe(false);
  expect(setScopeMenuState).toHaveBeenCalledTimes(gallerySyncs);
  canvas.mockRestore();
});

it('offers RGB Parade on LightCraft without new previews and falls back to Histogram on JPEG', async () => {
  const setScopeMenuState = vi.fn(async (_state: NativeScopeMenuState | null) => {});
  window.__GENZOROOM_DESKTOP__ = { respond: vi.fn(async () => {}), setScopeMenuState };
  const densityImages: ImageData[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: (image: ImageData) => { densityImages.push(image); },
    setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    stroke: vi.fn(), arc: vi.fn(), clip: vi.fn(), rect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), fillText: vi.fn(),
  } as unknown as CanvasRenderingContext2D));
  const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), y = new Uint32Array(256);
  const { waveform, vectorscope } = previewScopes({ r, g, b, y }, 42);
  vi.mocked(rawApi.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1,
    scopeData: { histogram: { r, g, b, y, samples: 1 }, waveform, vectorscope } });
  await mount();
  const select = host.querySelector<HTMLSelectElement>('.scope-type-select')!;
  expect([...select.options].map(option => option.value)).toEqual(['histogram', 'waveform', 'parade', 'vectorscope']);
  const previewCalls = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => { select.value = 'waveform'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
  expect(host.querySelector('.waveform-graph')).not.toBeNull();
  expect(host.querySelector('.histogram-graph')).toBeNull();
  expect(vi.mocked(rawApi.rawPreview)).toHaveBeenCalledTimes(previewCalls);
  act(() => { select.value = 'parade'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
  expect(host.querySelector('.waveform-graph')?.getAttribute('aria-label')).toContain('RGB Parade');
  expect(vi.mocked(rawApi.rawPreview)).toHaveBeenCalledTimes(previewCalls);
  act(() => { select.value = 'vectorscope'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
  await act(async () => { await i18n.changeLanguage('ja'); });
  expect([...select.options].at(-1)?.textContent).toBe('Vectorscope');
  expect(host.querySelector('.vectorscope-graph')?.getAttribute('aria-label')).toBe('ベクトルスコープ。横軸はCb、縦軸はCrです。');
  expect(host.querySelector('.histogram-scale-toggle')?.getAttribute('aria-label')).toBe('ベクトルスコープ倍率');
  const densityImage = densityImages.at(-1)!;
  expect(densityImage.data[(42 * 4) + 1]).toBe(255);
  expect(densityImage.data[(42 * 4) + 3]).toBeGreaterThan(0);
  expect([...densityImage.data.slice(0, 4)]).toEqual([0, 0, 0, 0]);
  expect(vi.mocked(rawApi.rawPreview)).toHaveBeenCalledTimes(previewCalls);

  developmentPolicy.engine = 'jpeg';
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click());
  await flush();
  const jpegSelect = host.querySelector<HTMLSelectElement>('.scope-type-select')!;
  expect(jpegSelect.value).toBe('histogram');
  expect([...jpegSelect.options].map(option => option.value)).toEqual(['histogram']);
  expect(setScopeMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'histogram', canSelectAll: false }));
  act(() => window.dispatchEvent(new Event('genzoroom:scope-vectorscope')));
  for (const code of ['Numpad4', 'Numpad5', 'Numpad6']) expect(scopeKey(code)).toBe(false);
  expect(scopeKey('Numpad7')).toBe(true);
  expect(jpegSelect.value).toBe('histogram');
  expect(host.querySelector('.waveform-graph')).toBeNull();
  expect(host.querySelector('.vectorscope-graph')).toBeNull();
});

it('synchronizes the Native Edit menu from the active LightCraft owner and dispatches through the copy handler', async () => {
  const setEditMenuState = vi.fn(async () => {});
  window.__GENZOROOM_DESKTOP__ = { respond: vi.fn(async () => {}), setEditMenuState };
  const copy = vi.spyOn(rawApi, 'readRawCopySettings').mockRejectedValue(new Error('copy rejected'));
  await mount();
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: true, copySelected: true, paste: false, pasteSelected: false });
  await act(async () => window.dispatchEvent(new Event('genzoroom:edit-copy-all')));
  await flush();
  expect(copy).toHaveBeenCalledOnce();
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: true, copySelected: true, paste: false, pasteSelected: false });

  act(() => window.dispatchEvent(new Event('genzoroom:open-settings')));
  await flush();
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: false, copySelected: false, paste: false, pasteSelected: false });
  await act(async () => window.dispatchEvent(new Event('genzoroom:edit-copy-all')));
  expect(copy).toHaveBeenCalledOnce();
  copy.mockRestore();
});

it('records a bounded diagnostic when the Native Edit menu IPC is denied', async () => {
  frontendLogger.clear();
  frontendLogger.setLevel('warn');
  window.__GENZOROOM_DESKTOP__ = { respond: vi.fn(async () => {}),
    setEditMenuState: vi.fn().mockRejectedValue(new Error('command set_native_edit_menu_state not allowed')) };
  await mount();
  const entry = frontendLogger.getEntries().find(item => item.component === 'desktop_menu' && item.event === 'edit_state.sync_failed');
  expect(entry?.context).toMatchObject({ command: 'set_native_edit_menu_state', errorCode: 'ipc_permission_denied', exceptionType: 'Error' });
});

it('routes all Native Edit menu entries through the existing JPEG clipboard operations', async () => {
  developmentPolicy.engine = 'jpeg';
  const setEditMenuState = vi.fn(async () => {});
  window.__GENZOROOM_DESKTOP__ = { respond: vi.fn(async () => {}), setEditMenuState };
  await mount(jpeg.id);
  await act(async () => window.dispatchEvent(new Event('genzoroom:edit-copy-all')));
  await flush();
  expect(isJpegEditClipboard(readEditClipboard())).toBe(true);
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: true, copySelected: true, paste: true, pasteSelected: true });

  await act(async () => window.dispatchEvent(new Event('genzoroom:edit-copy-selected')));
  expect(host.querySelector('dialog')).not.toBeNull();
  await flush();
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: false, copySelected: false, paste: false, pasteSelected: false });
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('dialog button')]
    .find(button => button.textContent === 'Cancel')!.click());
  await flush();
  await act(async () => window.dispatchEvent(new Event('genzoroom:edit-paste')));
  await flush();
  // Pasting a snapshot onto its source is an existing no-op and must not add History.
  expect(host.querySelectorAll('.edit-history li:not(.initial-state)')).toHaveLength(0);
  await act(async () => window.dispatchEvent(new Event('genzoroom:edit-paste-selected')));
  expect(host.querySelector('dialog')).not.toBeNull();
  await flush();
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: false, copySelected: false, paste: false, pasteSelected: false });
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('dialog button')]
    .find(button => button.textContent === 'Cancel')!.click());
  await flush();
  expect(host.querySelector('dialog')).toBeNull();
  await clickText('Back to Gallery');
  expect(host.querySelector('[data-gallery]')).not.toBeNull();
  expect(setEditMenuState).toHaveBeenLastCalledWith({ copyAll: false, copySelected: false, paste: false, pasteSelected: false });
});

it('keeps the Filmstrip switch guard through Document Close and successor initialization', async () => {
  const order: string[] = [];
  const model = historyBackend();
  const saveHistory = vi.mocked(rawApi.saveRawHistory).getMockImplementation()!;
  let finishHistory!: () => void;
  vi.mocked(rawApi.saveRawHistory).mockImplementation(request => request.action === 'undo'
    ? new Promise(resolve => { finishHistory = () => { order.push('save-ack'); resolve(model.save(request)); }; })
    : saveHistory(request));
  let finishOpen!: () => void;
  vi.mocked(rawApi.closeRawDocument).mockImplementation(async () => { order.push('close'); });
  vi.mocked(rawApi.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
    order.push(`open:${assetId}`);
    if (assetId === rawB.id) await new Promise<void>(resolve => { finishOpen = resolve; });
    return { workspaceId, assetId, handle: `handle:${assetId}`, generation: 1, documentToken: `token:${assetId}`, revision: 1 };
  });
  await mount();
  order.length = 0;
  historyKey();
  await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.at(-1)?.[0].action).toBe('undo');

  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click());
  await flush();
  expect(order).toEqual([]);
  expect(host.querySelector('.workspace-save-status')).not.toBeNull();
  await act(async () => finishHistory());
  await flush();
  expect(order).toEqual(['save-ack', 'close', `open:${rawB.id}`]);
  expect(host.querySelector<HTMLButtonElement>('.filmstrip-item[aria-current="true"]')?.getAttribute('aria-label')).toBe('c.DNG');
  expect(host.querySelector('.workspace-save-status')).not.toBeNull();

  const historyWrites = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  historyKey();
  expect(vi.mocked(rawApi.saveRawHistory)).toHaveBeenCalledTimes(historyWrites);
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[0].click());
  await flush();
  expect(vi.mocked(rawApi.openRawDocument).mock.calls.filter(([, id]) => id === base.id)).toHaveLength(1);
  expect(host.querySelector<HTMLButtonElement>('.filmstrip-item[aria-current="true"]')?.getAttribute('aria-label')).toBe('c.DNG');

  await act(async () => finishOpen());
  await flush();
  expect(host.querySelector('.workspace-save-status')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')?.disabled).toBe(false);
});

it('keeps active Filmstrip exclusion guarded until the replacement Document is initialized', async () => {
  let finishOpen!: () => void;
  vi.mocked(rawApi.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
    if (assetId === jpeg.id) await new Promise<void>(resolve => { finishOpen = resolve; });
    return { workspaceId, assetId, handle: `handle:${assetId}`, generation: 1, documentToken: `token:${assetId}`, revision: 1 };
  });
  await mount();
  const oldDocumentPreviewCount = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Exclude a.DNG from Filmstrip"]')!.click());
  await flush();
  expect(host.querySelector<HTMLButtonElement>('.filmstrip-item[aria-current="true"]')?.getAttribute('aria-label')).toBe('b.jpg');
  expect(host.querySelector('.workspace-save-status')).not.toBeNull();
  expect(host.querySelectorAll('.filmstrip-item')).toHaveLength(2);
  expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(oldDocumentPreviewCount).some(([doc]) => doc.assetId === base.id)).toBe(false);
  await act(async () => finishOpen());
  await flush();
  expect(host.querySelector('.workspace-save-status')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')?.disabled).toBe(false);
});

it('routes Back and Forward through the same guarded Document owner queue', async () => {
  await mount();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click());
  await flush();
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', rawB.id);

  let finishBackOpen!: () => void;
  vi.mocked(rawApi.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
    if (assetId === base.id) await new Promise<void>(resolve => { finishBackOpen = resolve; });
    return { workspaceId, assetId, handle: `handle:${assetId}`, generation: 1, documentToken: `token:${assetId}`, revision: 1 };
  });
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="route-back"]')!.click());
  await flush();
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', base.id);
  expect(host.querySelector('.workspace-save-status')).not.toBeNull();
  await act(async () => finishBackOpen());
  await flush();
  expect(host.querySelector('.workspace-save-status')).toBeNull();

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="route-forward"]')!.click());
  await flush();
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', rawB.id);
  expect(host.querySelector('.workspace-save-status')).toBeNull();
});

it('ends the switch guard only after a failed successor Open is exposed as an error', async () => {
  vi.mocked(rawApi.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
    if (assetId === rawB.id) throw new rawApi.RawApiError('raw_import_failed');
    return { workspaceId, assetId, handle: `handle:${assetId}`, generation: 1, documentToken: `token:${assetId}`, revision: 1 };
  });
  await mount();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click());
  await flush();
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', rawB.id);
  expect(host.querySelector('.workspace-save-status')).toBeNull();
  expect(host.querySelector('.viewer-panel')?.textContent).toContain('could not read this image');
});

it('refreshes inactive Native edit badges after a confirmed Recipe revision', async () => {
  let edited = false;
  vi.mocked(editApi.getRawAssetEditStatuses).mockImplementation(async ids => Object.fromEntries(ids.map(id => [id, edited])));
  commitHistory.mockImplementation(async request => {
    if (request.operation?.kind === 'opticsFlag' && request.operation.metadata.control === 'profile.camera_local_tone')
      edited = request.operation.metadata.enabled;
    if (request.operation?.kind === 'allReset') edited = false;
    const fingerprint = edited ? 'a'.repeat(64) : request.doc.importDefaultsFingerprint;
    const next = { ...request.doc as rawApi.RawSettings, cameraLocalTone: edited,
      settingsFingerprint: fingerprint, recipeFingerprint: fingerprint };
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  const statusCalls = vi.mocked(editApi.getRawAssetEditStatuses).mock.calls.length;
  act(() => host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.click());
  await flush();
  expect(vi.mocked(editApi.getRawAssetEditStatuses).mock.calls.length).toBeGreaterThan(statusCalls);
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-entry')[2].querySelector<HTMLButtonElement>('.filmstrip-item')!.click());
  await flush();
  expect(host.querySelectorAll<HTMLElement>('.filmstrip-entry')[0].querySelector('.edited-badge')).not.toBeNull();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-entry')[0].querySelector<HTMLButtonElement>('.filmstrip-item')!.click());
  await flush();
  act(() => host.querySelector<HTMLButtonElement>('.develop-panel .workspace-section-action')!.click());
  await flush();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-entry')[2].querySelector<HTMLButtonElement>('.filmstrip-item')!.click());
  await flush();
  expect(host.querySelectorAll<HTMLElement>('.filmstrip-entry')[0].querySelector('.edited-badge')).toBeNull();
});

it('shows clamped relative WB for Native legacy settings without writing until the user changes it', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    wb: { available: true, mode: 'custom', scale: 'legacy' }, values: { ...rawSettings(doc).values,
      'wb.temp': 50000, 'wb.tint': 140 } }));
  await mount();
  const temperature = host.querySelector<HTMLInputElement>('[data-adjustment-id="temperature"]')!;
  const tint = host.querySelector<HTMLInputElement>('[data-adjustment-id="tint"]')!;
  expect(temperature.min).toBe('-100'); expect(temperature.max).toBe('100'); expect(temperature.value).toBe('100');
  expect(tint.min).toBe('-100'); expect(tint.max).toBe('100'); expect(tint.value).toBe('100');
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
  const input = temperature.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '17');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await flush();
  const nativeTemp = 1e6 / (1e6 / 6500 - 0.8 * 17);
  expect(rawApi.setRawControls).toHaveBeenCalledWith(expect.objectContaining({ assetId: base.id }), { 'wb.temp': nativeTemp });
});

it.each([
  { scale: 'kelvin', assetId: base.id, native: 150, displayed: '150', min: '-150', max: '150' },
  { scale: 'legacy', assetId: jpeg.id, native: 150, displayed: '100', min: '-100', max: '100' },
])('uses the $scale tint range for the Slider display without changing Native state', async ({ scale, assetId, native, displayed, min, max }) => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    wb: { available: true, mode: 'custom', scale }, values: { ...rawSettings(doc).values, 'wb.tint': native } }));
  await mount(assetId);
  const slider = host.querySelector<HTMLInputElement>('[data-adjustment-id="tint"]')!;
  const number = slider.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(slider.min).toBe(min); expect(slider.max).toBe(max); expect(slider.value).toBe(displayed);
  expect(number.min).toBe(min); expect(number.max).toBe(max); expect(number.value).toBe(displayed);
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
});

it('does not start either editor or fall back to Immich preview while development policy is unavailable', async () => {
  developmentPolicy.engine = null;
  developmentPolicy.loading = false;
  await mount(jpeg.id);
  expect(vi.mocked(rawApi.openRawDocument)).not.toHaveBeenCalled();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`/assets/${jpeg.id}/original`))).toBe(false);
  expect(host.querySelector('.viewer-panel img')).toBeNull();
  expect(host.textContent).toContain('Could not get the development policy');
});

it('keeps the Viewer empty while development policy is still loading', async () => {
  developmentPolicy.engine = null;
  developmentPolicy.loading = true;
  await mount(jpeg.id);
  expect(vi.mocked(rawApi.openRawDocument)).not.toHaveBeenCalled();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`/assets/${jpeg.id}/original`))).toBe(false);
  expect(host.querySelector('.viewer-panel img')).toBeNull();
  expect(host.querySelector('.raw-preview-note')?.textContent).toContain('Checking the development policy');
});

it('keeps the Docker JPEG path on the legacy edit state and renderer', async () => {
  developmentPolicy.engine = 'jpeg';
  await mount(jpeg.id);
  expect(host.querySelector('.raw-camera-local-tone input')).toBeNull();
  expect(vi.mocked(rawApi.openRawDocument)).not.toHaveBeenCalled();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`/assets/${jpeg.id}/original`))).toBe(true);
  expect(host.querySelector('[data-jpeg-renderer]')).not.toBeNull();
});

it('uses persisted RAW badges and confirms RAW reset independently of JPEG clipboard support', async () => {
  const reset = vi.spyOn(rawApi, 'resetRawEdits').mockResolvedValue(undefined);
  await mount();
  expect(host.querySelectorAll('.edited-badge').length).toBeGreaterThan(0);
  await clickText(i18n.t('workspace.rawPreview.editReset'));
  expect(host.querySelector('dialog')).not.toBeNull();
  await clickText(i18n.t('workspace.historyContinue'), host.querySelector('dialog')!);
  expect(reset).toHaveBeenCalledWith(base.id, expect.any(Object));
  reset.mockRestore();
});
function desktop() {
  const respond = vi.fn(async () => {});
  window.__GENZOROOM_DESKTOP__ = { respond };
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
  return respond;
}

it('keeps mixed Filmstrip order and uses Native Preview for every asset under the LightCraft policy', async () => {
  await mount();
  expect([...host.querySelectorAll('.filmstrip-item')].map(item => item.getAttribute('aria-label'))).toEqual(['a.DNG', 'b.jpg', 'c.DNG']);
  const thumbnailSources = () => [...host.querySelectorAll('.filmstrip-item img')].map(image => image.getAttribute('src'));
  const sources = thumbnailSources();
  expect(sources).toHaveLength(3);
  expect(sources.every(src => src?.endsWith('/rendered-thumbnail'))).toBe(true);
  expect(host.querySelector('.viewer-panel img')?.getAttribute('src')).toBe('blob:lightcraft');
  expect(host.querySelector('.raw-preview-note')).toBeNull();
  expect(adjusted).not.toHaveBeenCalled();
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(vi.mocked(rawApi.openRawDocument)).toHaveBeenCalledWith('workspace', jpeg.id);
  expect(host.querySelector('[data-jpeg-renderer]')).toBeNull();
  expect(host.querySelector('.viewer-panel img')?.getAttribute('src')).toBe('blob:lightcraft');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click()); await flush();
  expect(host.querySelector('.viewer-panel img')?.getAttribute('src')).toBe('blob:lightcraft');
  expect(adjusted).not.toHaveBeenCalled();
  expect(thumbnailSources()).toEqual(sources);
});

it('keeps one Workspace through repeated mixed-asset switches and A-B-C-A revisit', async () => {
  await mount();
  const ids = [base.id, jpeg.id, rawB.id, base.id];
  for (const assetId of ids.slice(1)) {
    const item = [...host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')]
      .find(button => button.getAttribute('aria-label') === ({
        [base.id]: 'a.DNG', [jpeg.id]: 'b.jpg', [rawB.id]: 'c.DNG',
      }[assetId]))!;
    await act(async () => item.click());
    await flush();
    expect(host.querySelector('.workspace-save-status')).toBeNull();
  }

  expect(vi.mocked(rawApi.createRawWorkspace)).toHaveBeenCalledOnce();
  expect(vi.mocked(rawApi.openRawDocument).mock.calls.map(([workspaceId, assetId]) => [workspaceId, assetId]))
    .toEqual(ids.map(assetId => ['workspace', assetId]));
  expect(vi.mocked(rawApi.closeRawDocument).mock.calls.map(([doc]) => doc.assetId))
    .toEqual(ids.slice(0, -1));
  expect(rawApi.releaseRawWorkspace).not.toHaveBeenCalled();
  expect(host.querySelector('.viewer-panel img')?.getAttribute('src')).toBe('blob:lightcraft');
});

it('shows Native unavailability without falling back to the viewing Preview', async () => {
  vi.mocked(rawApi.rawCapability).mockResolvedValue(false);
  await mount();
  expect(host.querySelector('.viewer-panel img')).toBeNull();
  expect(host.textContent).toContain('LightCraft Native is unavailable');
  expect(rawApi.openRawDocument).not.toHaveBeenCalled();
});
it('wires native Before into the shared Viewer lazily without changing RAW edits or History', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), beforeKey: 'b'.repeat(64) }));
  const urls = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:after').mockReturnValueOnce('blob:before');
  const afterHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
  const beforeHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
  afterHistogram.r[35] = 100; beforeHistogram.r[91] = 100;
  let resolveBefore!: (frame: rawApi.RawFrame) => void;
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, _serial, _signal, kind = 'after') => kind === 'before'
    ? new Promise(resolve => { resolveBefore = resolve; })
    : { blob: new Blob(), width: 16, height: 12, epoch: 1, sequence: 1,
      scopeData: previewScopes(afterHistogram, 35) });
  await mount();
  expect(rawApi.rawPreview).toHaveBeenCalledTimes(1);
  const saves = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Before and after adjustments"]')!;
  expect(toggle.disabled).toBe(false);
  act(() => toggle.click()); await flush();
  expect(host.querySelector('.viewer-panel img')!.getAttribute('src')).toBe('blob:after');
  expect(host.textContent).toContain('Preparing Before');
  await act(async () => resolveBefore({ blob: new Blob(), width: 16, height: 12, epoch: 1, sequence: 1,
    kind: 'before', key: 'b'.repeat(64), scopeData: previewScopes(beforeHistogram, 91) })); await flush();
  expect(host.querySelector('.viewer-panel img')!.getAttribute('src')).toBe('blob:before');
  expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toContain('91,14');
  act(() => toggle.click()); act(() => toggle.click()); await flush();
  expect(rawApi.rawPreview).toHaveBeenCalledTimes(2);
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(saves);
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
  expect(adjusted).not.toHaveBeenCalled();
  urls.mockRestore();
});
it('pauses Show Range for Before and resumes the selected index without editing Native settings', async () => {
  const point = { lum: .42, chroma: .13, hue: 207.5, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 55, hue_range: 44, sat_range: 66, lum_range: 33 };
  const ordinaryHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
  ordinaryHistogram.r[31] = 100;
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), beforeKey: 'b'.repeat(64), point_colors: [point] }));
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target) => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
    ...(kind === 'before' ? { key: 'b'.repeat(64) } : {}), quality: target?.quality ?? 'full',
    scopeData: target?.pointColorRangeIndex === undefined ? previewScopes(ordinaryHistogram, 31) : null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
      fullWidth: 16, fullHeight: 12, aspect: 4 / 3, window: null } }));
  await mount();
  const ordinaryPath = host.querySelector('[data-channel="r"]')?.getAttribute('d');
  expect(ordinaryPath).toContain('31,14');
  const pointColorTitle = host.querySelector<HTMLButtonElement>('.raw-point-color-title')!;
  if (pointColorTitle.getAttribute('aria-expanded') !== 'true') act(() => pointColorTitle.click());
  const range = () => host.querySelector<HTMLInputElement>('.raw-point-color-range input')!;
  act(() => range().click()); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)?.[4]).toMatchObject({ pointColorRangeIndex: 0 });
  expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toBe(ordinaryPath);
  const beforeToggle = host.querySelector<HTMLButtonElement>('[aria-label="Before and after adjustments"]')!;
  const beforeCallStart = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => beforeToggle.click()); await flush();
  const duringBeforeCalls = vi.mocked(rawApi.rawPreview).mock.calls.slice(beforeCallStart);
  expect(duringBeforeCalls.some(([, , , kind]) => kind === 'before')).toBe(true);
  expect(duringBeforeCalls.some(([, , , kind, target]) => kind === 'after' && target?.pointColorRangeIndex === undefined)).toBe(true);
  expect(range().checked).toBe(true);
  const beforeOffStart = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => beforeToggle.click()); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(beforeOffStart).some(([, , , kind, target]) =>
    kind === 'after' && target?.pointColorRangeIndex === 0)).toBe(true);
  act(() => pointColorTitle.click()); await flush();
  expect(host.querySelector('.raw-point-color-range')).toBeNull();
  act(() => pointColorTitle.click()); await flush();
  expect(range().checked).toBe(false);
  expect(commitHistory).not.toHaveBeenCalled(); expect(rawApi.setRawControls).not.toHaveBeenCalled();
});

it('binds engine control specs to shared sliders and commits RAW values without JPEG rendering', async () => {
  await mount();
  const sliders = [...host.querySelectorAll<HTMLInputElement>('.adjustment-range')];
  expect(sliders).toHaveLength(30);
  expect(host.querySelector('[data-adjustment-id="optics.profileDistortion"]')).toBeNull();
  expect(sliders.map(slider => slider.dataset.adjustmentId)).toEqual([
    'exposure', 'contrast', 'highlights', 'whites', 'shadows', 'blacks',
    'temperature', 'tint', 'vibrance', 'saturation',
    'effects.texture', 'effects.clarity', 'effects.dehaze',
    'vignette.amount', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights',
    'detail.sharpenAmount', 'detail.sharpenRadius', 'detail.sharpenDetail', 'detail.sharpenMasking',
    'detail.nrLuminance', 'detail.nrDetail', 'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness',
    'optics.distortion', 'optics.vignetting', 'optics.vignettingMidpoint',
  ]);
  expect(sliders[0].min).toBe('-5'); expect(sliders[0].max).toBe('5'); expect(sliders[0].step).toBe('0.01');
  expect(sliders[6].min).toBe('2000'); expect(sliders[6].max).toBe('50000'); expect(sliders[6].step).toBe('50');
  expect(sliders[7].min).toBe('-150');
  expect(sliders[6].classList.contains('has-gradient')).toBe(true);
  expect(sliders[6].style.getPropertyValue('--adjustment-track-gradient')).toContain('#4e8ed9');
  expect(sliders[6].style.getPropertyValue('--adjustment-track-gradient')).toContain('#d86943');
  expect(sliders[7].style.getPropertyValue('--adjustment-track-gradient')).toContain('#4f9b62');
  expect(sliders[7].style.getPropertyValue('--adjustment-track-gradient')).toContain('#b05aa0');
  expect(sliders[19].min).toBe('0.5'); expect(sliders[19].max).toBe('3'); expect(sliders[19].step).toBe('0.1');
  expect(sliders[19].value).toBe('1');
  expect(sliders[19].closest('.adjustment-control')?.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('1.0');
  expect(sliders[19].disabled).toBe(true); expect(sliders[20].value).toBe('25'); expect(sliders[20].disabled).toBe(true);
  const actions = [...host.querySelectorAll<HTMLButtonElement>('.adjustment-power, .adjustment-reset, .adjustment-category-actions button, .develop-panel .workspace-section-action')];
  expect(actions).toHaveLength(44);
  expect(host.querySelectorAll('.adjustment-power')).toHaveLength(0);
  expect(actions.filter(button => button.disabled)).toHaveLength(7);
  const number = sliders[0].closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    number.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '1.25');
    number.dispatchEvent(new Event('input', { bubbles: true }));
    number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }); await flush();
  expect(rawApi.setRawControls).toHaveBeenCalledWith(expect.objectContaining({ revision: 1 }), { 'light.exposure': 1.25 });
  expect(rawApi.rawPreview).toHaveBeenCalledTimes(2); expect(adjusted).not.toHaveBeenCalled();
  expect(number.value).toBe('1.25'); expect(host.textContent).not.toContain('Development recipes are autosaved');
});

it('maps Alternate pointer previews for Sharpening controls and restores the ordinary Draft while dragging', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), process: 3 }));
  const ordinaryHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
  ordinaryHistogram.r[40] = 100;
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target) => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
    quality: target?.quality ?? 'full', scopeData: target?.sharpenPreview ? null : previewScopes(ordinaryHistogram, 40),
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 16, nativeHeight: 12, aspect: 4 / 3,
      fullWidth: 16, fullHeight: 12, window: null },
  }));
  await mount();
  const ordinaryPath = host.querySelector('[data-channel="r"]')?.getAttribute('d');
  expect(ordinaryPath).toContain('40,14');
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="detail.sharpenRadius"]')?.disabled).toBe(false);
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="detail.sharpenDetail"]')?.disabled).toBe(false);
  for (const [id, mode] of [['detail.sharpenAmount', 'grayscale'], ['detail.sharpenRadius', 'detail'],
    ['detail.sharpenDetail', 'detail'], ['detail.sharpenMasking', 'mask']] as const) {
    const slider = host.querySelector<HTMLInputElement>(`[data-adjustment-id="${id}"]`)!;
    const down = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(down, { button: 0, pointerId: 1, altKey: true });
    slider.value = String(Number(slider.value) + Number(slider.step));
    const start = vi.mocked(rawApi.rawPreview).mock.calls.length;
    act(() => { slider.dispatchEvent(down); slider.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(start).at(-1)?.[4]?.sharpenPreview).toBe(mode);
    expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toBe(ordinaryPath);
    const altRelease = vi.mocked(rawApi.rawPreview).mock.calls.length;
    act(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(altRelease).at(-1)?.[4]).not.toHaveProperty('sharpenPreview');
    const altPress = vi.mocked(rawApi.rawPreview).mock.calls.length;
    const altDown = new KeyboardEvent('keydown', { key: 'Alt', altKey: true });
    act(() => window.dispatchEvent(altDown)); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(altPress).at(-1)?.[4]?.sharpenPreview).toBe(mode);
    const cancel = vi.mocked(rawApi.rawPreview).mock.calls.length;
    act(() => window.dispatchEvent(new Event('pointercancel'))); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(cancel).at(-1)?.[4]).not.toHaveProperty('sharpenPreview');
  }
});

it('ends sharpen visualization on wheel, panel commit, and window blur', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), process: 3 }));
  await mount();
  const slider = host.querySelector<HTMLInputElement>('[data-adjustment-id="detail.sharpenRadius"]')!;
  const pointerDown = () => {
    const event = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(event, { button: 0, pointerId: 2, altKey: true });
    slider.value = String(Number(slider.value) + Number(slider.step));
    act(() => { slider.dispatchEvent(event); slider.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  pointerDown(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
  const wheelStart = vi.mocked(rawApi.rawPreview).mock.calls.length;
  const wheel = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheel, { deltaY: -1, shiftKey: true });
  act(() => slider.dispatchEvent(wheel));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); }); await flush();
  const wheelDraft = vi.mocked(rawApi.rawPreview).mock.calls.slice(wheelStart).at(-1)?.[4];
  expect(wheelDraft).toBeDefined();
  expect(wheelDraft).toMatchObject({ quality: 'draft' });
  expect(wheelDraft).not.toHaveProperty('sharpenPreview');
  const panelCommitStart = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => commitAdjustmentEdits(host.querySelector('.raw-adjustment-controls')!));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(panelCommitStart).at(-1)?.[4]).toMatchObject({ quality: 'full' });
  expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(panelCommitStart).at(-1)?.[4]).not.toHaveProperty('sharpenPreview');

  pointerDown(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
  const blurCommitStart = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => commitAdjustmentEdits(host.querySelector('.raw-adjustment-controls')!)); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(blurCommitStart).at(-1)?.[4]).not.toHaveProperty('sharpenPreview');

  pointerDown(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
  const blurStart = vi.mocked(rawApi.rawPreview).mock.calls.length;
  act(() => window.dispatchEvent(new Event('blur'))); await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.slice(blurStart).at(-1)?.[4]).not.toHaveProperty('sharpenPreview');
});
it('places all RAW optics controls after NR, uses readback History flags and preserves independent sections', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => doc.assetId !== base.id ? rawSettings(doc) : ({ ...rawSettings(doc),
    opticsFlags: { remove_ca: false, lens_profile: true },
    lensProfileInfo: { cameraMake: 'Example', cameraModel: 'Body', lensMake: 'Example', lensModel: 'Lens', lensId: 'lens-id',
      profileAvailable: true, profileSource: 'database', profileName: 'Example Lens Profile', profileApplied: true } }));
  commitHistory.mockImplementation(async request => {
    const fingerprint = String(request.doc.revision + 1).padStart(64, '0');
    const next = { ...(request.doc as rawApi.RawSettings), revision: request.doc.revision + 1,
      recipeRevision: request.expectedRecipeRevision + 1, recipeFingerprint: fingerprint, settingsFingerprint: fingerprint,
      lensProfileInfo: { cameraMake: 'Example', cameraModel: 'Body', lensMake: 'Example', lensModel: 'Lens', lensId: 'lens-id',
        profileAvailable: true, profileSource: 'database' as const, profileName: 'Example Lens Profile', profileApplied: false } };
    if (request.operation?.kind === 'opticsFlag') {
      const { control, enabled } = request.operation.metadata;
      if (control === 'profile.camera_local_tone') next.cameraLocalTone = enabled;
      else next.opticsFlags = { ...next.opticsFlags, [control === 'optics.lens_profile' ? 'lens_profile' : 'remove_ca']: enabled };
    }
    if (request.operation?.kind === 'sectionToggle') next.sections[request.operation.metadata.section] = request.operation.metadata.enabled;
    if (request.operation?.kind === 'sectionReset' && request.operation.metadata.section === 'optics') {
      next.sections.optics = true;
      next.opticsFlags = { remove_ca: false, lens_profile: false };
    }
    if (request.operation?.kind === 'allReset') next.cameraLocalTone = false;
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  const cameraLocalTone = host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!;
  expect(cameraLocalTone.checked).toBe(false);
  expect(cameraLocalTone.disabled).toBe(false);
  expect(host.querySelector('.raw-camera-local-tone')?.nextElementSibling?.classList.contains('raw-adjustment-category')).toBe(true);
  act(() => cameraLocalTone.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'opticsFlag', metadata: { control: 'profile.camera_local_tone', enabled: true } } }));
  expect(host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.checked).toBe(true);
  act(() => host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'opticsFlag', metadata: { control: 'profile.camera_local_tone', enabled: false } } }));
  expect(host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.checked).toBe(false);
  act(() => host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.click()); await flush();
  expect(host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.checked).toBe(true);
  const category = host.querySelectorAll('.raw-adjustment-category')[4];
  const titles = [...category.querySelectorAll('.raw-detail-controls h4')].map(item => item.textContent);
  expect(titles.slice(-2)).toEqual(['Noise Reduction', 'Color Noise Reduction']);
  const optics = category.querySelector<HTMLElement>('.raw-optics-panel')!;
  expect(optics).not.toBeNull();
  const opticsTitle = optics.querySelector<HTMLButtonElement>('.raw-optics-header .adjustment-category-title')!;
  expect(opticsTitle.getAttribute('aria-expanded')).toBe('true');
  expect(optics.getAttribute('aria-label')).toBe('Lens Corrections');
  const historyBeforeFold = commitHistory.mock.calls.length;
  act(() => opticsTitle.click());
  expect(opticsTitle.getAttribute('aria-expanded')).toBe('false');
  expect(optics.querySelector('.raw-optics-content')).toBeNull();
  expect(optics.querySelectorAll('.adjustment-category-actions button')).toHaveLength(2);
  expect(optics.querySelector('.raw-optics-header .adjustment-category-reset')).not.toBeNull();
  expect(commitHistory).toHaveBeenCalledTimes(historyBeforeFold);
  act(() => opticsTitle.click());
  expect(opticsTitle.getAttribute('aria-expanded')).toBe('true');
  expect(optics.querySelectorAll('.adjustment-range')).toHaveLength(5);
  const flags = [...optics.querySelectorAll<HTMLLabelElement>('.raw-optics-flag')];
  expect(flags).toHaveLength(2);
  expect(flags.map(label => label.children.length)).toEqual([2, 2]);
  expect(optics.textContent).toContain('Profile: Lens database · Example Lens Profile');
  const removeCaFlag = [...optics.querySelectorAll<HTMLLabelElement>('.raw-optics-flag')]
    .find(label => label.textContent?.includes('Remove Chromatic Aberration'))!.querySelector<HTMLInputElement>('input')!;
  act(() => removeCaFlag.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'operate', operation: {
    kind: 'opticsFlag', metadata: { control: 'optics.remove_ca', enabled: true } } }));
  expect([...optics.querySelectorAll<HTMLInputElement>('.raw-optics-flag input')][0].checked).toBe(true);
  act(() => optics.querySelector<HTMLInputElement>('.raw-optics-flag input')!.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'opticsFlag', metadata: { control: 'optics.remove_ca', enabled: false } } }));
  expect([...optics.querySelectorAll<HTMLInputElement>('.raw-optics-flag input')][0].checked).toBe(false);
  expect(optics.querySelectorAll('.adjustment-range')).toHaveLength(5);
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.profileDistortion"]')?.value).toBe('100');
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.profileVignetting"]')?.value).toBe('100');
  const profileFlag = flags[1].querySelector<HTMLInputElement>('input')!;
  act(() => profileFlag.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'opticsFlag', metadata: { control: 'optics.lens_profile', enabled: false } } }));
  expect(optics.querySelector('[data-adjustment-id="optics.profileDistortion"]')).toBeNull();
  act(() => [...optics.querySelectorAll<HTMLInputElement>('.raw-optics-flag input')][1].click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'opticsFlag', metadata: { control: 'optics.lens_profile', enabled: true } } }));
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.profileDistortion"]')?.value).toBe('100');
  const detailToggle = category.querySelector<HTMLButtonElement>('[data-category-switch]')!;
  act(() => detailToggle.click()); await flush();
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.distortion"]')!.disabled).toBe(false);
  expect(category.querySelector<HTMLInputElement>('[data-adjustment-id="detail.sharpenAmount"]')!.disabled).toBe(true);
  const fold = [...optics.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Defringe'))!;
  act(() => fold.click());
  expect(fold.getAttribute('aria-expanded')).toBe('true');
  for (const control of ['optics.defringePurple', 'optics.defringePurpleHueLo', 'optics.defringePurpleHueHi',
    'optics.defringeGreen', 'optics.defringeGreenHueLo', 'optics.defringeGreenHueHi', 'optics.caRed', 'optics.caBlue'])
    expect(optics.querySelector(`[data-adjustment-id="${control}"]`)).not.toBeNull();
  const opticsIds = ['optics.profileDistortion', 'optics.profileVignetting', 'optics.distortion', 'optics.vignetting',
    'optics.vignettingMidpoint', 'optics.defringePurple', 'optics.defringePurpleHueLo', 'optics.defringePurpleHueHi',
    'optics.defringeGreen', 'optics.defringeGreenHueLo', 'optics.defringeGreenHueHi', 'optics.caRed', 'optics.caBlue'];
  expect([...optics.querySelectorAll<HTMLInputElement>('.adjustment-range')].map(slider => slider.dataset.adjustmentId)).toEqual(opticsIds);
  for (const slider of optics.querySelectorAll<HTMLInputElement>('.adjustment-range')) {
    const spec = rawSettings({ workspaceId: '', handle: '', assetId: '', generation: 0, documentToken: '', revision: 0 })
      .controls.find(control => control.id === slider.dataset.adjustmentId)!;
    expect([slider.min, slider.max, slider.step]).toEqual([String(spec.min), String(spec.max), String(spec.step)]);
    expect(slider.value).toBe(String(spec.default));
  }
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.defringePurpleHueLo"]')!.disabled).toBe(true);
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.caRed"]')!.disabled).toBe(false);
  const gradient = (id: string) => optics.querySelector<HTMLInputElement>(`[data-adjustment-id="${id}"]`)!.style.getPropertyValue('--adjustment-track-gradient');
  expect(gradient('optics.defringePurpleHueLo')).toBe('linear-gradient(to right, #3d70d5 0%, #9957bd 100%)');
  expect(gradient('optics.defringePurpleHueHi')).toBe(gradient('optics.defringePurpleHueLo'));
  expect(gradient('optics.defringeGreenHueLo')).toBe('linear-gradient(to right, #c8d449 0%, #42b85e 100%)');
  expect(gradient('optics.defringeGreenHueHi')).toBe(gradient('optics.defringeGreenHueLo'));
  for (const [control, expected] of [['optics.defringePurpleHueLo', '30'], ['optics.defringePurpleHueHi', '70'],
    ['optics.defringeGreenHueLo', '40'], ['optics.defringeGreenHueHi', '60']])
    expect(optics.querySelector<HTMLInputElement>(`[data-adjustment-id="${control}"]`)!.value).toBe(expected);
  const historyBeforeNestedFold = commitHistory.mock.calls.length;
  act(() => opticsTitle.click());
  expect(optics.querySelector('.raw-optics-content')).toBeNull();
  expect(commitHistory).toHaveBeenCalledTimes(historyBeforeNestedFold);
  act(() => opticsTitle.click());
  expect(optics.querySelector('.raw-optics-fold-header button')?.getAttribute('aria-expanded')).toBe('true');
  expect(optics.querySelector<HTMLInputElement>('[data-adjustment-id="optics.distortion"]')?.value).toBe('0');
  const opticsPower = optics.querySelector<HTMLButtonElement>('.raw-optics-header [aria-pressed]')!;
  act(() => opticsPower.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'sectionToggle', metadata: { section: 'optics', enabled: false } } }));
  expect(optics.querySelector('.raw-optics-header .adjustment-category-reset')).not.toBeNull();
  act(() => optics.querySelector<HTMLButtonElement>('.raw-optics-header .adjustment-category-reset')!.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'sectionReset', metadata: { section: 'optics' } } }));
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click()); await flush();
  expect(host.querySelector('.raw-optics-panel')?.textContent).toContain('Profile information is unavailable');
  expect(host.querySelector('[data-adjustment-id="optics.profileDistortion"]')).toBeNull();
  expect(host.querySelector('.raw-optics-fold-header button')?.getAttribute('aria-expanded')).toBe('true');
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(host.querySelector('.raw-optics-panel')?.textContent).toContain('Profile information is unavailable');
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[0].click()); await flush();
  expect(host.querySelector('.raw-optics-panel')).not.toBeNull();
  expect(host.querySelector('.raw-optics-panel')?.textContent).toContain('Example Lens Profile');
  expect(host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.checked).toBe(false);
  act(() => host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.click()); await flush();
  expect(host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.checked).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>('.develop-panel .workspace-section-action')!.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: { kind: 'allReset', metadata: {} } }));
  expect(host.querySelector<HTMLInputElement>('.raw-camera-local-tone input')!.checked).toBe(false);
});
it.each([
  { source: 'unknown' as const, available: null, applied: null, label: 'Profile information is unavailable', disabled: false },
  { source: 'none' as const, available: false, applied: false, label: 'No matching profile is available', disabled: true },
])('distinguishes profile source $source from unavailable state', async ({ source, available, applied, label, disabled }) => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), opticsFlags: { remove_ca: false, lens_profile: true },
    lensProfileInfo: { cameraMake: null, cameraModel: null, lensMake: null, lensModel: null, lensId: null,
      profileAvailable: available, profileSource: source, profileName: null, profileApplied: applied } }));
  await mount();
  const panel = host.querySelector<HTMLElement>('.raw-optics-panel')!;
  expect(panel.textContent).toContain(label);
  expect(panel.querySelector<HTMLInputElement>('[data-adjustment-id="optics.profileDistortion"]')!.disabled).toBe(disabled);
});
it('enters RAW slider focus from the Viewer and follows the displayed row order', async () => {
  await mount();
  const viewer = host.querySelector<HTMLElement>('.viewer-panel')!;
  const sliders = [...host.querySelectorAll<HTMLInputElement>('.adjustment-range')];
  expect(document.activeElement).not.toBe(sliders[0]);
  act(() => viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(sliders[0]);
  const moveDown = (target: HTMLElement) => act(() => target.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'ArrowDown', ctrlKey: true, bubbles: true, cancelable: true,
  })));
  for (let index = 1; index < 6; index++) { moveDown(sliders[index - 1]); expect(document.activeElement).toBe(sliders[index]); }
  const colorTitle = host.querySelector<HTMLElement>('.raw-adjustment-category:nth-of-type(2) .adjustment-category-title')!;
  moveDown(sliders[5]); expect(document.activeElement).toBe(colorTitle);
  moveDown(colorTitle); expect(document.activeElement).toBe(sliders[6]);
  for (let index = 7; index < 10; index++) { moveDown(sliders[index - 1]); expect(document.activeElement).toBe(sliders[index]); }
  const curvesTitle = host.querySelector<HTMLElement>('.raw-adjustment-category:nth-of-type(3) .adjustment-category-title')!;
  const effectsTitle = host.querySelector<HTMLElement>('.raw-adjustment-category:nth-of-type(4) .adjustment-category-title')!;
  const effectsSubtitle = host.querySelector<HTMLElement>('.raw-adjustment-subsection-title')!;
  moveDown(sliders[9]); expect(document.activeElement).toBe(curvesTitle);
  moveDown(curvesTitle); expect(document.activeElement).toBe(effectsTitle);
  moveDown(effectsTitle); expect(document.activeElement).toBe(effectsSubtitle);
  moveDown(effectsSubtitle); expect(document.activeElement).toBe(sliders[10]);
  moveDown(sliders[10]); expect(document.activeElement).toBe(sliders[11]);
  moveDown(sliders[11]); expect(document.activeElement).toBe(sliders[12]);
  const detailTitle = host.querySelector<HTMLElement>('.raw-adjustment-category:nth-of-type(5) .adjustment-category-title')!;
  const vignetteTitle = host.querySelectorAll<HTMLElement>('.raw-adjustment-subsection-title')[1];
  moveDown(sliders[12]); expect(document.activeElement).toBe(vignetteTitle);
  const mode = host.querySelector<HTMLInputElement>('.raw-vignette-mode input:checked')!;
  moveDown(vignetteTitle); expect(document.activeElement).toBe(mode);
  moveDown(mode); expect(document.activeElement).toBe(sliders[13]);
  moveDown(sliders[13]); expect(document.activeElement).toBe(detailTitle);
  moveDown(detailTitle); expect(document.activeElement).toBe(sliders[18]);
});
it.each(['vignette.amount', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights', 'effects.texture', 'effects.clarity', 'effects.dehaze', 'detail.sharpenAmount', 'detail.sharpenMasking', 'detail.nrLuminance', 'detail.nrDetail', 'detail.nrColor',
  'detail.nrColorDetail', 'detail.nrColorSmoothness', 'optics.distortion', 'optics.caRed',
  'calibration.shadowsTint', 'calibration.redHue', 'calibration.redSat', 'calibration.greenHue',
  'calibration.greenSat', 'calibration.blueHue', 'calibration.blueSat'] as const)('uses existing pointer, wheel, keyboard, number and Reset gestures for %s', async control => {
  if (control.startsWith('vignette.') && control !== 'vignette.amount') vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), values: { ...rawSettings(doc).values, 'vignette.amount': -50 } }));
  await mount();
  if (control.startsWith('calibration.'))
    act(() => host.querySelector<HTMLButtonElement>('.raw-adjustment-category.is-calibration .adjustment-category-title')!.click());
  if (control === 'optics.caRed') {
    const fold = [...host.querySelectorAll<HTMLButtonElement>('.raw-optics-fold-header button')].find(button => button.textContent?.includes('Defringe'))!;
    act(() => fold.click());
  }
  const range = host.querySelector<HTMLInputElement>(`[data-adjustment-id="${control}"]`)!;
  const row = range.closest('.adjustment-control')!;
  const number = row.querySelector<HTMLInputElement>('input[type="number"]')!;
  const fixture = rawSettings({ workspaceId: '', handle: '', assetId: '', generation: 0, documentToken: '', revision: 0 });
  const spec = fixture.controls.find(item => item.id === control)!;
  expect([range.min, range.max, range.step]).toEqual([String(spec.min), String(spec.max), String(spec.step)]);
  expect(range.value).toBe(String(fixture.values[control]));
  const set = (element: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
  act(() => { range.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true })); set(range, '60'); });
  expect(commitHistory).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }))); await flush();
  expect(rawApi.setRawControls).toHaveBeenLastCalledWith(expect.anything(), { [control]: 60 });
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ control, action: 'commit' }));
  const commits = commitHistory.mock.calls.length;
  act(() => { range.focus(); range.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
  expect(range.value).toBe('70');
  act(() => { range.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, shiftKey: true, bubbles: true, cancelable: true })); });
  expect(range.value).toBe('71');
  // The next input is a boundary on the same shared slider, not a separate save owner.
  act(() => { number.focus(); set(number, '73'); number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await flush();
  expect(rawApi.setRawControls).toHaveBeenLastCalledWith(expect.anything(), { [control]: 73 });
  expect(commitHistory.mock.calls.length).toBe(commits + 1);
  act(() => row.querySelector<HTMLButtonElement>('.adjustment-reset')!.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'operate',
    operation: { kind: 'controlReset', metadata: { control } } }));
  expect(adjusted).not.toHaveBeenCalled();
});

it('reuses Detail category collapse, action navigation, toggle and Reset', async () => {
  commitHistory.mockImplementation(async request => {
    const next = structuredClone(request.doc);
    next.revision++; next.settingsFingerprint = String(next.revision).padStart(64, '0');
    if (request.operation?.kind === 'sectionToggle') next.sections.detail = request.operation.metadata.enabled;
    if (request.operation?.kind === 'sectionReset') Object.assign(next.values,
      Object.fromEntries(next.controls.filter(spec => spec.id.startsWith('detail.')).map(spec => [spec.id, spec.default])));
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  expect([...host.querySelectorAll('.raw-adjustment-category > .adjustment-category-header .adjustment-category-label')].map(item => item.textContent))
    .toEqual(['Basic', 'Color', 'Curves', 'Effects', 'Detail', 'Calibration']);
  const category = host.querySelectorAll('.raw-adjustment-category')[4];
  expect(category.textContent).toContain('Sharpening');
  const title = category.querySelector<HTMLButtonElement>('.adjustment-category-title')!;
  const toggle = category.querySelector<HTMLButtonElement>('[data-category-switch]')!;
  const reset = category.querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  act(() => title.focus()); historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, title);
  expect(document.activeElement).toBe(toggle);
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, toggle); expect(document.activeElement).toBe(reset);
  act(() => title.click()); expect(category.querySelector('.adjustment-range')).toBeNull();
  act(() => title.click()); expect(category.querySelectorAll('.raw-detail-controls .adjustment-range')).toHaveLength(9);
  act(() => toggle.click()); await flush();
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect(category.querySelector<HTMLInputElement>('.adjustment-range')!.value).toBe('40');
  expect(category.querySelector<HTMLInputElement>('.adjustment-range')!.disabled).toBe(true);
  act(() => reset.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: { kind: 'sectionReset', metadata: { section: 'detail' } } }));
  expect(category.querySelector<HTMLInputElement>('.adjustment-range')!.value).toBe('0');
  expect(category.querySelector<HTMLInputElement>('[data-adjustment-id="detail.nrDetail"]')!.value).toBe('50');
  expect(category.querySelector<HTMLInputElement>('[data-adjustment-id="detail.nrColor"]')!.value).toBe('0');
  act(() => toggle.click()); await flush(); expect(category.querySelector<HTMLInputElement>('.adjustment-range')!.disabled).toBe(false);
});

it('commits a number gesture before mode selection, updates Preview and makes reselect a no-op', async () => {
  commitHistory.mockImplementation(async request => {
    if (request.operation?.kind !== 'vignetteStyle') return rawHistoryResult(request);
    return rawHistoryResult({ ...request, doc: { ...request.doc, revision: request.doc.revision + 1,
      settingsFingerprint: 'e'.repeat(64), vignetteStyle: request.operation.metadata.style } });
  });
  await mount();
  const number = host.querySelector<HTMLInputElement>('[data-adjustment-id="vignette.amount"]')!.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  const paint = host.querySelector<HTMLInputElement>('.raw-vignette-mode input[value="paintOverlay"]')!;
  act(() => {
    number.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '-73');
    number.dispatchEvent(new Event('input', { bubbles: true }));
    paint.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    paint.click();
  }); await flush();
  expect(commitHistory.mock.calls.map(([request]) => request.action)).toEqual(['commit', 'operate']);
  expect(commitHistory.mock.calls[0][0].control).toBe('vignette.amount');
  expect(commitHistory.mock.calls[1][0].operation).toEqual({ kind: 'vignetteStyle', metadata: { style: 'paintOverlay' } });
  expect(paint.checked).toBe(true); expect(number.value).toBe('-73');
  expect(rawApi.rawPreview).toHaveBeenCalledTimes(2);
  expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)![0]).toMatchObject({ vignetteStyle: 'paintOverlay', revision: 3 });
  act(() => paint.click()); await flush(); expect(commitHistory).toHaveBeenCalledTimes(2);
});

it.each(['ja', 'en'])('keeps Effects eye in the category and Reset in Basic Effects in %s', async language => {
  await i18n.changeLanguage(language);
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    values: { ...rawSettings(doc).values, 'effects.texture': -31, 'effects.clarity': 62, 'effects.dehaze': 93 } }));
  commitHistory.mockImplementation(async request => {
    if (request.action !== 'operate') return rawHistoryResult(request);
    const next = structuredClone(request.doc);
    next.revision++; next.settingsFingerprint = String(next.revision).padStart(64, '0');
    if (request.operation?.kind === 'sectionToggle') next.sections.effects = request.operation.metadata.enabled;
    if (request.operation?.kind === 'sectionReset') Object.assign(next.values,
      { 'effects.texture': 0, 'effects.clarity': 0, 'effects.dehaze': 0 });
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  const categories = host.querySelectorAll('.raw-adjustment-category');
  expect([...categories].map(category => category.querySelector('.adjustment-category-label')!.textContent)).toEqual(language === 'ja'
    ? ['基本補正', 'カラー', 'カーブ', 'エフェクト', 'ディテール', 'キャリブレーション']
    : ['Basic', 'Color', 'Curves', 'Effects', 'Detail', 'Calibration']);
  const category = categories[3];
  const title = category.querySelector<HTMLButtonElement>('.adjustment-category-title')!;
  const subtitle = category.querySelector<HTMLElement>('.raw-adjustment-subsection-title')!;
  const reset = category.querySelector<HTMLButtonElement>('.raw-adjustment-subsection-header button')!;
  const toggle = category.querySelector<HTMLButtonElement>('[data-category-switch]')!;
  expect(category.querySelector('.adjustment-category-header .adjustment-category-reset')).toBeNull();
  expect(subtitle.textContent).toBe(language === 'ja' ? '基本エフェクト' : 'Basic Effects');
  expect(reset.getAttribute('aria-label')).toBe(language === 'ja' ? '基本エフェクトをリセット' : 'Reset Basic Effects');
  act(() => subtitle.focus()); historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, subtitle);
  expect(document.activeElement).toBe(reset);
  historyKey('ArrowLeft', { ctrlKey: false, shiftKey: true }, reset); expect(document.activeElement).toBe(subtitle);
  const ranges = () => [...category.querySelectorAll<HTMLInputElement>('.adjustment-range[data-adjustment-id^="effects."]')];
  expect(ranges().map(range => range.value)).toEqual(['-31', '62', '93']);
  act(() => toggle.click()); await flush();
  expect(ranges().every(range => range.disabled)).toBe(true);
  expect(ranges().map(range => range.value)).toEqual(['-31', '62', '93']);
  expect(reset.disabled).toBe(false);
  act(() => toggle.click()); await flush(); expect(ranges().every(range => !range.disabled)).toBe(true);
  // The subsection action must close the number gesture before its save lock can disable Reset.
  const number = ranges()[0].closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  const pointer = new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true });
  act(() => {
    number.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '-52');
    number.dispatchEvent(new Event('input', { bubbles: true })); reset.dispatchEvent(pointer);
  });
  expect(pointer.defaultPrevented).toBe(true);
  act(() => reset.click()); await flush();
  expect(commitHistory.mock.calls.slice(-2).map(([request]) => request.action)).toEqual(['commit', 'operate']);
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: { kind: 'sectionReset', metadata: { section: 'effects' } } }));
  expect(ranges().map(range => range.value)).toEqual(['0', '0', '0']);
  expect(category.querySelectorAll('h4')).toHaveLength(2);
  expect(category.textContent).not.toMatch(/Grain|粒子|workspace\./);
  await act(async () => title.click()); await flush(); expect(ranges()).toHaveLength(0);
  await act(async () => title.click()); await flush(); expect(ranges()).toHaveLength(3);
});

it('places display-only Curves between Grading and Effects and keeps channel switching local', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), curve: {
    master: [{ x: 0.25, y: 0.75 }], red: [{ x: 0.5, y: 0.25 }], green: [], blue: [],
  } }));
  commitHistory.mockImplementation(async request => {
    if (request.action === 'operate' && request.operation?.kind === 'curve') {
      const { channel } = request.operation.metadata;
      const curve = { ...request.doc.curve, [channel]: request.operation.points.map(([x, y]) => ({ x, y })) };
      return rawHistoryResult({ ...request, doc: { ...request.doc, curve } });
    }
    return rawHistoryResult(request);
  });
  await mount();
  const categories = [...host.querySelectorAll<HTMLElement>('.raw-adjustment-category')];
  expect(categories.map(category => category.querySelector('.adjustment-category-label')!.textContent))
    .toEqual(['Basic', 'Color', 'Curves', 'Effects', 'Detail', 'Calibration']);
  const curveCategory = categories[2];
  expect(curveCategory.querySelector('[data-category-switch]')).toBeNull();
  const curveReset = curveCategory.querySelector<HTMLButtonElement>('.adjustment-category-header .adjustment-category-reset')!;
  expect(curveReset.disabled).toBe(false);
  expect(curveCategory.querySelector<SVGPathElement>('[data-testid="raw-curve-line"]')!.getAttribute('d')).toContain('70,70');
  const historyWrites = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const nativeWrites = vi.mocked(rawApi.setRawControls).mock.calls.length;
  for (const channel of ['red', 'green', 'blue', 'master'])
    act(() => curveCategory.querySelector<HTMLButtonElement>(`[data-channel="${channel}"]`)!.click());
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.length).toBe(historyWrites);
  const graph = curveCategory.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  vi.spyOn(graph, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 256));
  act(() => graph.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 151.2, clientY: 128 })));
  await flush();
  expect(curveCategory.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(2);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.length).toBe(historyWrites + 1);
  expect(commitHistory.mock.calls.at(-1)?.[0].operation).toMatchObject({ kind: 'curve', metadata: { channel: 'master' } });
  const historyBeforeDrag = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const point = curveCategory.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  Object.defineProperty(point, 'setPointerCapture', { configurable: true, value: vi.fn() });
  Object.defineProperty(point, 'releasePointerCapture', { configurable: true, value: vi.fn() });
  const pointX = Number(point.getAttribute('cx')), pointY = Number(point.getAttribute('cy'));
  dispatchPointer(point, 'pointerdown', 31, pointX, pointY);
  dispatchPointer(graph, 'pointermove', 31, 180, 90);
  dispatchPointer(graph, 'pointerup', 31, 180, 90);
  await flush();
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(historyBeforeDrag + 1);
  expect(commitHistory.mock.calls.at(-1)?.[0].operation).toMatchObject({ kind: 'curve', metadata: { channel: 'master' } });
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
  const movedPoint = curveCategory.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  act(() => movedPoint.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  graph.focus();
  const historyBeforeDelete = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  act(() => graph.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })));
  await flush();
  expect(curveCategory.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(1);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.length).toBe(historyBeforeDelete + 1);
  historyKey('ArrowDown', { ctrlKey: false, shiftKey: true }, graph);
  expect(document.activeElement).toBe(host.querySelector<HTMLElement>('.raw-adjustment-category.is-effects .adjustment-category-title'));
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(historyWrites + 3);
  expect(rawApi.setRawControls).toHaveBeenCalledTimes(nativeWrites);
  expect(curveCategory.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!.dataset.channel).toBe('master');
});

it('keeps the Mixer subsection local, exposes eight independent colors, and uses Native control IDs', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), values: {
    ...rawSettings(doc).values, 'mixer.red.hue': 12.375, 'mixer.red.sat': -21.25,
    'mixer.blue.hue': -32.625, 'mixer.blue.lum': 44.5,
  } }));
  await mount();
  const color = host.querySelectorAll<HTMLElement>('.raw-adjustment-category')[1];
  const mixer = color.querySelector<HTMLElement>('.raw-color-mixer')!;
  const title = mixer.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!;
  expect(title.getAttribute('aria-expanded')).toBe('false');
  expect(mixer.querySelector('[data-adjustment-id^="mixer."]')).toBeNull();
  const operationsBeforeOpen = commitHistory.mock.calls.length;
  act(() => title.click()); await flush();
  expect(title.getAttribute('aria-expanded')).toBe('true');
  expect(commitHistory).toHaveBeenCalledTimes(operationsBeforeOpen);
  const swatches = [...mixer.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(swatches.map(swatch => swatch.getAttribute('aria-label')))
    .toEqual(['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta']);
  expect(swatches.map(swatch => swatch.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false', 'false']);
  expect(swatches.map(swatch => swatch.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1, -1]);
  const redHue = mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.red.hue"]')!;
  expect(redHue.min).toBe('-100'); expect(redHue.max).toBe('100'); expect(redHue.step).toBe('1');
  expect(redHue.value).toBe('12.375');
  expect(redHue.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('12');
  expect(redHue.closest('.adjustment-control')!.textContent).not.toContain('°');
  const bands = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];
  const colors = swatches.map(swatch => swatch.style.getPropertyValue('--mixer-swatch'));
  for (const [index, band] of bands.entries()) {
    act(() => swatches[index].click()); await flush();
    const track = (field: string) => mixer.querySelector<HTMLInputElement>(`[data-adjustment-id="mixer.${band}.${field}"]`)!
      .style.getPropertyValue('--adjustment-track-gradient');
    expect(track('hue')).toBe(`linear-gradient(to right, ${colors[(index + 7) % 8]} 0%, ${colors[index]} 50%, ${colors[(index + 1) % 8]} 100%)`);
    expect(track('sat')).toBe('');
    expect(track('lum')).toBe('');
  }
  act(() => swatches[0].click()); await flush();
  expect(mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.red.hue"]')!.value).toBe('12.375');
  expect(commitHistory).toHaveBeenCalledTimes(operationsBeforeOpen);
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
  act(() => swatches[5].click()); await flush();
  expect(swatches[5].getAttribute('aria-checked')).toBe('true');
  act(() => swatches[5].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
  expect(swatches[6].getAttribute('aria-checked')).toBe('true'); expect(document.activeElement).toBe(swatches[6]);
  act(() => swatches[6].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })));
  expect(swatches[5].getAttribute('aria-checked')).toBe('true'); expect(document.activeElement).toBe(swatches[5]);
  expect(mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.blue.hue"]')!.value).toBe('-32.625');
  expect(mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.blue.lum"]')!.value).toBe('44.5');
  expect(mixer.querySelector('[data-adjustment-id="mixer.red.hue"]')).toBeNull();
  act(() => color.querySelector<HTMLButtonElement>('.adjustment-category-title')!.click()); await flush();
  act(() => color.querySelector<HTMLButtonElement>('.adjustment-category-title')!.click()); await flush();
  const restoredMixer = color.querySelector<HTMLElement>('.raw-color-mixer')!;
  expect(restoredMixer.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')!.getAttribute('aria-label')).toBe('Blue');
  expect(restoredMixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.blue.hue"]')!.value).toBe('-32.625');
  act(() => restoredMixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.blue.hue"]')!
    .closest('.adjustment-control')!.querySelector<HTMLButtonElement>('.adjustment-reset')!.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'controlReset', metadata: { control: 'mixer.blue.hue' } } }));
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
  const liveSwatches = [...host.querySelectorAll<HTMLButtonElement>('.raw-color-mixer-swatch')];
  act(() => liveSwatches[0].focus());
  historyKey('ArrowDown', { ctrlKey: true, shiftKey: false }, liveSwatches[0]);
  expect(document.activeElement).toBe(host.querySelector('[data-adjustment-id="temperature"]'));
  act(() => liveSwatches[0].focus());
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: false }, liveSwatches[0]); await flush();
  expect(host.querySelector('.raw-color-mixer-swatch[aria-label="Orange"]')?.getAttribute('aria-checked')).toBe('true');
});

it.each(['ja', 'en'])('shows mutually exclusive Mixer target mode toggles in %s without editing Native state', async language => {
  await i18n.changeLanguage(language);
  await mount();
  const mixer = host.querySelector<HTMLElement>('.raw-color-mixer')!;
  act(() => mixer.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!.click()); await flush();
  const controls = mixer.querySelector<HTMLElement>('.raw-mixer-target-tools')!;
  expect(controls.firstElementChild?.tagName.toLowerCase()).toBe('span');
  expect(controls.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  const buttons = [...controls.querySelectorAll<HTMLButtonElement>('button')];
  expect(buttons.map(button => button.textContent)).toEqual(language === 'ja' ? ['色相', '彩度', '輝度'] : ['Hue', 'Saturation', 'Luminance']);
  expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(language === 'ja'
    ? ['色相ターゲット調整', '彩度ターゲット調整', '輝度ターゲット調整']
    : ['Hue targeted adjustment', 'Saturation targeted adjustment', 'Luminance targeted adjustment']);
  expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
  const historyCount = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  act(() => buttons[0].click()); await flush();
  expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
  act(() => buttons[1].click()); await flush();
  expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
  act(() => buttons[1].click()); await flush();
  expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
  expect(vi.mocked(rawApi.saveRawHistory)).toHaveBeenCalledTimes(historyCount);
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
});

it('retains panel folds and Mixer/Grading selections across A-B-A without creating edit operations', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => {
    const settings = rawSettings(doc);
    if (doc.assetId === jpeg.id) settings.values['mixer.blue.hue'] = 42.5;
    return settings;
  });
  await mount();
  const category = (name: string) => host.querySelector<HTMLButtonElement>(`.raw-adjustment-category.is-${name} .adjustment-category-title`)!;
  act(() => category('basic').click()); act(() => category('curves').click());
  act(() => category('effects').click()); act(() => category('detail').click());
  const mixerTitle = host.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!;
  const gradingTitle = host.querySelector<HTMLButtonElement>('.raw-color-grading-title')!;
  act(() => mixerTitle.click()); act(() => gradingTitle.click());
  act(() => host.querySelector<HTMLButtonElement>('.raw-color-mixer-swatch[aria-label="Blue"]')!.click());
  act(() => host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[2].click());
  const historyWrites = vi.mocked(rawApi.saveRawHistory).mock.calls.filter(([request]) => request.action !== 'initialize').length;
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
  expect(host.querySelector('.raw-color-mixer-swatch[aria-label="Blue"]')?.getAttribute('aria-checked')).toBe('true');
  expect(host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[2].checked).toBe(true);

  await act(async () => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(host.querySelector('.raw-color-mixer-title')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('.raw-color-grading-title')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.blue.hue"]')?.value).toBe('42.5');
  expect(host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[2].checked).toBe(true);
  expect(category('basic').getAttribute('aria-expanded')).toBe('false');
  expect(category('color').getAttribute('aria-expanded')).toBe('true');
  expect(category('curves').getAttribute('aria-expanded')).toBe('false');
  expect(category('effects').getAttribute('aria-expanded')).toBe('false');
  expect(category('detail').getAttribute('aria-expanded')).toBe('false');

  await act(async () => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[0].click()); await flush();
  expect(host.querySelector('.raw-color-mixer-swatch[aria-label="Blue"]')?.getAttribute('aria-checked')).toBe('true');
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.blue.hue"]')?.value).toBe('0');
  expect(host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[2].checked).toBe(true);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.filter(([request]) => request.action !== 'initialize')).toHaveLength(historyWrites);
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
});

it('routes Mixer slider changes through the shared Draft/Full preview and flush path', async () => {
  vi.useFakeTimers();
  await mount();
  const mixer = host.querySelector<HTMLElement>('.raw-color-mixer')!;
  act(() => mixer.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!.click()); await flush();
  const range = mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.red.hue"]')!;
  const previewsBefore = vi.mocked(rawApi.rawPreview).mock.calls.length;
  dispatchPointer(range, 'pointerdown', 71, 0, 0);
  inputValue(range, '18');
  await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
  expect(rawApi.setRawControls).toHaveBeenCalledWith(expect.objectContaining({ assetId: base.id }), { 'mixer.red.hue': 18 });
  expect(vi.mocked(rawApi.rawPreview).mock.calls.length).toBeGreaterThan(previewsBefore);
  dispatchPointer(range, 'pointerup', 71, 0, 0); await flush();
});

it('resets the Mixer with one History operation and locks its controls when Color is off', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    values: { ...rawSettings(doc).values, 'mixer.red.hue': 27, 'mixer.blue.sat': -42 } }));
  commitHistory.mockImplementation(async request => {
    const next = structuredClone(request.doc);
    if (request.operation?.kind === 'sectionToggle' && request.operation.metadata.section === 'color')
      next.sections.color = request.operation.metadata.enabled;
    if (request.operation?.kind === 'sectionReset' && request.operation.metadata.section === 'mixer')
      for (const control of Object.keys(next.values).filter(control => control.startsWith('mixer.')))
        next.values[control as keyof typeof next.values] = 0;
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  const color = host.querySelectorAll<HTMLElement>('.raw-adjustment-category')[1];
  const mixer = color.querySelector<HTMLElement>('.raw-color-mixer')!;
  act(() => mixer.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!.click()); await flush();
  const colorToggle = color.querySelector<HTMLButtonElement>('[data-category-switch]')!;
  act(() => colorToggle.click()); await flush();
  expect(mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.red.hue"]')!.disabled).toBe(true);
  expect([...mixer.querySelectorAll<HTMLButtonElement>('.raw-mixer-target-button')].every(button => button.disabled)).toBe(true);
  const reset = mixer.querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  expect(reset.disabled).toBe(true);
  // Restore the native category before exercising the Mixer section reset.
  act(() => colorToggle.click()); await flush();
  expect(reset.disabled).toBe(false);
  const historyCallsBefore = vi.mocked(rawApi.saveRawHistory).mock.calls.filter(([request]) => request.action === 'operate').length;
  act(() => reset.click()); await flush();
  const operations = vi.mocked(rawApi.saveRawHistory).mock.calls.filter(([request]) => request.action === 'operate');
  expect(operations).toHaveLength(historyCallsBefore + 1);
  expect(operations.at(-1)![0].operation).toEqual({ kind: 'sectionReset', metadata: { section: 'mixer' } });
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
});

it('commits an open Mixer number draft before its single section Reset operation', async () => {
  vi.useFakeTimers();
  historyBackend(0);
  await mount();
  const mixer = host.querySelector<HTMLElement>('.raw-color-mixer')!;
  act(() => mixer.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!.click()); await flush();
  const input = mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.red.hue"]')!
    .closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => input.focus()); inputValue(input, '42');
  const reset = mixer.querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  act(() => reset.click()); await flush();
  const requests = vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request);
  expect(requests.map(request => request.action)).toEqual(['initialize', 'commit', 'operate']);
  expect(requests[1].control).toBe('mixer.red.hue');
  expect(requests[1].doc.values['mixer.red.hue']).toBe(42);
  expect(requests[2].operation).toEqual({ kind: 'sectionReset', metadata: { section: 'mixer' } });
});

it.each(['ja', 'en'])('summarizes multi-control Reset History rows in %s without changing individual values', async language => {
  await i18n.changeLanguage(language);
  const doc = { workspaceId: 'workspace', assetId: base.id, handle: 'handle', generation: 1, documentToken: 'token', revision: 1 };
  const fakeRaw = { ...doc, settings: { ...rawSettings(doc), wb: { available: true, mode: 'custom', scale: 'kelvin' } },
    history: { initialized: true, cursor: 11, length: 11, selectedStepId: '00000000-0000-4000-8000-00000000000b' },
    historySteps: [
      { stepId: '00000000-0000-4000-8000-000000000001', kind: 'sectionReset', metadata: { section: 'mixer' },
        createdAt: '2026-11-14T00:00:00Z', changes: [{ control: 'mixer.red.hue', before: 12, after: 0 },
          { control: 'mixer.blue.sat', before: -7, after: 0 }] },
      { stepId: '00000000-0000-4000-8000-000000000002', kind: 'control', metadata: { control: 'mixer.blue.lum' },
        createdAt: '2026-11-14T00:00:00Z', changes: [{ control: 'mixer.blue.lum', before: 0, after: 15 }] },
      { stepId: '00000000-0000-4000-8000-000000000003', kind: 'wbReset', metadata: {},
        createdAt: '2026-11-14T00:00:00Z', changes: [{ control: 'wb.temp', before: 6100, after: 6500 },
          { control: 'wb.tint', before: 8, after: 0 }] },
      { stepId: '00000000-0000-4000-8000-000000000004', kind: 'colorReset', metadata: {},
        createdAt: '2026-11-14T00:00:00Z', changes: [{ control: 'color.vibrance', before: 20, after: 0 },
          { control: 'mixer.red.hue', before: 12, after: 0 }, { control: 'grading.balance', before: -10, after: 0 }] },
      ...(['grading', 'light', 'effects', 'detail', 'vignette', 'optics'] as const).map((section, index) => ({
        stepId: `00000000-0000-4000-8000-${String(index + 5).padStart(12, '0')}`, kind: 'sectionReset' as const,
        metadata: { section }, createdAt: '2026-11-14T00:00:00Z',
        changes: [{ control: section === 'light' ? 'light.exposure' as const : 'grading.balance' as const, before: 12, after: 0 }],
      })),
      { stepId: '00000000-0000-4000-8000-00000000000b', kind: 'allReset', metadata: {},
        createdAt: '2026-11-14T00:00:00Z', changes: [{ control: 'light.exposure', before: 1, after: 0 }] },
    ] };
  await act(async () => root.render(<RawEditHistory raw={fakeRaw as never} disabled={false} onReset={() => {}} />));
  const mixerReset = host.querySelector('li[value="1"]')?.textContent ?? '';
  const blueLuminance = host.querySelector('li[value="2"]')?.textContent ?? '';
  const wbReset = host.querySelector('li[value="3"]')?.textContent ?? '';
  const colorReset = host.querySelector('li[value="4"]')?.textContent ?? '';
  const gradingReset = host.querySelector('li[value="5"]')?.textContent ?? '';
  const basicReset = host.querySelector('li[value="6"]')?.textContent ?? '';
  const effectsReset = host.querySelector('li[value="7"]')?.textContent ?? '';
  const detailReset = host.querySelector('li[value="8"]')?.textContent ?? '';
  const vignetteReset = host.querySelector('li[value="9"]')?.textContent ?? '';
  const opticsReset = host.querySelector('li[value="10"]')?.textContent ?? '';
  const allReset = host.querySelector('li[value="11"]')?.textContent ?? '';
  expect(mixerReset).toContain(language === 'ja' ? 'カラーミキサーをリセット' : 'Reset Color Mixer');
  expect(wbReset).toContain(language === 'ja' ? 'ホワイトバランスをリセット' : 'Reset White Balance');
  expect(colorReset).toContain(language === 'ja' ? 'カラー全体をリセット' : 'Reset all Color adjustments');
  expect(gradingReset).toContain(language === 'ja' ? 'カラーグレーディングをリセット' : 'Reset Color Grading');
  expect(basicReset).toContain(language === 'ja' ? '基本補正をリセット' : 'Reset Basic');
  expect(effectsReset).toContain(language === 'ja' ? '基本エフェクトをリセット' : 'Reset Basic Effects');
  expect(detailReset).toContain(language === 'ja' ? 'ディテールをリセット' : 'Reset Detail');
  expect(vignetteReset).toContain(language === 'ja' ? '周辺光量補正をリセット' : 'Reset Vignette');
  expect(opticsReset).toContain(language === 'ja' ? 'レンズ補正をリセット' : 'Reset lens corrections');
  expect(allReset).toContain(language === 'ja' ? 'すべてリセット' : 'Reset all');
  for (const summary of [mixerReset, wbReset, colorReset, gradingReset, basicReset, effectsReset,
    detailReset, vignetteReset, opticsReset, allReset]) expect(summary).not.toContain(' → ');
  expect(blueLuminance).toContain(language === 'ja' ? 'ブルーの輝度' : 'Blue Luminance');
});

it('persists point additions and interior deletions through the existing curve History operation', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), curve: {
    master: [], red: [], green: [], blue: [],
  } }));
  commitHistory.mockImplementation(async request => {
    if (request.action === 'operate' && request.operation?.kind === 'curve') {
      const { channel } = request.operation.metadata;
      const curve = { ...request.doc.curve, [channel]: request.operation.points.map(([x, y]) => ({ x, y })) };
      return rawHistoryResult({ ...request, doc: { ...request.doc, curve } });
    }
    return rawHistoryResult(request);
  });
  await mount();
  const graph = host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  vi.spyOn(graph, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 256));

  const initialOperations = () => commitHistory.mock.calls.filter(([request]) => request.action === 'operate').length;
  const beforeSelection = initialOperations();
  const leftEndpoint = host.querySelector<SVGCircleElement>('[data-testid="raw-curve-point"]')!;
  act(() => leftEndpoint.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  graph.focus();
  act(() => graph.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })));
  expect(initialOperations()).toBe(beforeSelection);

  for (const channel of ['master', 'red', 'green', 'blue'] as const) {
    act(() => host.querySelector<HTMLButtonElement>(`[data-channel="${channel}"]`)!.click());
    act(() => graph.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 128, clientY: 186 })));
    await flush();
    const request = commitHistory.mock.calls.filter(([item]) => item.action === 'operate').at(-1)?.[0];
    expect(request).toMatchObject({ action: 'operate', operation: { kind: 'curve', metadata: { channel }, points: [
      [0, 0], [expect.closeTo(0.5, 6), expect.closeTo(0.25, 6)], [1, 1],
    ] } });
    expect(host.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(3);
  }

  act(() => host.querySelector<HTMLButtonElement>('[data-channel="blue"]')!.click());
  const middle = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  act(() => middle.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  graph.focus();
  const beforeDelete = initialOperations();
  act(() => graph.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })));
  await flush();
  expect(initialOperations()).toBe(beforeDelete + 1);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate').at(-1)?.[0].operation)
    .toEqual({ kind: 'curve', metadata: { channel: 'blue' }, points: [[0, 0], [1, 1]] });
  expect(host.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(2);
});

it('routes channel, graph, and category curve resets plus point context deletion through one History operation each', async () => {
  const initialCurve = {
    master: [{ x: 0, y: 0 }, { x: 0.5, y: 0.6 }, { x: 1, y: 1 }],
    red: [{ x: 0, y: 0 }, { x: 0.4, y: 0.7 }, { x: 1, y: 1 }],
    green: [{ x: 0, y: 0 }, { x: 0.6, y: 0.3 }, { x: 1, y: 1 }],
    blue: [{ x: 0, y: 0 }, { x: 0.3, y: 0.8 }, { x: 1, y: 1 }],
  };
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), curve: structuredClone(initialCurve) }));
  commitHistory.mockImplementation(async request => {
    const operation = request.operation;
    if (request.action === 'operate' && operation?.kind === 'curve') {
      const channel = operation.metadata.channel;
      const curve = { ...request.doc.curve, [channel]: operation.points.map(([x, y]) => ({ x, y })) };
      return rawHistoryResult({ ...request, doc: { ...request.doc, curve } });
    }
    if (request.action === 'operate' && operation?.kind === 'curveReset') {
      const channel = operation.metadata.channel;
      const curve = channel === 'point' ? { master: [], red: [], green: [], blue: [] }
        : { ...request.doc.curve, [channel]: [] };
      return rawHistoryResult({ ...request, doc: { ...request.doc, curve } });
    }
    return rawHistoryResult(request);
  });
  await mount();
  const categories = [...host.querySelectorAll<HTMLElement>('.raw-adjustment-category')];
  const category = categories.find(item => item.classList.contains('is-curves'))!;
  const operationCount = () => commitHistory.mock.calls.filter(([request]) => request.action === 'operate').length;
  const context = (target: Element) => act(() => target.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: 80, clientY: 90,
  })));
  const selectMenuItem = async () => {
    const item = document.querySelector<HTMLButtonElement>('.raw-curve-context-menu [role="menuitem"]')!;
    expect(item).toBeDefined(); act(() => item.click()); await flush();
  };
  const curve = () => host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;

  const beforeRedReset = operationCount();
  context(category.querySelector<HTMLButtonElement>('[data-channel="red"]')!);
  await selectMenuItem();
  expect(operationCount()).toBe(beforeRedReset + 1);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate').at(-1)?.[0].operation)
    .toEqual({ kind: 'curveReset', metadata: { channel: 'red' } });
  expect(category.querySelector('[data-channel="red"]')).not.toBeNull();
  expect(category.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(3);

  act(() => category.querySelector<HTMLButtonElement>('[data-channel="green"]')!.click());
  const beforeGraphReset = operationCount();
  context(curve()); await selectMenuItem();
  expect(operationCount()).toBe(beforeGraphReset + 1);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate').at(-1)?.[0].operation)
    .toEqual({ kind: 'curveReset', metadata: { channel: 'green' } });

  act(() => category.querySelector<HTMLButtonElement>('[data-channel="master"]')!.click());
  const middle = category.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  const beforeDelete = operationCount();
  context(middle); await selectMenuItem();
  expect(operationCount()).toBe(beforeDelete + 1);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate').at(-1)?.[0].operation)
    .toEqual({ kind: 'curve', metadata: { channel: 'master' }, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }].map(point => [point.x, point.y]) });

  const reset = category.querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  expect(reset.disabled).toBe(false);
  const beforeAllReset = operationCount();
  act(() => reset.click()); await flush();
  expect(operationCount()).toBe(beforeAllReset + 1);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate').at(-1)?.[0].operation)
    .toEqual({ kind: 'curveReset', metadata: { channel: 'point' } });
  for (const channel of ['master', 'red', 'green', 'blue']) {
    act(() => category.querySelector<HTMLButtonElement>(`[data-channel="${channel}"]`)!.click());
    expect(category.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(2);
  }
  expect(reset.disabled).toBe(false);
});

async function retryCurveSaveAndRelease() {
  const requests = commitHistory.mock.calls.length;
  const failed = commitHistory.mock.calls.at(-1)![0];
  const retryLabel = i18n.t('workspace.rawPreview.retrySave');
  expect(rawApi.releaseRawWorkspace).not.toHaveBeenCalled();
  await clickText(retryLabel);
  expect(commitHistory).toHaveBeenCalledTimes(requests + 1);
  expect(commitHistory.mock.calls.at(-1)![0]).toEqual(failed);
  expect(host.textContent).not.toContain(retryLabel);
  expect(exposure().disabled).toBe(false);
  await act(async () => root.render(null));
  await flush();
  expect(rawApi.releaseRawWorkspace).toHaveBeenCalledExactlyOnceWith('workspace');
}

it('locks out duplicate curve edits while an operation is pending and discards the local draft on failure', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), curve: {
    master: [], red: [], green: [], blue: [],
  } }));
  let rejectOperation!: (cause: Error) => void;
  commitHistory.mockImplementationOnce(() => new Promise((_, reject) => { rejectOperation = reject; }));
  await mount();
  const graph = host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  vi.spyOn(graph, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 256));
  act(() => graph.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 128, clientY: 186 })));
  await flush();
  expect(commitHistory).toHaveBeenCalledOnce();

  act(() => graph.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 151, clientY: 128 })));
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(host.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(3);
  const middle = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  dispatchPointer(middle, 'pointerdown', 80, Number(middle.getAttribute('cx')), Number(middle.getAttribute('cy')));
  dispatchPointer(graph, 'pointermove', 80, 170, 90);
  dispatchPointer(graph, 'pointerup', 80, 170, 90);
  expect(graph.classList.contains('is-dragging')).toBe(false);
  expect(commitHistory).toHaveBeenCalledOnce();

  await act(async () => { rejectOperation(new rawApi.RawSaveError('raw_connection_failed', 'unknown')); });
  await flush();
  expect(host.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(2);
  expect(commitHistory).toHaveBeenCalledOnce();
  await retryCurveSaveAndRelease();
});

it('sends one immutable curve History operation only after a changed drag reaches Pointer Up', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), curve: {
    master: [], red: [{ x: 0, y: 0 }, { x: 0.5, y: 0.6 }, { x: 1, y: 1 }], green: [], blue: [],
  } }));
  commitHistory.mockImplementation(async request => {
    if (request.action === 'operate' && request.operation?.kind === 'curve') {
      const { channel } = request.operation.metadata;
      const curve = { ...request.doc.curve, [channel]: request.operation.points.map(([x, y]) => ({ x, y })) };
      return rawHistoryResult({ ...request, doc: { ...request.doc, curve } });
    }
    return rawHistoryResult(request);
  });
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('[data-channel="red"]')!.click());
  const graph = host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  vi.spyOn(graph, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 256));
  const point = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  Object.defineProperty(point, 'setPointerCapture', { configurable: true, value: vi.fn() });
  Object.defineProperty(point, 'releasePointerCapture', { configurable: true, value: vi.fn() });
  const writesBefore = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const previewsBefore = vi.mocked(rawApi.rawPreview).mock.calls.length;
  dispatchPointer(point, 'pointerdown', 71, 128, 104.8);
  dispatchPointer(graph, 'pointermove', 71, 154, 94);
  dispatchPointer(graph, 'pointermove', 71, 166, 82);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.length).toBe(writesBefore);
  expect(vi.mocked(rawApi.rawPreview).mock.calls.length).toBe(previewsBefore);
  expect(Number(host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1].getAttribute('cx'))).toBe(166);

  dispatchPointer(graph, 'pointerup', 71, 170, 70);
  await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.length).toBe(writesBefore + 1);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate')).toHaveLength(1);
  expect(commitHistory.mock.calls.at(-1)?.[0].operation).toMatchObject({ kind: 'curve', metadata: { channel: 'red' } });
  const operation = commitHistory.mock.calls.at(-1)?.[0].operation;
  expect(operation?.kind).toBe('curve');
  if (operation?.kind === 'curve') {
    expect(operation.points[1][0]).toBeCloseTo((170 - 12) / 232);
    expect(operation.points[1][1]).toBeCloseTo(1 - (70 - 12) / 232);
  }
  expect(Number(host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1].getAttribute('cx'))).toBe(170);
  dispatchPointer(graph, 'pointerup', 71, 170, 70);
  await flush();
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate')).toHaveLength(1);

  const settledPoint = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  Object.defineProperty(settledPoint, 'setPointerCapture', { configurable: true, value: vi.fn() });
  dispatchPointer(settledPoint, 'pointerdown', 72, 170, 70);
  dispatchPointer(graph, 'pointerup', 72, 170, 70);
  dispatchPointer(settledPoint, 'pointerdown', 73, 170, 70);
  dispatchPointer(graph, 'pointermove', 73, 180, 60);
  dispatchPointer(graph, 'pointercancel', 73, 180, 60);
  dispatchPointer(settledPoint, 'pointerdown', 74, 170, 70);
  dispatchPointer(graph, 'pointermove', 74, 180, 60);
  act(() => graph.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await flush();
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate')).toHaveLength(1);
  expect(Number(host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1].getAttribute('cx'))).toBe(170);

  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_connection_failed', 'unknown'));
  const retryPoint = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1];
  Object.defineProperty(retryPoint, 'setPointerCapture', { configurable: true, value: vi.fn() });
  dispatchPointer(retryPoint, 'pointerdown', 75, 170, 70);
  dispatchPointer(graph, 'pointermove', 75, 182, 56);
  dispatchPointer(graph, 'pointerup', 75, 182, 56);
  await flush();
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate')).toHaveLength(2);
  expect(Number(host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[1].getAttribute('cx'))).toBe(170);
  await retryCurveSaveAndRelease();
});

it('finishes a curve drag before switching RAW documents and refreshes RGB from the new document', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), curve: {
    master: doc.assetId === base.id ? [{ x: 0.25, y: 0.75 }] : [{ x: 0.75, y: 0.25 }],
    red: [], green: [], blue: [],
  } }));
  await mount();
  const firstGraph = host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  vi.spyOn(firstGraph, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 256));
  act(() => host.querySelector<HTMLButtonElement>('[data-channel="red"]')!.click());
  const point = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[0];
  const release = vi.fn();
  Object.defineProperty(point, 'setPointerCapture', { configurable: true, value: vi.fn() });
  Object.defineProperty(point, 'releasePointerCapture', { configurable: true, value: release });
  const pointX = Number(point.getAttribute('cx')), pointY = Number(point.getAttribute('cy'));
  const historyWrites = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  dispatchPointer(point, 'pointerdown', 32, pointX, pointY);
  dispatchPointer(firstGraph, 'pointermove', 32, 170, 90);
  await flush();
  expect(rawApi.beginRawCurveInteraction).toHaveBeenCalledOnce();
  expect(vi.mocked(rawApi.beginRawCurveInteraction).mock.calls[0][2]).toBe('points');
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(historyWrites);
  dispatchPointer(firstGraph, 'pointerup', 32, 170, 90);
  await flush();
  expect(release).toHaveBeenCalledWith(32);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate')).toHaveLength(1);
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click());
  await flush();
  const graph = host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', rawB.id);
  expect(graph.dataset.channel).toBe('master');
  expect(host.querySelectorAll('[data-testid="raw-curve-point"]')).toHaveLength(1);
  expect(host.querySelector<SVGPathElement>('[data-testid="raw-curve-line"]')!.getAttribute('d')).toContain('186,186');
  expect(rawApi.setRawControls).not.toHaveBeenCalled();
});

it('rejects RAW document switching while a curve interaction is unconfirmed, then resumes it when staying', async () => {
  await mount();
  const firstGraph = host.querySelector<SVGSVGElement>('[data-testid="raw-curve-graph"]')!;
  vi.spyOn(firstGraph, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 256));
  act(() => host.querySelector<HTMLButtonElement>('[data-channel="red"]')!.click());
  const point = host.querySelectorAll<SVGCircleElement>('[data-testid="raw-curve-point"]')[0];
  const capture = vi.fn(), release = vi.fn();
  Object.defineProperty(point, 'setPointerCapture', { configurable: true, value: capture });
  Object.defineProperty(point, 'releasePointerCapture', { configurable: true, value: release });
  dispatchPointer(point, 'pointerdown', 33, Number(point.getAttribute('cx')), Number(point.getAttribute('cy')));
  dispatchPointer(firstGraph, 'pointermove', 33, 170, 90);
  await flush();
  expect(rawApi.beginRawCurveInteraction).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenCalledWith(33);
  const historyWrites = vi.mocked(rawApi.saveRawHistory).mock.calls.length;

  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click());
  await flush();
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain('The development recipe could not be saved');
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', base.id);
  expect(rawApi.openRawDocument).not.toHaveBeenCalledWith('workspace', rawB.id);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls).toHaveLength(historyWrites);
  expect(rawApi.cancelRawCurveInteraction).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();

  act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
    .find(button => button.textContent === 'Stay on this photo')!.click());
  await flush();
  dispatchPointer(firstGraph, 'pointerup', 33, 170, 90);
  await flush();
  expect(release).toHaveBeenCalledWith(33);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'operate')).toHaveLength(1);
  expect(rawApi.cancelRawCurveInteraction).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(rawApi.openRawDocument).not.toHaveBeenCalledWith('workspace', rawB.id);
});

it.each(['ja', 'en'])('separates NR subheadings, accessible Detail names and zero-amount dependents in %s', async language => {
  await i18n.changeLanguage(language);
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => {
    const settings = rawSettings(doc);
    settings.values['detail.nrColor'] = 0;
    return settings;
  });
  await mount();
  const category = host.querySelectorAll('.raw-adjustment-category')[4];
  expect([...category.querySelectorAll('.raw-detail-controls h4')].map(item => item.textContent)).toEqual(language === 'ja'
    ? ['シャープネス', 'ノイズリダクション', 'カラーノイズリダクション'] : ['Sharpening', 'Noise Reduction', 'Color Noise Reduction']);
  expect(category.querySelector('.raw-optics-header .adjustment-category-label')?.textContent).toBe(language === 'ja' ? 'レンズ補正' : 'Lens Corrections');
  expect(category.querySelector('.raw-optics-flag')?.textContent).toContain(language === 'ja' ? '色収差を除去' : 'Remove Chromatic Aberration');
  const lum = category.querySelector<HTMLInputElement>('[data-adjustment-id="detail.nrDetail"]')!;
  const color = category.querySelector<HTMLInputElement>('[data-adjustment-id="detail.nrColorDetail"]')!;
  expect(lum.getAttribute('aria-label')).toBe(language === 'ja' ? '輝度ノイズ軽減のディテール' : 'Luminance Noise Reduction Detail');
  expect(color.getAttribute('aria-label')).toBe(language === 'ja' ? 'カラーノイズ軽減のディテール' : 'Color Noise Reduction Detail');
  expect(lum.closest('.adjustment-control')!.querySelector('label')!.textContent).toBe(language === 'ja' ? 'ディテール' : 'Detail');
  expect(color.closest('.adjustment-control')!.querySelector('label')!.textContent).toBe(language === 'ja' ? 'ディテール' : 'Detail');
  for (const id of ['detail.nrDetail', 'detail.nrColorDetail', 'detail.nrColorSmoothness']) {
    const range = category.querySelector<HTMLInputElement>(`[data-adjustment-id="${id}"]`)!;
    expect(range.disabled).toBe(false);
    expect(range.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!.disabled).toBe(false);
  }
});

it('skips unavailable WB sliders when acquiring initial RAW focus', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementationOnce(async doc => ({ ...rawSettings(doc), wb: { available: false, mode: 'asShot', scale: 'legacy' } }));
  await mount();
  const viewer = host.querySelector<HTMLElement>('.viewer-panel')!;
  const sliders = [...host.querySelectorAll<HTMLInputElement>('.adjustment-range')];
  act(() => viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, bubbles: true, cancelable: true })));
  expect(sliders[6].disabled).toBe(true); expect(sliders[7].disabled).toBe(true);
  expect(document.activeElement).toBe(sliders[0]);
});
it('disables only WB when Kelvin capability is unknown', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementationOnce(async doc => ({ ...rawSettings(doc), wb: { available: false, mode: 'asShot', scale: 'legacy' } }));
  await mount();
  const sliders = [...host.querySelectorAll<HTMLInputElement>('.adjustment-range')];
  expect(sliders.slice(6, 8).every(slider => slider.disabled)).toBe(true);
  expect(sliders.filter(slider => slider.disabled).map(slider => slider.dataset.adjustmentId)).toEqual(['temperature', 'tint', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights', 'detail.sharpenRadius', 'detail.sharpenDetail', 'optics.vignettingMidpoint']);
});

it('shows a five-digit temperature with an overlaid K suffix while WB Reset updates both fields', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementationOnce(async doc => ({ ...rawSettings(doc),
    values: { ...rawSettings(doc).values, 'wb.temp': 11000, 'wb.tint': 26 } }));
  commitHistory.mockImplementation(async request => {
    if (request.action !== 'operate') return rawHistoryResult(request);
    const settings = { ...request.doc, revision: request.doc.revision + 1, settingsFingerprint: '8'.repeat(64),
      recipeFingerprint: '8'.repeat(64), values: { ...request.doc.values, 'wb.temp': 4875, 'wb.tint': 13 } };
    return rawHistoryResult({ ...request, doc: settings });
  });
  await mount();
  const temp = host.querySelector('[data-adjustment-id="temperature"]')!.closest('.adjustment-control')!;
  const input = temp.querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(input.value).toBe('11000');
  expect(temp.querySelectorAll('.adjustment-number-suffix')).toHaveLength(1);
  expect(temp.querySelector('.adjustment-number-suffix')?.textContent).toBe('K');
  expect(input.parentElement?.classList.contains('adjustment-number-wrap')).toBe(true);
  expect(input.parentElement?.querySelector('.adjustment-number-suffix')).not.toBeNull();
  const rows = [...host.querySelectorAll<HTMLElement>('.raw-adjustment-controls .adjustment-control')];
  expect(rows).toHaveLength(30);
  expect(rows.every(row => row.querySelector('.adjustment-number-wrap input[type="number"]')
    && row.querySelectorAll('.adjustment-value-controls .adjustment-reset').length === 1)).toBe(true);
  const reset = temp.querySelector<HTMLButtonElement>('.adjustment-reset')!;
  expect(reset.title).toBe(i18n.t('workspace.rawPreview.wbResetAsShot'));
  const pointer = new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true });
  act(() => {
    input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '12000');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    reset.dispatchEvent(pointer);
  });
  expect(pointer.defaultPrevented).toBe(true);
  act(() => reset.click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit', 'operate']);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.at(-1)![0]).toMatchObject({ action: 'operate',
    operation: { kind: 'controlReset', metadata: { control: 'wb.temp' } } });
  expect(input.value).toBe('4875');
  expect(host.querySelector('[data-adjustment-id="tint"]')!.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('13');
});

it('retains values across category OFF/ON and permits Reset while OFF on the same History owner', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementationOnce(async doc => ({ ...rawSettings(doc),
    values: { ...rawSettings(doc).values, 'light.exposure': 1 } }));
  commitHistory.mockImplementation(async request => {
    const next = structuredClone(request.doc);
    next.revision++; next.settingsFingerprint = String(next.revision).padStart(64, '0'); next.recipeFingerprint = next.settingsFingerprint;
    const operation = request.operation!;
    if (operation.kind === 'sectionToggle') next.sections[operation.metadata.section] = operation.metadata.enabled;
    else if (operation.kind === 'sectionReset') next.values['light.exposure'] = 0;
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  const categories = host.querySelectorAll('.raw-adjustment-category');
  expect(categories).toHaveLength(6);
  expect(categories[0].querySelector('.adjustment-category-label')!.textContent).toBe('Basic');
  const toggle = categories[0].querySelector<HTMLButtonElement>('.adjustment-category-icon')!;
  const reset = categories[0].querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  act(() => toggle.click()); await flush();
  expect(exposure().disabled).toBe(true); expect(exposure().value).toBe('1'); expect(reset.disabled).toBe(false);
  act(() => toggle.click()); await flush();
  expect(exposure().disabled).toBe(false); expect(exposure().value).toBe('1');
  act(() => toggle.click()); await flush();
  act(() => reset.click()); await flush();
  expect(exposure().disabled).toBe(true); expect(exposure().value).toBe('0');
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.at(-1)![0].operation).toEqual({ kind: 'sectionReset', metadata: { section: 'light' } });
});

it('keeps the overlaid suffix outside the numeric temperature value during Enter and Escape editing', async () => {
  await mount();
  const row = host.querySelector('[data-adjustment-id="temperature"]')!.closest('.adjustment-control')!;
  const input = row.querySelector<HTMLInputElement>('input[type="number"]')!;
  const enterValue = (value: string, key: string) => act(() => {
    input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  enterValue('11000', 'Enter'); await flush();
  expect(input.value).toBe('11000');
  expect(vi.mocked(rawApi.setRawControls).mock.calls.at(-1)![1]).toEqual({ 'wb.temp': 11000 });
  enterValue('12000', 'Escape'); await flush();
  expect(input.value).toBe('11000');
  expect(input.parentElement?.querySelector('.adjustment-number-suffix')?.textContent).toBe('K');
});

it('navigates RAW category controls in title, toggle, Reset order without activating them', async () => {
  await mount();
  const header = host.querySelectorAll<HTMLElement>('.raw-adjustment-category .adjustment-category-header')[1];
  const title = header.querySelector<HTMLButtonElement>('.adjustment-category-title')!;
  const toggle = header.querySelector<HTMLButtonElement>('[data-category-switch]')!;
  const reset = header.querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  const enabled = toggle.getAttribute('aria-pressed');
  const historyCount = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const move = (element: HTMLElement, key: string) => historyKey(key, { ctrlKey: false, shiftKey: true }, element);
  act(() => title.focus()); move(title, 'ArrowRight'); expect(document.activeElement).toBe(toggle);
  move(toggle, 'ArrowRight'); expect(document.activeElement).toBe(reset);
  move(reset, 'ArrowLeft'); expect(document.activeElement).toBe(toggle);
  move(toggle, 'ArrowLeft'); expect(document.activeElement).toBe(title);
  expect(toggle.getAttribute('aria-pressed')).toBe(enabled);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls).toHaveLength(historyCount);
});

it('uses the owning top-level category when navigating from RAW lens correction controls', async () => {
  await mount();
  const lensTitle = () => host.querySelector<HTMLButtonElement>('.raw-optics-panel .adjustment-category-title')!;
  if (lensTitle().getAttribute('aria-expanded') !== 'true') { act(() => lensTitle().click()); await flush(); }
  const effects = host.querySelector<HTMLElement>('.raw-adjustment-category.is-effects .adjustment-category-title')!;
  const calibration = host.querySelector<HTMLElement>('.raw-adjustment-category.is-calibration .adjustment-category-title')!;
  const move = (target: HTMLElement, key: string) => act(() => historyKey(key, { ctrlKey: true, shiftKey: true }, target));
  act(() => lensTitle().focus()); move(lensTitle(), 'ArrowUp'); await flush(); expect(document.activeElement).toBe(effects);
  act(() => lensTitle().focus()); move(lensTitle(), 'ArrowDown'); await flush(); expect(document.activeElement).toBe(calibration);
  const lensToggle = () => host.querySelector<HTMLInputElement>('.raw-optics-panel .raw-optics-flag input')!;
  act(() => lensToggle().focus()); move(lensToggle(), 'ArrowUp'); await flush(); expect(document.activeElement).toBe(effects);
  act(() => lensToggle().focus()); move(lensToggle(), 'ArrowDown'); await flush(); expect(document.activeElement).toBe(calibration);
});

it('commits a pending RAW number edit once when category navigation leaves its input', async () => {
  await mount();
  const input = exposure().closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  const color = host.querySelector<HTMLButtonElement>('.raw-adjustment-category.is-color .adjustment-category-title')!;
  act(() => input.focus()); inputValue(input, '1.25');
  historyKey('ArrowDown', { ctrlKey: true, shiftKey: true }, input);
  await flush();
  expect(document.activeElement).toBe(color);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit']);
});

it('moves through an unchanged RAW number input without starting a save or History commit', async () => {
  await mount();
  const range = exposure();
  const row = range.closest('.adjustment-control')!;
  const input = row.querySelector<HTMLInputElement>('input[type="number"]')!;
  const reset = row.querySelector<HTMLButtonElement>('.adjustment-reset')!;
  const historyCalls = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const historyReads = vi.mocked(rawApi.readRawHistory).mock.calls.length;

  act(() => range.focus());
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, range);
  expect(document.activeElement).toBe(input);
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, input);

  expect(document.activeElement).toBe(reset);
  expect(reset.disabled).toBe(false);
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls).toHaveLength(historyCalls);
  expect(vi.mocked(rawApi.readRawHistory).mock.calls).toHaveLength(historyReads);
});

it.each(['Enter', ' '])('leaves RAW Reset activation to the native %s button action', async key => {
  const model = historyBackend(0);
  await mount();
  const header = host.querySelectorAll<HTMLElement>('.raw-adjustment-category .adjustment-category-header')[1];
  const title = header.querySelector<HTMLButtonElement>('.adjustment-category-title')!;
  const reset = header.querySelector<HTMLButtonElement>('.adjustment-category-reset')!;
  act(() => title.focus());
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, title);
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, document.activeElement as HTMLElement);
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, document.activeElement as HTMLElement);
  expect(document.activeElement).toBe(reset);
  const before = vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action);
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => reset.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(before);
  act(() => reset.click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.at(-1)?.[0].operation).toEqual({
    kind: 'colorReset', metadata: {},
  });
  expect(model.cursor()).toBe(0);
});

it('keeps focus on a RAW individual Reset after Shift navigation settles a numeric edit', async () => {
  vi.useFakeTimers();
  const model = historyBackend(0);
  await mount();
  let resolveCommit!: () => void;
  let pendingRequest: rawApi.RawHistoryRequest | undefined;
  const trace: string[] = [];
  vi.mocked(rawApi.saveRawHistory).mockImplementation(request => request.action === 'initialize' ? Promise.resolve(model.save(request))
    : new Promise(resolve => { pendingRequest = request; trace.push(`history.${request.action}`); resolveCommit = () => resolve(model.save(request)); }));
  const row = exposure().closest('.adjustment-control')!;
  const input = row.querySelector<HTMLInputElement>('input[type="number"]')!;
  const reset = row.querySelector<HTMLButtonElement>('.adjustment-reset')!;
  input.addEventListener('blur', () => trace.push('number.blur'));
  reset.addEventListener('focus', () => trace.push('reset.focus'));
  reset.addEventListener('blur', () => trace.push('reset.blur'));
  act(() => input.focus()); inputValue(input, '1.25');
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, input);
  await flush();
  expect(pendingRequest?.action).toBe('commit');
  expect(trace.indexOf('reset.focus')).toBeGreaterThanOrEqual(0);
  expect(trace.indexOf('number.blur')).toBeGreaterThanOrEqual(0);
  expect(trace.indexOf('number.blur')).toBeLessThan(trace.indexOf('reset.focus'));
  expect(trace.indexOf('number.blur')).toBeLessThan(trace.indexOf('history.commit'));
  expect(reset.disabled).toBe(true);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit']);

  // Chromium drops focus when a focused native button becomes disabled; jsdom does not.
  if (document.activeElement === reset) {
    reset.disabled = false; act(() => reset.blur()); reset.disabled = true;
  }
  expect(trace.indexOf('reset.blur')).toBeGreaterThan(trace.indexOf('reset.focus'));
  expect(document.activeElement).toBe(document.body);
  await act(async () => resolveCommit()); await flush();
  expect(reset.disabled).toBe(false);
  expect(document.activeElement).toBe(reset);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit']);

  const activation = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  act(() => reset.dispatchEvent(activation));
  expect(activation.defaultPrevented).toBe(false);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit']);
  vi.mocked(rawApi.saveRawHistory).mockImplementation(request => Promise.resolve(model.save(request)));
  act(() => reset.click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit', 'operate']);
});

it('does not restore a RAW Reset focus after the user moves elsewhere during the save lock', async () => {
  const model = historyBackend(0);
  await mount();
  let resolveCommit!: () => void;
  vi.mocked(rawApi.saveRawHistory).mockImplementation(request => request.action === 'initialize' ? Promise.resolve(model.save(request))
    : new Promise(resolve => { resolveCommit = () => resolve(model.save(request)); }));
  const row = exposure().closest('.adjustment-control')!;
  const input = row.querySelector<HTMLInputElement>('input[type="number"]')!;
  const reset = row.querySelector<HTMLButtonElement>('.adjustment-reset')!;
  act(() => input.focus()); inputValue(input, '1.25');
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, input);
  await flush();
  expect(reset.disabled).toBe(true);
  if (document.activeElement === reset) {
    reset.disabled = false; act(() => reset.blur()); reset.disabled = true;
  }
  const external = document.createElement('button'); document.body.append(external);
  act(() => external.focus());
  await act(async () => resolveCommit()); await flush();
  expect(document.activeElement).toBe(external);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit']);
  external.remove();
});

it('does not show an Immich image as the result of failed native rendering', async () => {
  vi.mocked(rawApi.rawPreview).mockRejectedValue(new rawApi.RawApiError('raw_render_failed'));
  await mount();
  expect(host.querySelector('.viewer-panel img')).toBeNull();
  expect(host.textContent).toContain('LightCraft Preview development failed');
  expect(adjusted).not.toHaveBeenCalled();
});

it('shows the ordinary RAW open error instead of blocking by engine version', async () => {
  desktop();
  vi.mocked(rawApi.openRawDocument).mockRejectedValue(new rawApi.RawApiError('raw_recipe_engine_incompatible', 409));
  await mount();
  expect(host.textContent).toContain('LightCraft Preview development failed');
  expect(host.textContent).not.toContain('They are preserved');
  await clickText('Reset development edits');
  expect(host.textContent).toContain('Recipe and History');
  expect(host.textContent).toContain('Immich original image will not be deleted');
  expect(vi.mocked(rawApi.rawPreview)).not.toHaveBeenCalled();
  expect(vi.mocked(rawApi.saveRawHistory)).not.toHaveBeenCalled();
});

it('keeps the RAW loading status until the preview is ready', async () => {
  vi.mocked(rawApi.rawPreview).mockImplementation(() => new Promise(() => {}));
  await mount();
  expect(host.querySelector('.viewer-image-status')?.textContent).toContain('Loading photo');
});

it('keeps the RAW edit failure status over the last ready preview', async () => {
  await mount();
  vi.mocked(rawApi.setRawControls).mockRejectedValueOnce(new rawApi.RawApiError('raw_connection_failed'));
  await editRaw();
  expect(host.querySelector('.raw-preview-note')?.textContent).toContain('Development settings or Preview could not be confirmed');
  expect(host.querySelector('.viewer-panel img')?.getAttribute('src')).toBe('blob:lightcraft');
  await clickText(i18n.t('workspace.rawPreview.retrySave'));
});

it('blocks RAW to JPEG on a lost save response and retries the exact saveId before navigation', async () => {
  await mount();
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_connection_failed', 'unknown'));
  await editRaw();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull(); expect(host.querySelector('[data-jpeg-renderer]')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')!.disabled).toBe(true);
  const first = commitHistory.mock.calls[0][0];
  await clickText('Retry save', host.querySelector('[role="alertdialog"]')!);
  expect(commitHistory.mock.calls[1][0]).toEqual(first);
  expect(host.querySelector('[data-jpeg-renderer]')).toBeNull();
  expect(thumbnailPosts().map(([url]) => url)).toEqual([`/api/assets/${base.id}/rendered-thumbnail`]);
});

it('reserves the active RAW after prepareSave and before Filmstrip navigation', async () => {
  const sequence: string[] = [];
  const nativeSave = commitHistory.getMockImplementation()!;
  commitHistory.mockImplementation(async request => { sequence.push('save'); return nativeSave(request); });
  vi.stubGlobal('fetch', vi.fn(async url => {
    const isPost = String(url).endsWith('/rendered-thumbnail');
    sequence.push(isPost ? `post:${host.querySelector('.filmstrip-item[aria-current="true"]')?.getAttribute('aria-label')}` : 'other');
    return new Response('{}');
  }));
  await mount(); await editRaw();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(sequence.indexOf('save')).toBeGreaterThanOrEqual(0);
  expect(sequence.indexOf(`post:${base.filename}`)).toBeGreaterThan(sequence.indexOf('save'));
  expect(thumbnailPosts().map(([url]) => url)).toEqual([`/api/assets/${base.id}/rendered-thumbnail`]);
  expect(host.querySelector('[data-jpeg-renderer]')).toBeNull();
});

it('blocks Gallery return on a failed RAW save, preserves editing on cancel, and exits only after retry', async () => {
  await mount();
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_recipe_save_failed', 'unknown', 503));
  await editRaw();
  await clickText('Back to Gallery');
  expect(host.querySelector('[data-gallery]')).toBeNull(); expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
  await clickText(i18n.t('workspace.stayInAnshitsu'));
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')!.disabled).toBe(true);
  await clickText('Retry save');
  await clickText('Back to Gallery'); expect(host.querySelector('[data-gallery]')).not.toBeNull();
  expect(thumbnailPosts().map(([url]) => url)).toEqual([`/api/assets/${base.id}/rendered-thumbnail`]);
});

it('reserves the active RAW once after Home save succeeds, and does not reserve on save failure', async () => {
  await mount();
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_recipe_save_failed', 'unknown', 503));
  await editRaw();
  await clickText('Back to Gallery');
  expect(host.querySelector('[data-gallery]')).toBeNull();
  expect(thumbnailPosts()).toHaveLength(0);
  await clickText(i18n.t('workspace.stayInAnshitsu'));
  await clickText('Retry save'); await clickText('Back to Gallery');
  expect(host.querySelector('[data-gallery]')).not.toBeNull();
  expect(thumbnailPosts().map(([url]) => url)).toEqual([`/api/assets/${base.id}/rendered-thumbnail`]);
});

it('does not reserve or exclude the active RAW when prepareSave fails', async () => {
  await mount();
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_recipe_save_failed', 'unknown', 503));
  await editRaw();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Exclude a.DNG from Filmstrip"]')!.click()); await flush();
  expect(host.querySelector('.filmstrip-item[aria-current="true"]')?.getAttribute('aria-label')).toBe('a.DNG');
  expect(thumbnailPosts()).toHaveLength(0);
  await clickText(i18n.t('workspace.rawPreview.retrySave'));
});

it('reserves an active RAW after prepareSave and before exclusion navigation', async () => {
  await mount(); await editRaw();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Exclude a.DNG from Filmstrip"]')!.click()); await flush();
  expect(host.querySelector('.filmstrip-item[aria-current="true"]')?.getAttribute('aria-label')).toBe('b.jpg');
  expect(thumbnailPosts().map(([url]) => url)).toEqual([`/api/assets/${base.id}/rendered-thumbnail`]);
});

it('restores the saved RAW readback when returning through JPEG', async () => {
  const saved = new Map<string, rawApi.RawSettings>();
  commitHistory.mockImplementation(async request => {
    saved.set(request.doc.assetId, request.doc);
    return rawHistoryResult(request);
  });
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => saved.has(doc.assetId)
    ? { ...saved.get(doc.assetId)!, ...doc, settingsFingerprint: saved.get(doc.assetId)!.settingsFingerprint,
      recipeFingerprint: saved.get(doc.assetId)!.settingsFingerprint, recipeRevision: 1 } : rawSettings(doc));
  await mount(); await editRaw();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(host.querySelector('[data-jpeg-renderer]')).toBeNull(); expect(saved.get(base.id)!.values['light.exposure']).toBe(1.25);
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[0].click()); await flush();
  const exposure = host.querySelector<HTMLElement>('[data-adjustment-id="exposure"]')!.closest('.adjustment-control')!
    .querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(exposure.value).toBe('1.25'); expect(adjusted.mock.calls.every(([props]) => props.alt === 'b.jpg')).toBe(true);
});

it('waits for the RAW save acknowledgement before approving normal Windows close', async () => {
  const respond = desktop(); await mount();
  let resolve!: (ack: rawApi.RawHistoryResult) => void;
  commitHistory.mockReturnValueOnce(new Promise(yes => { resolve = yes; }));
  await editRaw();
  act(() => window.dispatchEvent(new CustomEvent('genzoroom:close-request', { detail: { requestId: 'a'.repeat(64) } }))); await flush();
  expect(respond).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'closeResult', saved: true }));
  const request = commitHistory.mock.calls[0][0];
  await act(async () => resolve(rawHistoryResult(request))); await flush();
  expect(respond).toHaveBeenCalledWith({ kind: 'closeResult', saved: true, requestId: 'a'.repeat(64) });
});

it('waits for saving RAW A before opening RAW B and restores A on Gallery reentry', async () => {
  let saved: rawApi.RawSettings | undefined;
  let resolve!: (ack: rawApi.RawHistoryResult) => void;
  commitHistory.mockImplementation(async request => {
    saved = request.doc;
    return new Promise<rawApi.RawHistoryResult>(yes => { resolve = yes; });
  });
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => saved?.assetId === doc.assetId
    ? { ...saved, ...doc, settingsFingerprint: saved.settingsFingerprint, recipeFingerprint: saved.settingsFingerprint, recipeRevision: 1 }
    : rawSettings(doc));
  await mount(); await editRaw();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click()); await flush();
  expect(rawApi.openRawDocument).toHaveBeenCalledTimes(1);
  const request = commitHistory.mock.calls[0][0];
  await act(async () => resolve(rawHistoryResult(request))); await flush();
  expect(rawApi.openRawDocument).toHaveBeenLastCalledWith('workspace', rawB.id);
  await clickText('Back to Gallery'); expect(host.querySelector('[data-gallery]')).not.toBeNull();
  // Reenter through a fresh route owner; persistence, not a visited-photo snapshot, supplies A.
  act(() => root.unmount()); await flush(); root = createRoot(host); await mount();
  const exposure = host.querySelector<HTMLElement>('[data-adjustment-id="exposure"]')!.closest('.adjustment-control')!
    .querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(exposure.value).toBe('1.25');
});

it('refuses Windows close after RAW save failure and allows explicit retry', async () => {
  const respond = desktop(); await mount();
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_connection_failed', 'unknown'));
  await editRaw();
  act(() => window.dispatchEvent(new CustomEvent('genzoroom:close-request', { detail: { requestId: 'b'.repeat(64) } }))); await flush();
  expect(respond).toHaveBeenCalledWith({ kind: 'closeResult', saved: false, requestId: 'b'.repeat(64) });
  act(() => document.querySelector<HTMLButtonElement>('dialog button')!.click()); await flush();
  await clickText('Retry save');
  act(() => window.dispatchEvent(new CustomEvent('genzoroom:close-request', { detail: { requestId: 'c'.repeat(64) } }))); await flush();
  expect(respond).toHaveBeenCalledWith({ kind: 'closeResult', saved: true, requestId: 'c'.repeat(64) });
});


it('offers save retry before renewal while retaining a RAW edit after its boundary save fails', async () => {
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), mutationAttempts: 199 }));
  vi.mocked(rawApi.setRawControls).mockImplementation(async (doc, patch) => ({ ...rawSettings(doc), mutationAttempts: 200,
    revision: doc.revision + 1, settingsFingerprint: '2'.repeat(64), values: { ...rawSettings(doc).values, ...patch } }));
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_connection_failed', 'unknown'));
  await mount(); await editRaw();
  expect(host.textContent).toContain(i18n.t('workspace.rawPreview.saveFailed'));
  expect(!!(host.querySelector('.raw-adjustment-controls > [role="alert"]')!.compareDocumentPosition(
    host.querySelector('.raw-adjustment-controls > .adjustment-category')!,
  ) & Node.DOCUMENT_POSITION_PRECEDING)).toBe(true);
  const retry = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === i18n.t('workspace.rawPreview.retrySave'))!;
  expect(retry.disabled).toBe(false);
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')!.disabled).toBe(true);
  expect(rawApi.releaseRawWorkspace).not.toHaveBeenCalled();
  const saved = rawHistoryResult(commitHistory.mock.calls[0][0]);
  const reopened = { ...saved, generation: saved.generation + 1, mutationAttempts: 0 };
  vi.mocked(rawApi.openRawDocument).mockResolvedValueOnce(reopened);
  vi.mocked(rawApi.readRawSettings).mockResolvedValueOnce(reopened);
  await act(async () => retry.click());
  await flush();
  expect(rawApi.openRawDocument).toHaveBeenCalledTimes(2);
});

it('does not render normal save-state text while a RAW save is pending or after it succeeds', async () => {
  let resolve!: () => void;
  commitHistory.mockImplementation(request => new Promise(yes => { resolve = () => yes(rawHistoryResult(request)); }));
  await mount(); await editRaw();
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.saving'));
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.unsaved'));
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.updating'));
  const firstSlider = host.querySelector('[data-adjustment-id="temperature"]');
  expect(firstSlider).not.toBeNull();
  await act(async () => resolve()); await flush();
  expect(host.querySelector('[data-adjustment-id="temperature"]')).toBe(firstSlider);
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.saving'));
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.unsaved'));
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.updating'));
});

it('keeps the adjustment controls in place while a RAW native edit is pending', async () => {
  let resolve!: (settings: rawApi.RawSettings) => void;
  vi.mocked(rawApi.setRawControls).mockImplementation(() => new Promise(yes => { resolve = yes; }));
  await mount();
  const number = host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')!.closest('.adjustment-control')!
    .querySelector<HTMLInputElement>('input[type="number"]')!;
  const firstSlider = host.querySelector('[data-adjustment-id="temperature"]');
  act(() => {
    number.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '1.25');
    number.dispatchEvent(new Event('input', { bubbles: true }));
    number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await flush();
  expect(rawApi.setRawControls).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain(i18n.t('workspace.rawPreview.updating'));
  expect(host.querySelector('[data-adjustment-id="temperature"]')).toBe(firstSlider);
  await act(async () => resolve({ ...rawSettings({ workspaceId: 'workspace', assetId: base.id, handle: 'handle', generation: 1,
    documentToken: 'token', revision: 1 }), revision: 2, settingsFingerprint: '2'.repeat(64),
    values: { ...rawSettings({ workspaceId: 'workspace', assetId: base.id, handle: 'handle', generation: 1,
      documentToken: 'token', revision: 1 }).values, 'light.exposure': 1.25 } }));
  await flush();
});

const exposure = () => host.querySelector<HTMLInputElement>('[data-adjustment-id="exposure"]')!;
function inputValue(element: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
it.each(['pointerup', 'pointercancel'])('commits one History operation for a long drag ending with %s', async ending => {
  vi.useFakeTimers(); await mount();
  const range = exposure();
  act(() => range.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })));
  for (let i = 1; i <= 8; i++) {
    inputValue(range, String(i / 10));
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); }); await flush();
  expect(commitHistory).not.toHaveBeenCalled();
  expect(rawApi.setRawControls).toHaveBeenCalledTimes(8);
  act(() => window.dispatchEvent(new MouseEvent(ending, { bubbles: true }))); await flush();
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(commitHistory.mock.calls[0][0].doc.values['light.exposure']).toBe(.8);
});

it.each(['Enter', 'blur'])('commits a numeric edit on %s only once', async ending => {
  await mount();
  const number = exposure().closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => number.focus()); inputValue(number, '1.25');
  if (ending === 'blur') act(() => number.blur());
  else act(() => number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await flush(); act(() => number.blur()); await flush();
  expect(commitHistory).toHaveBeenCalledOnce(); expect(commitHistory.mock.calls[0][0].doc.values['light.exposure']).toBe(1.25);
});

it('keeps the RAW History no-op when a numeric edit returns to its starting value', async () => {
  const model = historyBackend(0);
  await mount();
  const number = exposure().closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => number.focus());
  inputValue(number, '1.25');
  inputValue(number, '0.00');
  act(() => number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await flush();

  expect(vi.mocked(rawApi.setRawControls)).toHaveBeenCalledOnce();
  expect(vi.mocked(rawApi.setRawControls).mock.calls[0][1]).toEqual({ 'light.exposure': 0 });
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize', 'commit']);
  expect(model.cursor()).toBe(0);
  expect(model.entries).toHaveLength(0);
});

it.each(['keyboard', 'wheel'])('keeps RAW %s changes in one gesture across inactivity until another control starts', async kind => {
  vi.useFakeTimers(); const model = historyBackend(0); await mount(); const range = exposure();
  act(() => range.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
  for (let i = 0; i < 3; i++) {
    act(() => range.dispatchEvent(kind === 'keyboard'
      ? new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      : new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(750); }); await flush();
  }
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action)).toEqual(['initialize']);
  expect(model.entries).toHaveLength(0);
  const contrast = host.querySelector<HTMLInputElement>('[data-adjustment-id="contrast"]')!;
  act(() => contrast.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
  act(() => contrast.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
  await flush();
  const commits = vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request).filter(request => request.action === 'commit');
  expect(commits).toHaveLength(1);
  expect(commits[0].control).toBe('light.exposure');
  expect(commits[0].doc.values['light.exposure']).toBe(Number(range.value));
  expect(model.entries).toHaveLength(1);
  expect(model.entries[0].exposure).toBe(Number(range.value));
});

it('commits an open RAW keyboard gesture before a control Reset operation', async () => {
  vi.useFakeTimers(); historyBackend(0); await mount(); const range = exposure();
  act(() => range.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
  act(() => range.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); await flush();
  const reset = range.closest('.adjustment-control')!.querySelector<HTMLButtonElement>('.adjustment-reset')!;
  act(() => reset.click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request.action))
    .toEqual(['initialize', 'commit', 'operate']);
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls[1][0].doc.values['light.exposure']).toBe(Number(range.value));
});

it('commits a RAW numeric draft before a section Reset operation', async () => {
  vi.useFakeTimers(); historyBackend(0); await mount();
  const input = exposure().closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1.25');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const reset = host.querySelector<HTMLButtonElement>('.raw-adjustment-category:nth-of-type(1) .adjustment-category-reset')!;
  act(() => reset.click()); await flush();
  const requests = vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request);
  expect(requests.map(request => request.action)).toEqual(['initialize', 'commit', 'operate']);
  expect(requests[1].control).toBe('light.exposure');
  expect(requests[1].doc.values['light.exposure']).toBe(1.25);
  expect(requests[2].operation?.kind).toBe('sectionReset');
});

it.each([
  ['Auto WB', 'button.raw-auto-wb', 'wbAuto'],
  ['section Reset', 'button.adjustment-category-reset', 'sectionReset'],
  ['section Toggle', 'button[data-category-switch]', 'sectionToggle'],
] as const)('commits an open RAW keyboard gesture before %s', async (_name, selector, kind) => {
  vi.useFakeTimers(); historyBackend(0); await mount(); const range = exposure();
  act(() => range.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
  act(() => range.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); await flush();
  const operation = host.querySelector<HTMLButtonElement>(selector)!;
  act(() => operation.click()); await flush();
  const requests = vi.mocked(rawApi.saveRawHistory).mock.calls.map(([request]) => request);
  expect(requests.map(request => request.action)).toEqual(['initialize', 'commit', 'operate']);
  expect(requests[1].doc.values['light.exposure']).toBe(Number(range.value));
  expect(requests[2].operation?.kind).toBe(kind);
});

it('finishes a gesture when its category unmounts its sliders', async () => {
  await mount(); const range = exposure();
  act(() => range.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })));
  inputValue(range, '.7');
  const title = range.closest('.raw-adjustment-category')!.querySelector<HTMLButtonElement>('.adjustment-category-title')!;
  act(() => title.click()); await flush();
  expect(commitHistory).toHaveBeenCalledOnce(); expect(commitHistory.mock.calls[0][0].doc.values['light.exposure']).toBe(.7);
});

it('keeps sliders disabled after initialization fails and retries without changing native', async () => {
  vi.mocked(rawApi.saveRawHistory).mockRejectedValueOnce(new rawApi.RawSaveError('raw_history_save_failed', 'unknown'));
  await mount();
  expect(exposure().disabled).toBe(true); expect(rawApi.setRawControls).not.toHaveBeenCalled();
  const first = vi.mocked(rawApi.saveRawHistory).mock.calls[0][0];
  await clickText('Retry save');
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls[1][0]).toEqual(first); expect(exposure().disabled).toBe(false);
});

function historyBackend(count = 2) {
  const model = fakeRawHistory(count);
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => model.settings(doc));
  vi.mocked(rawApi.saveRawHistory).mockImplementation(async request => model.save(request));
  vi.mocked(rawApi.readRawHistory).mockImplementation(async doc => model.history(doc));
  return model;
}
function historyKey(key = 'z', init: KeyboardEventInit = {}, target: EventTarget = window) {
  const itemArrow = /^Arrow(?:Up|Down|Left|Right)$/.test(key) && init.ctrlKey === false && init.shiftKey === true;
  const event = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...init,
    ...(itemArrow ? { ctrlKey: true, shiftKey: false } : {}) });
  act(() => target.dispatchEvent(event)); return event;
}
const history = () => host.querySelector<HTMLOListElement>('.edit-history')!;
const historyButton = (position: number) => position === 0 ? history().querySelector<HTMLButtonElement>('.initial-state button')!
  : history().querySelector<HTMLButtonElement>(`li[value="${position}"] button`)!;

it('displays baseline and numeric RAW History rows without operation timestamps', async () => {
  await mount(); expect(historyButton(0).getAttribute('aria-current')).toBe('step');
  expect([...host.querySelectorAll<HTMLButtonElement>('.edit-actions button')].every(button => button.disabled)).toBe(true);
  act(() => root.unmount()); await flush(); root = createRoot(host);
  historyBackend(); await mount();
  expect(history().querySelectorAll('li')).toHaveLength(3); expect(historyButton(2).getAttribute('aria-current')).toBe('step');
  expect(history().querySelector('time')).toBeNull();
  expect(history().textContent).toContain('Exposure'); expect(history().textContent).toContain('→');
  expect(historyButton(0).textContent).toBe('Initial State');
});

it('shares the History presentation while mapping rows to stable RAW UUIDs and baseline null', async () => {
  const model = historyBackend(); await mount();
  act(() => historyButton(1).click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls[1][0]).toMatchObject({ action: 'jump', targetStepId: model.entries[0].id });
  expect(historyButton(1).getAttribute('aria-current')).toBe('step'); expect(exposure().value).toBe('1');
  const undo = host.querySelectorAll<HTMLButtonElement>('.edit-actions button')[0], redo = host.querySelectorAll<HTMLButtonElement>('.edit-actions button')[1];
  expect(redo.disabled).toBe(false); act(() => historyButton(0).click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls[2][0].targetStepId).toBeNull(); expect(undo.disabled).toBe(true);
  expect(history().querySelectorAll('.undone')).toHaveLength(2); expect(exposure().value).toBe('0');
  act(() => redo.click()); await flush(); expect(historyButton(1).getAttribute('aria-current')).toBe('step');
});

it('dispatches each RAW shortcut once and leaves native input, IME, repeat and modal events untouched', async () => {
  historyBackend(); await mount();
  expect(historyKey().defaultPrevented).toBe(true); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([r]) => r.action)).toEqual(['initialize', 'undo']);
  historyKey('z', { shiftKey: true }); await flush(); expect(historyButton(2).getAttribute('aria-current')).toBe('step');
  const count = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const input = exposure().closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(historyKey('z', {}, input).defaultPrevented).toBe(false);
  historyKey('z', { isComposing: true }); historyKey('z', { repeat: true });
  const modal = document.createElement('div'); modal.setAttribute('role', 'dialog'); document.body.append(modal);
  expect(historyKey().defaultPrevented).toBe(false); modal.remove(); await flush();
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(count);
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  historyKey(); await flush(); expect(vi.mocked(rawApi.saveRawHistory).mock.calls.at(-1)?.[0].action).toBe('undo');
});

it('prioritizes Filmstrip exclusion Undo before RAW History Undo', async () => {
  historyBackend(); await mount();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Exclude b.jpg from Filmstrip"]')!.click()); await flush();
  expect(host.querySelectorAll('.filmstrip-item')).toHaveLength(2);
  historyKey(); await flush(); expect(host.querySelectorAll('.filmstrip-item')).toHaveLength(3);
  expect(rawApi.saveRawHistory).toHaveBeenCalledOnce();
  historyKey(); await flush(); expect(vi.mocked(rawApi.saveRawHistory).mock.calls[1][0].action).toBe('undo');
});

it('commits an open RAW gesture before shortcut Undo without recording the move as a new step', async () => {
  historyBackend(); await mount();
  act(() => exposure().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })));
  inputValue(exposure(), '3'); historyKey(); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([r]) => r.action)).toEqual(['initialize', 'commit', 'undo']);
  expect(historyButton(2).getAttribute('aria-current')).toBe('step'); expect(history().querySelectorAll('li')).toHaveLength(4);
});

it('displays all 200 saved operations on first load with no paging controls', async () => {
  historyBackend(200); await mount(); expect(history().querySelectorAll('li')).toHaveLength(201);
  expect(rawApi.readRawHistory).toHaveBeenCalledOnce();
  expect(historyButton(1).textContent).toContain('Exposure');
  expect(historyButton(200).getAttribute('aria-current')).toBe('step');
  expect(host.textContent).not.toContain('20 earlier operations');
  expect(host.textContent).not.toContain('20 later operations');
});

it('retains the old cursor on save failure, locks history/editing, and retries exactly the same move', async () => {
  const model = historyBackend(); await mount();
  vi.mocked(rawApi.saveRawHistory).mockImplementationOnce(async request => {
    model.save(request); throw new rawApi.RawSaveError('raw_history_save_failed', 'unknown');
  });
  historyKey(); await flush(); const request = vi.mocked(rawApi.saveRawHistory).mock.calls[1][0];
  expect(historyButton(2).getAttribute('aria-current')).toBe('step'); expect(exposure().disabled).toBe(true);
  expect([...history().querySelectorAll<HTMLButtonElement>('button')].every(button => button.disabled)).toBe(true);
  await clickText('Retry save');
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls[2][0]).toEqual(request);
  expect(historyButton(1).getAttribute('aria-current')).toBe('step'); expect(exposure().disabled).toBe(false);
});

it('waits for an in-flight History move before approving Windows close', async () => {
  const respond = desktop(), model = historyBackend(); await mount();
  let resolve!: (result: rawApi.RawHistoryResult) => void;
  vi.mocked(rawApi.saveRawHistory).mockReturnValueOnce(new Promise(yes => { resolve = yes; }));
  historyKey(); await flush(); const request = vi.mocked(rawApi.saveRawHistory).mock.calls[1][0];
  historyKey(); act(() => historyButton(0).click()); await flush();
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(2);
  act(() => window.dispatchEvent(new CustomEvent('genzoroom:close-request', { detail: { requestId: 'd'.repeat(64) } }))); await flush();
  expect(respond).not.toHaveBeenCalledWith(expect.objectContaining({ saved: true }));
  await act(async () => resolve(model.save(request))); await flush();
  expect(respond).toHaveBeenCalledWith({ kind: 'closeResult', saved: true, requestId: 'd'.repeat(64) });
});

it('reloads the persisted cursor and Redo range after switching through JPEG', async () => {
  historyBackend(); await mount(); historyKey(); await flush();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click()); await flush();
  expect(host.querySelector('[data-jpeg-renderer]')).toBeNull();
  act(() => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[0].click()); await flush();
  expect(historyButton(1).getAttribute('aria-current')).toBe('step');
  expect(host.querySelectorAll<HTMLButtonElement>('.edit-actions button')[1].disabled).toBe(false);
  expect(rawApi.readRawHistory).toHaveBeenCalledTimes(3);
});

it('labels RAW temperature in Kelvin without inventing unavailable before/after values', async () => {
  const model = historyBackend();
  vi.mocked(rawApi.readRawHistory).mockImplementation(async doc => {
    const data = model.history(doc);
    data.steps[0].metadata.control = 'wb.temp'; data.steps[0].changes = [{ control: 'wb.temp', before: 4500, after: 5000 }];
    data.steps[1].metadata.control = 'wb.tint'; data.steps[1].changes = [{ control: 'wb.tint', before: 0, after: -10 }]; return data;
  });
  await mount();
  expect(history().textContent).toContain(`${i18n.t('workspace.temperature')} 4500 K → 5000 K`);
  expect(history().textContent).toContain(`${i18n.t('workspace.tint')} 0 → -10`);
});

function simulateChromiumRangeDisableBlur(range: HTMLInputElement) {
  // jsdom won't blur a disabled input, so temporarily enable only the DOM node to emit native blur.
  range.disabled = false;
  act(() => range.blur());
  range.disabled = true;
}

it.each(['Shift navigation', 'Shift navigation under stationary pointer', 'mouse focus'] as const)('records RAW slider focus during an explicit boundary commit after %s', async method => {
  vi.useFakeTimers();
  let resolve!: () => void;
  let pendingRequest!: rawApi.RawHistoryRequest;
  const model = historyBackend(0);
  vi.mocked(rawApi.saveRawHistory).mockImplementation(request => request.action === 'initialize' ? Promise.resolve(model.save(request))
    : new Promise(yes => { pendingRequest = request; resolve = () => yes(model.save(request)); }));
  await mount();
  const range = host.querySelector<HTMLInputElement>('[data-adjustment-id="temperature"]')!;
  const before: Array<{ phase: string; activeElement: Element | null; logicalTarget: Element | null; registered: boolean; disabled: boolean }> = [];
  const record = (phase: string) => before.push({ phase, activeElement: document.activeElement,
    logicalTarget: keyboardAdjustment(), registered: isRegisteredAdjustment(range), disabled: range.disabled });
  if (method.startsWith('Shift navigation')) {
    const category = host.querySelectorAll<HTMLButtonElement>('.raw-adjustment-category .adjustment-category-title')[1];
    act(() => category.focus()); historyKey('ArrowDown', { ctrlKey: false, shiftKey: true }, category);
    if (method === 'Shift navigation under stationary pointer')
      act(() => range.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
  } else {
    act(() => range.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
    act(() => range.focus());
  }
  record('before input');
  expect(document.activeElement).toBe(range); expect(keyboardAdjustment()).toBe(range);
  historyKey('ArrowRight', { ctrlKey: false }, range);
  act(() => commitAdjustmentEdits(host.querySelector('.raw-adjustment-controls')!)); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.filter(([request]) => request.action === 'commit')).toHaveLength(1);
  // Chromium moves focus off a native range when React applies the RAW save lock.
  if (range.disabled) simulateChromiumRangeDisableBlur(range);
  record('commit pending');
  expect(pendingRequest.action).toBe('commit');
  expect(range.disabled).toBe(true); expect(isRegisteredAdjustment(range)).toBe(true);
  await act(async () => resolve()); await flush();
  record('commit acknowledged');
  expect(range.isConnected).toBe(true); expect(range.disabled).toBe(false);
  expect(host.querySelector('[data-adjustment-id="temperature"]')).toBe(range);
  expect(keyboardAdjustment()).toBe(range);
  if (method.startsWith('Shift navigation')) expect(document.activeElement).toBe(range);
  else expect(document.activeElement).toBe(document.body);
  expect(before.map(({ phase, activeElement, logicalTarget, registered, disabled }) => ({
    phase, activeElement: activeElement === range ? 'range' : activeElement?.tagName ?? null,
    logicalTarget: logicalTarget === range ? 'range' : logicalTarget?.tagName ?? null, registered, disabled,
  }))).toEqual([
    { phase: 'before input', activeElement: 'range', logicalTarget: 'range', registered: true, disabled: false },
    { phase: 'commit pending', activeElement: 'BODY', logicalTarget: null, registered: true, disabled: true },
    { phase: 'commit acknowledged', activeElement: method.startsWith('Shift navigation') ? 'range' : 'BODY',
      logicalTarget: 'range', registered: true, disabled: false },
  ]);
  const value = range.getAttribute('aria-valuetext');
  historyKey('ArrowRight', { ctrlKey: false }, method.startsWith('Shift navigation') ? range : document.activeElement!);
  expect(range.getAttribute('aria-valuetext')).not.toBe(value);
  act(() => commitAdjustmentEdits(host.querySelector('.raw-adjustment-controls')!)); await flush();
  expect(pendingRequest.action).toBe('commit');
  await act(async () => resolve()); await flush();
});

it.each(['another element', 'another window'])('does not reclaim a RAW slider after focus moves to %s during a boundary save lock', async destination => {
  vi.useFakeTimers();
  let resolve!: () => void;
  let pendingRequest!: rawApi.RawHistoryRequest;
  const model = historyBackend(0);
  vi.mocked(rawApi.saveRawHistory).mockImplementation(request => request.action === 'initialize' ? Promise.resolve(model.save(request))
    : new Promise(yes => { pendingRequest = request; resolve = () => yes(model.save(request)); }));
  await mount();
  const category = host.querySelectorAll<HTMLButtonElement>('.raw-adjustment-category .adjustment-category-title')[1];
  const range = host.querySelector<HTMLInputElement>('[data-adjustment-id="temperature"]')!;
  act(() => category.focus()); historyKey('ArrowDown', { ctrlKey: false, shiftKey: true }, category);
  historyKey('ArrowRight', { ctrlKey: false }, range);
  act(() => commitAdjustmentEdits(host.querySelector('.raw-adjustment-controls')!)); await flush();
  expect(pendingRequest.action).toBe('commit'); expect(range.disabled).toBe(true);
  simulateChromiumRangeDisableBlur(range);
  const external = document.createElement('button'); document.body.append(external);
  act(() => destination === 'another element' ? external.focus() : window.dispatchEvent(new Event('blur')));
  await act(async () => resolve()); await flush();
  expect(document.activeElement).toBe(destination === 'another element' ? external : document.body);
  expect(keyboardAdjustment()).toBeNull();
  external.remove();
});


it('runs AW once through History, updates both WB values and Preview, and releases its momentary button', async () => {
  await mount();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  commitHistory.mockImplementation(async request => {
    await pending;
    const settings = { ...request.doc, revision: request.doc.revision + 1, settingsFingerprint: 'f'.repeat(64),
      wb: { available: true, mode: 'auto', scale: 'kelvin' },
      values: { ...request.doc.values, 'wb.temp': 5200, 'wb.tint': 11 } };
    return rawHistoryResult({ ...request, doc: settings }, { history: {
      initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
  });
  vi.mocked(rawApi.readRawHistory).mockImplementation(async doc => {
    const result = rawHistoryData(doc);
    return { ...result, steps: result.steps.map(step => ({ ...step, kind: 'wbAuto', metadata: {}, changes: [
      { control: 'wb.temp', before: 6500, after: 5200 }, { control: 'wb.tint', before: 0, after: 11 } ] })) };
  });
  const aw = host.querySelector<HTMLButtonElement>('.raw-auto-wb')!;
  expect(aw.textContent).toBe('AW'); expect(aw.disabled).toBe(false);
  expect(aw.getAttribute('aria-pressed')).toBeNull();
  expect(aw.parentElement?.firstElementChild).toBe(aw);
  act(() => { aw.click(); aw.click(); }); await flush();
  expect(aw.disabled).toBe(true);
  expect(host.querySelector<HTMLInputElement>('.adjustment-range')!.disabled).toBe(true);
  historyKey(); await flush();
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(commitHistory.mock.calls[0][0].operation).toEqual({ kind: 'wbAuto', metadata: {} });
  await act(async () => finish()); await flush();
  expect(aw.disabled).toBe(false); expect(aw.getAttribute('aria-pressed')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="temperature"]')!.value).toBe('5200');
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="tint"]')!.value).toBe('11');
  expect(history().textContent).toContain('Auto white balance');
  expect(history().textContent).toContain('6500 K → 5200 K');
  expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)?.[0].revision).toBe(2);
});

it('toggles Picker, cancels with Escape/other edits/Asset change, and submits one frozen displayed Whole point', async () => {
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target) => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
    scopeData: null, quality: target?.quality ?? 'full', frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
      fullWidth: 16, fullHeight: 12, aspect: 4/3, window: null } }));
  await mount();
  const picker = () => host.querySelector<HTMLButtonElement>('.raw-wb-pick')!;
  const wbReset = () => host.querySelector<HTMLButtonElement>('.raw-wb-reset')!;
  expect(picker().disabled).toBe(false);
  expect(picker().previousElementSibling?.textContent).toBe('AW');
  expect(wbReset().previousElementSibling).toBe(picker());
  expect(wbReset().getAttribute('aria-label')).toBe('Reset white balance');
  expect(picker().querySelector('svg')?.getAttribute('width')).toBe('16');
  expect(picker().querySelector('svg')?.getAttribute('stroke-width')).toBe('1.8');
  expect(picker().querySelector('path')?.getAttribute('d')).toBe('m14 5 5 5M16 3l5 5-3 3-1-1-10 10-4 1 1-4L14 7l-1-1z');
  const aw = picker().previousElementSibling as HTMLButtonElement;
  act(() => aw.focus()); historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, aw);
  expect(document.activeElement).toBe(picker());
  historyKey('ArrowRight', { ctrlKey: false, shiftKey: true }, picker()); expect(document.activeElement).toBe(wbReset());
  historyKey('ArrowLeft', { ctrlKey: false, shiftKey: true }, wbReset()); expect(document.activeElement).toBe(picker());
  act(() => picker().click()); await flush(); expect(picker().getAttribute('aria-pressed')).toBe('true');
  act(() => picker().click()); await flush(); expect(picker().getAttribute('aria-pressed')).toBe('false');
  act(() => picker().click()); await flush();
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await flush(); expect(picker().getAttribute('aria-pressed')).toBe('false');
  act(() => picker().click()); await flush();
  const viewport = host.querySelector<HTMLElement>('.viewer-viewport')!;
  Object.defineProperty(viewport, 'setPointerCapture', { value: vi.fn() });
  const position = host.querySelector<HTMLElement>('.viewer-image-position')!;
  vi.spyOn(position, 'getBoundingClientRect').mockReturnValue({ left: 50, top: 20, width: 800, height: 600 } as DOMRect);
  const base = host.querySelector<HTMLImageElement>('.raw-whole-base')!;
  Object.defineProperty(base, 'naturalWidth', { value: 16 }); Object.defineProperty(base, 'naturalHeight', { value: 12 });
  act(() => base.dispatchEvent(new Event('load')));
  commitHistory.mockImplementationOnce(async request => rawHistoryResult({ ...request,
    doc: { ...request.doc, revision: request.doc.revision + 1, settingsFingerprint: 'e'.repeat(64),
      wb: { available: true, mode: 'custom', scale: 'kelvin' }, values: { ...request.doc.values, 'wb.temp': 5300, 'wb.tint': 12 } } },
    { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } }));
  act(() => {
    for (const type of ['pointerdown', 'pointerup']) viewport.dispatchEvent(new MouseEvent(type,
      { bubbles: true, button: 0, clientX: 250, clientY: 470 }));
  }); await flush();
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(commitHistory.mock.calls[0][0].operation).toEqual({ kind: 'wbPick', metadata: {}, frame: {
    kind: 'after', geometryId: 'a'.repeat(64), maxSide: 1024, quality: 'full', x: .25, y: .75 } });
  expect(picker().getAttribute('aria-pressed')).toBe('false');
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="temperature"]')!.value).toBe('5300');
  act(() => picker().click()); await flush();
  await editRaw(); expect(picker().getAttribute('aria-pressed')).toBe('false');
  act(() => picker().click()); await flush();
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click()); await flush();
  expect(picker().getAttribute('aria-pressed')).toBe('false');
});

it('samples Point Color through History from one displayed After click and selects the saved entry', async () => {
  let resize = () => {};
  const existing = { lum: .5, chroma: .1, hue: 12, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [existing] }));
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target) => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
    scopeData: null, quality: target?.quality ?? 'full', frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
      fullWidth: 16, fullHeight: 12, aspect: 4 / 3, window: null } }));
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('.raw-point-color-title')!.click());
  const picker = () => host.querySelector<HTMLButtonElement>('.raw-point-color-pick')!;
  expect(picker().disabled).toBe(false);
  act(() => picker().click()); await flush();
  expect(picker().getAttribute('aria-pressed')).toBe('true');
  expect(picker().title).toBe('Cancel Point Color picking');

  const viewport = host.querySelector<HTMLElement>('.viewer-viewport')!;
  const position = host.querySelector<HTMLElement>('.viewer-image-position')!;
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 });
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 600 } as DOMRect);
  act(() => resize());
  Object.defineProperty(viewport, 'setPointerCapture', { value: vi.fn() });
  vi.spyOn(position, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 600 } as DOMRect);
  const image = host.querySelector<HTMLImageElement>('.raw-whole-base')!;
  Object.defineProperty(image, 'naturalWidth', { value: 16 }); Object.defineProperty(image, 'naturalHeight', { value: 12 });
  act(() => image.dispatchEvent(new Event('load')));
  expect(position.style.cursor).toBe('crosshair');
  dispatchPointer(viewport, 'pointermove', 1, 400, 300);
  expect(host.querySelector('[data-testid="viewer-point-loupe"]')).not.toBeNull();
  commitHistory.mockClear(); vi.mocked(rawApi.saveRawHistory).mockClear(); vi.mocked(rawApi.setRawControls).mockClear();
  dispatchPointer(viewport, 'pointerdown', 2, 400, 300);
  dispatchPointer(viewport, 'pointermove', 2, 420, 320);
  dispatchPointer(viewport, 'pointerup', 2, 420, 320);
  expect(commitHistory).not.toHaveBeenCalled();
  expect(vi.mocked(rawApi.saveRawHistory)).not.toHaveBeenCalled();
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
  expect(picker().getAttribute('aria-pressed')).toBe('true');

  dispatchPointer(viewport, 'pointerover', 0, 400, 300);
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })));
  expect(position.style.cursor).not.toBe('crosshair');
  dispatchPointer(viewport, 'pointerdown', 3, 400, 300); dispatchPointer(viewport, 'pointerup', 3, 400, 300);
  act(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true })));
  expect(position.style.cursor).toBe('crosshair');

  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(picker().getAttribute('aria-pressed')).toBe('false');
  act(() => picker().click()); await flush();
  const sampled = { lum: .42, chroma: .13, hue: 207.5, hue_shift: 1.25, sat_shift: 2.5, lum_shift: -3.75,
    variance: 4.5, range: 55.25, hue_range: 44.5, sat_range: 66.75, lum_range: 33.125 };
  commitHistory.mockImplementation(async request => rawHistoryResult({ ...request, doc: {
    ...request.doc, revision: request.doc.revision + 1, settingsFingerprint: 'b'.repeat(64),
    point_colors: [...request.doc.point_colors, sampled],
  } }, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } }));
  const historyId = '00000000-0000-4000-8000-000000000001';
  vi.mocked(rawApi.readRawHistory).mockImplementation(async doc => ({ ...rawHistoryData(doc),
    history: { initialized: true, cursor: 1, length: 1, selectedStepId: historyId },
    steps: [{ stepId: historyId, kind: 'pointColorPick', metadata: { x: .5, y: .5 },
      createdAt: '2026-10-27T00:00:00Z', changes: [] }],
  }));
  dispatchPointer(viewport, 'pointerdown', 4, 400, 300);
  dispatchPointer(viewport, 'pointerup', 4, 400, 300); await flush();
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(commitHistory.mock.calls[0][0].operation).toEqual({ kind: 'pointColorPick', metadata: { x: .5, y: .5 } });
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
  expect(host.querySelectorAll('.raw-point-color-swatch')).toHaveLength(2);
  expect(host.querySelector<HTMLButtonElement>('[data-point-color-index="0"]')?.getAttribute('aria-pressed')).toBe('false');
  expect(host.querySelector<HTMLButtonElement>('[data-point-color-index="1"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelectorAll('.raw-point-color-adjustments .adjustment-control')).toHaveLength(8);
  expect(picker().getAttribute('aria-pressed')).toBe('false');
});

it('does not optimistically add a Point Color entry or resend after a failed History save', async () => {
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target) => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
    scopeData: null, quality: target?.quality ?? 'full', frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
      fullWidth: 16, fullHeight: 12, aspect: 4 / 3, window: null } }));
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('.raw-point-color-title')!.click());
  expect(host.querySelector('.raw-point-color-range')).toBeNull();
  const picker = host.querySelector<HTMLButtonElement>('.raw-point-color-pick')!;
  act(() => picker.click()); await flush();
  const viewport = host.querySelector<HTMLElement>('.viewer-viewport')!;
  const position = host.querySelector<HTMLElement>('.viewer-image-position')!;
  Object.defineProperty(viewport, 'setPointerCapture', { value: vi.fn() });
  vi.spyOn(position, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 600 } as DOMRect);
  const image = host.querySelector<HTMLImageElement>('.raw-whole-base')!;
  Object.defineProperty(image, 'naturalWidth', { value: 16 }); Object.defineProperty(image, 'naturalHeight', { value: 12 });
  act(() => image.dispatchEvent(new Event('load')));
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_connection_failed', 'unknown', 500));
  dispatchPointer(viewport, 'pointerdown', 11, 400, 300);
  dispatchPointer(viewport, 'pointerup', 11, 400, 300); await flush();
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(commitHistory.mock.calls[0][0].operation).toEqual({ kind: 'pointColorPick', metadata: { x: .5, y: .5 } });
  expect(host.querySelectorAll('.raw-point-color-swatch')).toHaveLength(0);
  expect(host.querySelector('.raw-point-color-empty')?.textContent).toContain('Use the eyedropper');
  // Settle the mocked unknown save before unmount so the next case can open its own workspace.
  await clickText(i18n.t('workspace.rawPreview.retrySave'));
});

it('starts the Point Color Native interaction and forwards numeric slider drafts', async () => {
  const point = { lum: .42, chroma: .13, hue: 207.5, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 55, hue_range: 44, sat_range: 66, lum_range: 33 };
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [point, { ...point, hue: 120 }] }));
  vi.mocked(rawApi.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target) => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, interactionSequence: sequence, kind,
    scopeData: null, quality: target?.quality ?? 'full', frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
      fullWidth: 16, fullHeight: 12, aspect: 4 / 3, window: null } }));
  await mount();
  // The 50ms Native preview throttle is part of the interaction contract; control it deterministically.
  vi.useFakeTimers();
  const pointColorTitle = host.querySelector<HTMLButtonElement>('.raw-point-color-title')!;
  if (pointColorTitle.getAttribute('aria-expanded') !== 'true') act(() => pointColorTitle.click());
  const showRange = () => host.querySelector<HTMLInputElement>('.raw-point-color-range input')!;
  expect(showRange().checked).toBe(false);
  act(() => showRange().click()); await flush();
  expect(showRange().checked).toBe(true);
  expect(vi.mocked(rawApi.rawPreview).mock.calls.some(([, , , , target]) => target?.pointColorRangeIndex === 0)).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>('[data-point-color-index="1"]')!.click()); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.some(([, , , , target]) => target?.pointColorRangeIndex === 1)).toBe(true);
  act(() => showRange().click()); await flush();
  expect(showRange().checked).toBe(false);
  expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)?.[4]).not.toHaveProperty('pointColorRangeIndex');
  expect(commitHistory).not.toHaveBeenCalled(); expect(rawApi.setRawControls).not.toHaveBeenCalled();
  act(() => showRange().click()); await flush();
  expect(showRange().checked).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>('[data-point-color-index="0"]')!.click()); await flush();
  expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)?.[4]).toMatchObject({ pointColorRangeIndex: 0 });
  let number = host.querySelector<HTMLInputElement>('[data-adjustment-id="pointColor.0.hueShift"]')!
    .closest('.adjustment-control')!.querySelector<HTMLInputElement>('.adjustment-number')!;
  act(() => number.focus());
  await flush();
  number = host.querySelector<HTMLInputElement>('[data-adjustment-id="pointColor.0.hueShift"]')!
    .closest('.adjustment-control')!.querySelector<HTMLInputElement>('.adjustment-number')!;
  act(() => number.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '38');
    number.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
  await vi.advanceTimersByTimeAsync(50);
  await flush();
  expect(number.value).toBe('38');
  expect(rawApi.beginRawPointColorInteraction).toHaveBeenCalledOnce();
  expect(rawApi.updateRawPointColorInteraction).toHaveBeenCalledOnce();
  expect(rawApi.updateRawPointColorInteraction).toHaveBeenCalledWith(expect.objectContaining({ handle: 'handle', revision: 1 }),
    expect.any(Number), expect.any(AbortSignal), expect.objectContaining({ quality: 'draft', mode: 'whole', pointColorRangeIndex: 0 }),
    expect.objectContaining({ id: 'a'.repeat(32), sequence: 1, control: 'pointColor.0.hueShift', value: 38 }));
  expect(rawApi.rawPreview).toHaveBeenCalledWith(expect.objectContaining({ handle: 'handle', revision: 1 }),
    expect.any(Number), expect.any(AbortSignal), 'after', expect.objectContaining({ quality: 'draft', mode: 'whole', pointColorRangeIndex: 0 }),
    undefined, undefined, undefined, expect.objectContaining({ id: 'a'.repeat(32), sequence: 1 }));
  expect(commitHistory).not.toHaveBeenCalled();
  expect(rawApi.saveRawHistory).not.toHaveBeenCalledWith(expect.objectContaining({ operation: expect.anything() }));
  expect(vi.mocked(rawApi.setRawControls)).not.toHaveBeenCalled();
});

it('submits the WB-only Reset as one explicit History operation and keeps it out of the parent reset', async () => {
  await mount();
  const wbReset = host.querySelector<HTMLButtonElement>('.raw-wb-reset')!;
  expect(wbReset.disabled).toBe(false);
  act(() => wbReset.click()); await flush();
  expect(vi.mocked(rawApi.saveRawHistory).mock.calls.at(-1)?.[0].operation).toEqual({ kind: 'wbReset', metadata: {} });
  expect(host.querySelector('.raw-color-mixer-title')).not.toBeNull();
  expect(host.querySelector('.raw-color-grading-title')).not.toBeNull();
  expect(host.querySelector('.raw-color-grading-content')).toBeNull();
  expect(host.querySelector('.raw-color-mixer [data-category-switch]')).toBeNull();
  expect(host.querySelector('.raw-color-grading [data-category-switch]')).toBeNull();
});

it('uses only the parent Color switch to disable Mixer and Grading editing', async () => {
  commitHistory.mockImplementation(async request => {
    const next = structuredClone(request.doc);
    if (request.operation?.kind === 'sectionToggle') next.sections[request.operation.metadata.section] = request.operation.metadata.enabled;
    return rawHistoryResult({ ...request, doc: next });
  });
  await mount();
  const color = host.querySelectorAll<HTMLElement>('.raw-adjustment-category')[1];
  const parentToggle = color.querySelector<HTMLButtonElement>('[data-category-switch]')!;
  const mixer = color.querySelector<HTMLElement>('.raw-color-mixer')!;
  const grading = color.querySelector<HTMLElement>('.raw-color-grading')!;
  act(() => mixer.querySelector<HTMLButtonElement>('.raw-color-mixer-title')!.click());
  act(() => grading.querySelector<HTMLButtonElement>('.raw-color-grading-title')!.click());
  expect(grading.querySelector('[data-category-switch]')).toBeNull();
  expect(mixer.querySelector('[data-category-switch]')).toBeNull();
  act(() => parentToggle.click()); await flush();
  expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ operation: {
    kind: 'sectionToggle', metadata: { section: 'color', enabled: false },
  } }));
  expect(mixer.querySelector<HTMLInputElement>('[data-adjustment-id="mixer.red.hue"]')!.disabled).toBe(true);
  expect(grading.querySelector<HTMLInputElement>('[data-adjustment-id="grading.shadows.hue"]')!.disabled).toBe(true);
  expect(mixer.querySelector<HTMLButtonElement>('.adjustment-category-reset')!.disabled).toBe(true);
  expect(grading.querySelector<HTMLButtonElement>('.adjustment-category-reset')!.disabled).toBe(true);
  expect(color.querySelector<HTMLButtonElement>('.raw-wb-reset')!.disabled).toBe(true);
});

it.each(['off', 'wbUnavailable', 'helperUnavailable'])('disables AW when %s while retaining the category actions', async reason => {
  vi.mocked(rawApi.readRawSettings).mockImplementationOnce(async doc => {
    const settings = rawSettings(doc);
    return { ...settings, sections: { ...settings.sections, color: reason !== 'off' },
      wbAutoAvailable: reason !== 'helperUnavailable', wb: { ...settings.wb, available: reason !== 'wbUnavailable' } };
  });
  await mount();
  expect(host.querySelector<HTMLButtonElement>('.raw-auto-wb')!.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('.raw-wb-pick')!.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('[data-category-switch]')!.disabled).toBe(false);
});

it('shows a rejected AW estimate without locking saved edits or retrying it as an unknown save', async () => {
  await mount();
  commitHistory.mockRejectedValueOnce(new rawApi.RawSaveError('raw_wb_no_valid_samples', 'rejected', 422));
  const aw = host.querySelector<HTMLButtonElement>('.raw-auto-wb')!;
  act(() => aw.click()); await flush();
  expect(host.textContent).toContain('could not find suitable samples');
  expect(aw.disabled).toBe(false);
  expect(host.textContent).not.toContain('The RAW recipe could not be saved');
  expect(history().querySelectorAll('li')).toHaveLength(1);
});


it('RAW Q drains history save before enqueue and sends only the Asset ID', async () => {
  vi.mocked(editApi.getRawAssetEditStatuses).mockResolvedValue({ [base.id]: true, [rawB.id]: true });
  await mount();
  let finish!: () => void;
  commitHistory.mockImplementationOnce(request => new Promise(resolve => { finish = () => resolve(rawHistoryResult(request)); }));
  await editRaw();
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })));
  await flush();
  expect(queueApi.enqueueExportAssets).not.toHaveBeenCalled();
  expect(finish).toBeDefined();
  await act(async () => finish()); await flush();
  expect(queueApi.enqueueExportAssets).toHaveBeenCalledWith([base.id], expect.any(AbortSignal));
  expect(rawApi.openRawDocument).toHaveBeenCalledTimes(1);
});

it('admits a non-RAW Native Recipe to Queue only after it becomes non-default and is saved', async () => {
  vi.mocked(editApi.getRawAssetEditStatuses).mockResolvedValue({ [jpeg.id]: true });
  vi.mocked(rawApi.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    settingsFingerprint: 'b'.repeat(64), importDefaultsFingerprint: 'b'.repeat(64) }));
  await mount(jpeg.id);
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })));
  await flush();
  expect(queueApi.enqueueExportAssets).not.toHaveBeenCalled();
  await editRaw();
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })));
  await flush();
  expect(queueApi.enqueueExportAssets).toHaveBeenCalledWith([jpeg.id], expect.any(AbortSignal));
});

it.each([false, undefined])('RAW Q revalidates saved eligibility after drain (%s)', async status => {
  vi.mocked(editApi.getRawAssetEditStatuses).mockResolvedValue({ [base.id]: status, [rawB.id]: true });
  await mount();
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })));
  await flush();
  expect(queueApi.enqueueExportAssets).not.toHaveBeenCalled();
});

it('removes stale queued RAW without saving even when saved Recipe is default', async () => {
  vi.mocked(queueApi.listExportQueue).mockResolvedValue([{ assetId: base.id, status: 'queued', queuedAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z' }]);
  await mount();
  const before = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })));
  await flush();
  expect(queueApi.dequeueExportAsset).toHaveBeenCalledWith(base.id, expect.any(AbortSignal));
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(before);
});

it('RAW save failure prevents Q enqueue', async () => {
  vi.mocked(editApi.getRawAssetEditStatuses).mockResolvedValue({ [base.id]: true });
  await mount();
  commitHistory.mockRejectedValueOnce(new Error('save failed'));
  await editRaw();
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })));
  await flush();
  expect(queueApi.enqueueExportAssets).not.toHaveBeenCalled();
  await clickText(i18n.t('workspace.rawPreview.retrySave'));
});

it('queues an inactive saved RAW from Filmstrip without switching or saving the active document', async () => {
  await mount();
  const before = vi.mocked(rawApi.saveRawHistory).mock.calls.length;
  const inactive = host.querySelectorAll<HTMLElement>('.filmstrip-entry')[2].querySelector<HTMLButtonElement>('.edited-badge')!;
  act(() => inactive.click()); await flush();
  expect(queueApi.enqueueExportAssets).toHaveBeenCalledWith([rawB.id], expect.any(AbortSignal));
  expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(before);
  expect(rawApi.openRawDocument).toHaveBeenCalledTimes(1);
});


it.each(['shadows', 'midtones', 'highlights'] as const)('edits RAW grading %s through the existing preview and History owner', async band => {
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('.raw-color-grading-title')!.click());
  const selectBand = (index: number) => act(() => host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[index].click());
  selectBand(['shadows', 'midtones', 'highlights'].indexOf(band));
  const ids = [`grading.${band}.hue`, `grading.${band}.sat`, `grading.${band}.lum`, 'grading.blending', 'grading.balance'];
  expect([...host.querySelectorAll<HTMLInputElement>('[data-adjustment-id^="grading."]')].map(e => e.dataset.adjustmentId)).toEqual(ids);
  for (const control of ids) {
    const range = host.querySelector<HTMLInputElement>(`[data-adjustment-id="${control}"]`)!;
    expect(range.min).toBe(control.endsWith('.lum') || control.endsWith('.balance') ? '-100' : '0');
    expect(range.max).toBe(control.endsWith('.hue') ? '360' : '100');
    expect(range.step).toBe('1');
    if (control.endsWith('.hue')) {
      expect(range.classList.contains('has-gradient')).toBe(true);
      expect(range.style.getPropertyValue('--adjustment-track-gradient')).toContain('#f0f');
      expect(range.getAttribute('aria-valuetext')).toBe('0°');
    }
    const number = range.closest('.adjustment-control')!.querySelector<HTMLInputElement>('input[type="number"]')!;
    act(() => {
      number.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, control.endsWith('.hue') ? '360' : '73');
      number.dispatchEvent(new Event('input', { bubbles: true }));
      number.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }); await flush();
    expect(rawApi.setRawControls).toHaveBeenLastCalledWith(expect.anything(), { [control]: control.endsWith('.hue') ? 360 : 73 });
    expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ control, action: 'commit' }));
    act(() => range.closest('.adjustment-control')!.querySelector<HTMLButtonElement>('.adjustment-reset')!.click()); await flush();
    expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'operate', operation: { kind: 'controlReset', metadata: { control } } }));
  }
  // Shared controls keep their identity and value while only the three band sliders change.
  const blending = host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.blending"]')!;
  const balance = host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.balance"]')!;
  const values = [blending.value, balance.value];
  selectBand((['shadows', 'midtones', 'highlights'].indexOf(band) + 1) % 3);
  expect(host.querySelector('[data-adjustment-id="grading.blending"]')).toBe(blending);
  expect([blending.value, balance.value]).toEqual(values);
  expect(vi.mocked(rawApi.rawPreview).mock.calls.length).toBeGreaterThan(1);
  expect(adjusted).not.toHaveBeenCalled();
});


it('switches grading bands while a numeric edit commits without losing the click', async () => {
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('.raw-color-grading-title')!.click());
  const number = host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.shadows.hue"]')!
    .closest('.adjustment-control')!.querySelector<HTMLInputElement>('.adjustment-number')!;
  act(() => {
    number.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '240');
    number.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const radio = host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[1];
  const down = new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true });
  act(() => radio.labels![0].dispatchEvent(down));
  // Browsers blur the number before click unless pointerdown preserves its focus.
  if (!down.defaultPrevented) act(() => number.blur());
  act(() => radio.click()); await flush();
  expect(host.querySelector('[data-adjustment-id="grading.midtones.hue"]')).not.toBeNull();
  expect(document.activeElement).toBe(radio);
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'commit')).toHaveLength(1);
  expect(rawApi.setRawControls).toHaveBeenLastCalledWith(expect.anything(), { 'grading.shadows.hue': 240 });
});


it('records one drag operation for each of the eleven grading controls and no band-switch operations', async () => {
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('.raw-color-grading-title')!.click());
  const ids = rawApi.RAW_CONTROL_IDS.filter(id => id.startsWith('grading.'));
  for (const control of ids) {
    const band = control.split('.')[1];
    const index = ['shadows', 'midtones', 'highlights'].indexOf(band);
    const before = commitHistory.mock.calls.length;
    if (index >= 0) act(() => host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[index].click());
    expect(commitHistory.mock.calls.length).toBe(before);
    const range = host.querySelector<HTMLInputElement>(`[data-adjustment-id="${control}"]`)!;
    const value = control.endsWith('.hue') ? 360 : 73;
    act(() => {
      range.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
      for (const next of [10, 20, value]) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, String(next));
        range.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(commitHistory.mock.calls.length).toBe(before);
    act(() => window.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }))); await flush();
    expect(commitHistory.mock.calls.length).toBe(before + 1);
    expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'commit', control }));
    expect(rawApi.setRawControls).toHaveBeenLastCalledWith(expect.anything(), { [control]: value });
  }
});

it('keeps a pending Shadows mutation bound to Shadows after switching to Midtones', async () => {
  await mount();
  act(() => host.querySelector<HTMLButtonElement>('.raw-color-grading-title')!.click());
  let finish!: () => void;
  vi.mocked(rawApi.setRawControls).mockImplementationOnce((doc, patch) => new Promise(resolve => {
    finish = () => resolve({ ...(doc as rawApi.RawSettings), revision: doc.revision + 1,
      settingsFingerprint: String(doc.revision + 1).padStart(64, '0'),
      values: { ...(doc as rawApi.RawSettings).values, ...patch } });
  }));
  const number = host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.shadows.hue"]')!
    .closest('.adjustment-control')!.querySelector<HTMLInputElement>('.adjustment-number')!;
  act(() => {
    number.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '240');
    number.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[1].click();
  }); await flush();
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.midtones.hue"]')!.value).toBe('0');
  expect(rawApi.setRawControls).toHaveBeenLastCalledWith(expect.anything(), { 'grading.shadows.hue': 240 });
  act(() => finish()); await flush();
  const mid = host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.midtones.hue"]')!;
  expect(mid.disabled).toBe(false); expect(mid.value).toBe('0');
  act(() => host.querySelectorAll<HTMLInputElement>('.raw-grading-band input')[0].click());
  expect(host.querySelector<HTMLInputElement>('[data-adjustment-id="grading.shadows.hue"]')!.value).toBe('240');
  expect(commitHistory.mock.calls.filter(([request]) => request.action === 'commit')).toHaveLength(1);
});

it('exposes RAW-only categories, switches display contracts without mutation and resets selection after Asset departure',async()=>{
 const crop:rawApi.RawCrop={geometry:{rect:{x0:.2,y0:.2,x1:.8,y1:.8},angle:0},aspect:null,flip_h:false,flip_v:false};
 const ordinaryHistogram={r:new Uint32Array(256),g:new Uint32Array(256),b:new Uint32Array(256),y:new Uint32Array(256)};
  ordinaryHistogram.r[44]=100;
 vi.mocked(rawApi.readRawSettings).mockImplementation(async doc=>({...rawSettings(doc),crop,orientation:'Normal'}));
 vi.mocked(rawApi.rawPreview).mockImplementation(async(doc,_serial,_signal,_kind,target)=>({blob:new Blob(['png']),width:16,height:12,epoch:1,sequence:1,
   scopeData: target?.mode==='crop-edit' ? null : previewScopes(ordinaryHistogram, 44),
  frame:{geometryId:target?.mode==='crop-edit'?'e'.repeat(64):'a'.repeat(64),nativeWidth:4000,nativeHeight:3000,aspect:4/3,fullWidth:16,fullHeight:12,window:null},
  ...(target?.mode==='crop-edit'?{cropDisplay:{canonicalGeometry:{crop,orientation:'Normal'},settingsFingerprint:doc.settingsFingerprint!,bitmapSpace:'oriented-warped-unstraightened-flipped' as const}}:{})}));
 await mount();expect(host.querySelectorAll('.raw-edit-categories input')).toHaveLength(2);
 const ordinaryPath=host.querySelector('[data-channel="r"]')?.getAttribute('d');expect(ordinaryPath).toContain('44,14');
 expect(host.querySelectorAll<HTMLInputElement>('.raw-edit-categories input')[0].checked).toBe(true);
 expect(host.querySelector('.raw-edit-categories input:checked + span')?.textContent).toBe('Develop');
 const developTab=host.querySelector<HTMLElement>('.raw-edit-categories input:checked + span')!;
 const cropTab=host.querySelector<HTMLElement>('.raw-edit-categories input:not(:checked) + span')!;
 expect(getComputedStyle(developTab).backgroundColor).toBe('rgb(48, 48, 51)');
 expect(getComputedStyle(developTab).boxShadow).toContain('#c8c8ca');
 expect(getComputedStyle(cropTab).color).toBe('rgb(165, 165, 168)');
 const saves=vi.mocked(rawApi.saveRawHistory).mock.calls.length;
 await act(async()=>host.querySelectorAll<HTMLInputElement>('.raw-edit-categories input')[1].click());await flush();
 expect(host.querySelector('.raw-edit-categories input:checked + span')?.textContent).toBe('Crop');
 expect(getComputedStyle(cropTab).backgroundColor).toBe('rgb(48, 48, 51)');
 expect(getComputedStyle(developTab).color).toBe('rgb(165, 165, 168)');
 expect(host.querySelector('.raw-crop-controls')).not.toBeNull();expect(host.querySelector('.raw-adjustment-controls')).toBeNull();
 expect(host.querySelector('.raw-crop-reset')?.textContent).toBe('Reset Crop');
 expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toBe(ordinaryPath);
 expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)![4]?.mode).toBe('crop-edit');expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(saves);
 await act(async()=>host.querySelectorAll<HTMLInputElement>('.raw-edit-categories input')[0].click());await flush();
 expect(host.querySelector('.raw-adjustment-controls')).not.toBeNull();expect(vi.mocked(rawApi.rawPreview).mock.calls.at(-1)![4]?.mode).toBe('whole');
 await act(async()=>host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[1].click());await flush();expect(host.querySelector('.raw-edit-categories')).not.toBeNull();
 await act(async()=>host.querySelectorAll<HTMLButtonElement>('.filmstrip-item')[2].click());await flush();
 expect(host.querySelectorAll<HTMLInputElement>('.raw-edit-categories input')[0].checked).toBe(true);
});

it('commits keyboard Straighten before Undo and displays the restored Native angle',async()=>{
 const crop:rawApi.RawCrop={geometry:{rect:{x0:.2,y0:.2,x1:.8,y1:.8},angle:0},aspect:null,flip_h:false,flip_v:false};
 vi.mocked(rawApi.readRawSettings).mockImplementation(async doc=>({...rawSettings(doc),crop,orientation:'Normal'}));
 vi.mocked(rawApi.rawPreview).mockImplementation(async(doc,_serial,_signal,_kind,target)=>({blob:new Blob(['png']),width:16,height:12,epoch:1,sequence:1, scopeData: null,
  frame:{geometryId:'e'.repeat(64),nativeWidth:4000,nativeHeight:3000,aspect:4/3,fullWidth:16,fullHeight:12,window:null},
  ...(target?.mode==='crop-edit'?{cropDisplay:{canonicalGeometry:{crop:(doc as rawApi.RawSettings).crop!,orientation:'Normal'},settingsFingerprint:doc.settingsFingerprint!,bitmapSpace:'oriented-warped-unstraightened-flipped' as const}}:{})}));
 vi.mocked(rawApi.beginRawGeometry).mockImplementation(async(doc,id)=>({...doc,gestureId:id,sequence:-1}));
 vi.mocked(rawApi.updateRawGeometry).mockImplementation(async(doc,id,sequence,intent)=>({...doc as rawApi.RawSettings,revision:doc.revision+1,settingsFingerprint:'f'.repeat(64),crop:{...crop,geometry:{...crop.geometry,angle:intent.type==='straighten'?intent.params.angle:0}},gestureId:id,sequence}));
 commitHistory.mockImplementation(async request=>request.action==='undo'?rawHistoryResult({...request,doc:{...request.doc,revision:request.doc.revision+1,settingsFingerprint:'a'.repeat(64),crop}}, {history:{initialized:true,cursor:0,length:1,selectedStepId:null}}):rawHistoryResult(request));
 await mount();await act(async()=>host.querySelectorAll<HTMLInputElement>('.raw-edit-categories input')[1].click());await flush();
 const range=host.querySelector<HTMLInputElement>('[data-adjustment-id="crop.angle"]')!;await act(async()=>range.focus());
 act(()=>range.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})));await flush();
 expect(rawApi.beginRawGeometry).toHaveBeenCalledOnce();expect(host.querySelector<HTMLInputElement>('.adjustment-number')!.value).toBe('0.1');
 await act(async()=>host.querySelector<HTMLButtonElement>('.edit-actions button')!.click());await flush();
 expect(vi.mocked(rawApi.saveRawHistory).mock.calls.map(([r])=>r.action)).toEqual(['initialize','commit','undo']);
 expect(host.querySelector<HTMLInputElement>('.adjustment-number')!.value).toBe('0.0');
});

it('requires explicit RAW discard confirmation before Gallery return and never autosaves after detachment',async()=>{
 // The edit budget rejects the Native control update before a History save can be sent.
 vi.mocked(rawApi.setRawControls).mockRejectedValue(new rawApi.RawApiError('raw_session_edit_limit', 502));
 await mount();await editRaw();await clickText(i18n.t('workspace.backToPhotos'));await flush();
 expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('raw_session_edit_limit');
 expect(commitHistory).not.toHaveBeenCalled();
 await clickText(i18n.t('workspace.rawFailure.discardGallery'));expect(rawApi.discardRawWorkspace).not.toHaveBeenCalled();
 await clickText(i18n.t('workspace.rawFailure.cancelDiscard'));expect(rawApi.discardRawWorkspace).not.toHaveBeenCalled();
 await clickText(i18n.t('workspace.rawFailure.discardGallery'));const count=vi.mocked(rawApi.saveRawHistory).mock.calls.length;
 await clickText(i18n.t('workspace.rawFailure.confirmDiscard'));await flush();
 expect(rawApi.discardRawWorkspace).toHaveBeenCalledOnce();expect(host.querySelector('[data-gallery]')).not.toBeNull();
 expect(rawApi.saveRawHistory).toHaveBeenCalledTimes(count);
});
