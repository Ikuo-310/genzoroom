// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRawDocument } from './useRawDocument';
import { frontendLogger } from './frontendLogging';
import * as api from './rawApi';
import { rawSettings } from './test/rawSettings';
import { rawHistoryResult, rawHistoryData, fakeRawHistory } from './test/rawHistory';
import { regionRequest, regionResponse } from './test/rawRegion';
import { ImageViewer } from './ImageViewer';
import { copyEditSettings, copyLightcraftEditSettings, readEditClipboard } from './editClipboard';
import { defaultRecipe } from './editing';
import './i18n';

vi.mock('./rawApi', async original => ({ ...await original<typeof import('./rawApi')>(),
  closeRawDocument: vi.fn(), discardRawWorkspace:vi.fn(), beginRawGeometry: vi.fn(),updateRawGeometry: vi.fn(),recoverRawGeometry: vi.fn(), beginRawCurveInteraction: vi.fn(), cancelRawCurveInteraction: vi.fn(), updateRawTargetedCurve: vi.fn(), beginRawMixerInteraction: vi.fn(), updateRawMixerInteraction: vi.fn(), cancelRawMixerInteraction: vi.fn(), endRawMixerInteraction: vi.fn(), rawCapability: vi.fn(), createRawWorkspace: vi.fn(), openRawDocument: vi.fn(),
  rawRegionOwner: vi.fn(), rawRegion: vi.fn(), cancelRawRegion: vi.fn(async () => {}), abortRawWorkspaceRequests: vi.fn(),
  rawPreview: vi.fn(), cancelRawPreview: vi.fn(async () => {}), readRawDocument: vi.fn(), readRawSettings: vi.fn(), setRawControls: vi.fn(), releaseRawWorkspace: vi.fn(), rawWorkspaceEmpty: vi.fn(),
  readRawHistory: vi.fn(), readRawCopySettings: vi.fn(), saveRawHistory: vi.fn(),
  beginRawPointColorInteraction: vi.fn(), updateRawPointColorInteraction: vi.fn(), cancelRawPointColorInteraction: vi.fn() }));
const commitHistory = vi.fn(async (request: api.RawHistoryRequest): Promise<api.RawHistoryResult> => rawHistoryResult(request));
let root: Root, host: HTMLDivElement;
let current: ReturnType<typeof useRawDocument>;
const createURL = vi.fn(), revokeURL = vi.fn();
let decode: () => Promise<void>;
function Harness({ id, before = false }: { id: string | null; before?: boolean }) { current = useRawDocument(id, before); return <span>{current?.url}</span>; }
function TargetedViewerHarness({ id }: { id: string }) {
  current = useRawDocument(id);
  const source = current?.document;
  return current?.url ? <ImageViewer src={current.url} documentKey={`${id}:${source?.generation}:${source?.documentToken}`}
    previewPixels rawFrame={current.frame} rawTargetedActive={current.targetedCurveActive}
    rawTargetCrop={current.settings?.crop} rawTargetOrientation={current.settings?.orientation}
    rawTargetSourceSize={source?.sourceWidth && source?.sourceHeight ? { x: source.sourceWidth, y: source.sourceHeight } : undefined}
    onRawTargetBegin={current.beginTargetedCurve} onRawTargetMove={current.updateTargetedCurve}
    onRawTargetFinish={current.finishTargetedCurve} onRawTargetCancel={current.cancelTargetedGesture}
    onRawTargetEscape={current.cancelTargetedCurve} alt="raw" leftOpen={false} rightOpen={false}
    onToggleLeft={() => {}} onToggleRight={() => {}} /> : null;
}
async function render(id: string | null, before = false) { await act(async () => { root.render(<Harness id={id} before={before} />); }); }
async function remount(id: string) {
  await act(async () => root.unmount()); await flush();
  root = createRoot(document.createElement('div'));
  await render(id); await flush();
}
async function flush() { await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); }); }
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function previewScopes(histogram: Omit<api.RawPreviewScopes['histogram'], 'samples'>, marker: number): api.RawPreviewScopes {
  const waveform = new Uint16Array(32768); waveform[marker] = marker;
  const vectorscope = new Uint32Array(257 * 257); vectorscope[marker] = marker * 100_000 + 7;
  return { histogram: { ...histogram, samples: marker }, waveform, vectorscope };
}
beforeEach(() => {
  vi.mocked(api.readRawHistory).mockReset().mockImplementation(async doc => rawHistoryData(doc));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); root = createRoot(host);
  vi.clearAllMocks(); vi.mocked(api.readRawCopySettings).mockReset(); decode = async () => {};
  vi.stubGlobal('Image', class { src = ''; naturalWidth = 16; naturalHeight = 12; decode() { return decode(); } removeAttribute() {} });
  vi.stubGlobal('URL', { createObjectURL: createURL, revokeObjectURL: revokeURL });
  createURL.mockImplementation(() => `blob:raw-${createURL.mock.calls.length}`);
  vi.mocked(api.rawCapability).mockResolvedValue(true);
  vi.mocked(api.rawRegionOwner).mockResolvedValue({ sourceId: 'b'.repeat(64), supported: true });
  vi.mocked(api.rawRegion).mockReset().mockRejectedValue(new api.RawApiError('raw_region_unsupported'));
  vi.mocked(api.createRawWorkspace).mockResolvedValue('workspace');
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({
    workspaceId, assetId, handle: assetId, generation: 1, documentToken: assetId, revision: 1, sourceWbMode: 'absolute', sourceWidth: 4000, sourceHeight: 3000 }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null});
  vi.mocked(api.beginRawCurveInteraction).mockResolvedValue('a'.repeat(32));
  vi.mocked(api.beginRawPointColorInteraction).mockResolvedValue('d'.repeat(32));
  vi.mocked(api.updateRawPointColorInteraction).mockImplementation(async (_doc, _serial, _signal, _target, operation) => operation.sequence);
  vi.mocked(api.cancelRawPointColorInteraction).mockResolvedValue();
  vi.mocked(api.beginRawMixerInteraction).mockResolvedValue('b'.repeat(32));
  vi.mocked(api.updateRawMixerInteraction).mockImplementation(async (_doc, _serial, _signal, _target, interaction) => ({
    sequence: interaction.sequence, changes: { [`mixer.red.${interaction.target}`]: 1.5, [`mixer.orange.${interaction.target}`]: .75 },
  }));
  vi.mocked(api.cancelRawMixerInteraction).mockResolvedValue();
  vi.mocked(api.endRawMixerInteraction).mockImplementation(async request => commitHistory({ ...request,
    action: 'operate', operation: { kind: 'mixerTarget', metadata: { target: request.target } },
    mixerInteractionId: request.interactionId }));
  vi.mocked(api.cancelRawCurveInteraction).mockResolvedValue();
  vi.mocked(api.readRawDocument).mockImplementation(async doc => doc);
  vi.mocked(api.readRawSettings).mockImplementation(async doc => rawSettings(doc));
  vi.mocked(api.setRawControls).mockImplementation(async (doc, patch) => ({ ...rawSettings(doc), revision: doc.revision + 1,
    settingsFingerprint: String(doc.revision + 1).padStart(64, '0'),
    values: { ...rawSettings(doc).values, ...patch } }));
  commitHistory.mockReset().mockImplementation(async request => rawHistoryResult(request));
  vi.mocked(api.saveRawHistory).mockReset().mockImplementation(async request => request.action === 'initialize'
    ? rawHistoryResult(request) : commitHistory(request));
  vi.mocked(api.releaseRawWorkspace).mockReset().mockResolvedValue();
  vi.mocked(api.closeRawDocument).mockReset().mockResolvedValue();
  vi.mocked(api.rawWorkspaceEmpty).mockResolvedValue(false);
});

it('connects Region only explicitly and clears document-owned candidates on photo departure', async () => {
  const asset = regionRequest().identity.assetId;
  const histogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
  histogram.r[73] = 5;
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
    handle: '2'.repeat(32), generation: 1, documentToken: 'c'.repeat(32), revision: 1 }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1,
    scopeData: { histogram: { ...histogram, samples: 0 }, waveform: new Uint16Array(32768), vectorscope: new Uint32Array(257 * 257) },
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.rawRegion).mockImplementation(async (_doc, target) => ({ operation: 'render',
    metadata: regionResponse(target as ReturnType<typeof regionRequest>), blob: new Blob(['region']) }));
  await render(asset); await flush();
  expect(current!.scopeData?.histogram?.r[73]).toBe(5);
  expect(api.rawRegionOwner).not.toHaveBeenCalled(); expect(api.rawRegion).not.toHaveBeenCalled();
  await act(async () => { expect(await current!.connectRegion()).toBe(true); });
  const delivery = current!.regionDelivery!;
  expect(delivery.owner?.sourceId).toBe('b'.repeat(64));
  const doc = current!.document!;
  const item = regionRequest({ identity: { assetId: asset, sourceId: 'b'.repeat(64), generation: doc.generation,
    documentToken: doc.documentToken, kind: 'after', revision: doc.revision }, documentRevision: doc.revision });
  const wholeUrl = current!.url;
  await act(async () => { expect(delivery.submit({ planGeneration: 100, items: [item] })).toBe(true); });
  await flush();
  expect(delivery.candidate?.result.operation).toBe('render');
  expect(current!.url).toBe(wholeUrl); expect(createURL).toHaveBeenCalledTimes(2);
  await render(null); await flush();
  expect(delivery.candidate).toBeUndefined(); expect(delivery.state.pending).toBeUndefined();
  expect(delivery.submit({ planGeneration: 101, items: [item] })).toBe(false);
});

it('rejects a delayed Region response from the first A after A to B to A', async () => {
  const asset = regionRequest().identity.assetId, pending = deferred<api.RawRegionResult>();
  let openCount = 0;
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
    handle: `handle-${++openCount}`, generation: 1, documentToken: String(openCount).padStart(32, '0'), revision: 1 }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['whole']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.rawRegion).mockReturnValueOnce(pending.promise);
  await render(asset); await flush();
  await act(async () => { expect(await current!.connectRegion()).toBe(true); });
  const firstA = current!.document!, oldDelivery = current!.regionDelivery!;
  const item = regionRequest({ identity: { assetId: asset, sourceId: 'b'.repeat(64), generation: firstA.generation,
    documentToken: firstA.documentToken, kind: 'after', revision: firstA.revision }, documentRevision: firstA.revision });
  await act(async () => { expect(oldDelivery.submit({ planGeneration: 100, items: [item] })).toBe(true); });
  await flush();

  await render('next-photo'); await flush();
  await render(asset); await flush();
  expect(current!.document!.generation).toBe(firstA.generation);
  expect(current!.document!.documentToken).not.toBe(firstA.documentToken);
  const currentUrl = current!.url;
  const urlCount = createURL.mock.calls.length;
  expect(currentUrl).toBeDefined();

  await act(async () => pending.resolve({ operation: 'render', metadata: regionResponse(item), blob: new Blob(['old-region']) }));
  await flush();
  expect(current?.url).toBe(currentUrl);
  expect(current?.regionDisplay).toBeUndefined();
  expect(oldDelivery.candidate).toBeUndefined();
  expect(createURL.mock.calls).toHaveLength(urlCount);
});

it('turns targeted mode off on hover Escape and cancels one active interaction without saving History', async () => {
  const asset = regionRequest().identity.assetId;
  vi.mocked(api.readRawDocument).mockImplementation(async doc => ({ ...doc, sourceWidth: 16, sourceHeight: 12 }));
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), sourceWidth: 16, sourceHeight: 12 }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 16, nativeHeight: 12, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  await act(async () => root.render(<TargetedViewerHarness id={asset} />)); await flush();
  const viewport = host.querySelector<HTMLElement>('.viewer-viewport')!;
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 300 });
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300));
  act(() => resize());
  const image = host.querySelector<HTMLImageElement>('.raw-whole-base')!;
  Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 16 });
  Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 12 });
  act(() => image.dispatchEvent(new Event('load')));
  const position = host.querySelector<HTMLElement>('.viewer-image-position')!;
  vi.spyOn(position, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 200, 100));
  Object.defineProperty(viewport, 'setPointerCapture', { configurable: true, value: vi.fn() });

  const historyWrites = vi.mocked(api.saveRawHistory).mock.calls.length;
  act(() => current!.toggleTargetedCurve());
  act(() => viewport.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 150, clientY: 125 })));
  expect(current!.targetedCurveActive).toBe(true);
  expect(host.querySelector('[data-testid="viewer-point-loupe"]')).not.toBeNull();
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(current!.targetedCurveActive).toBe(false);
  expect(host.querySelector('[data-testid="viewer-point-loupe"]')).toBeNull();
  expect(api.cancelRawCurveInteraction).not.toHaveBeenCalled();
  expect(vi.mocked(api.saveRawHistory)).toHaveBeenCalledTimes(historyWrites);

  act(() => current!.toggleTargetedCurve());
  const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 150, clientY: 125 });
  Object.defineProperty(down, 'pointerId', { value: 91 });
  act(() => viewport.dispatchEvent(down)); await flush();
  expect(api.beginRawCurveInteraction).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="viewer-point-loupe"]')).toBeNull();

  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await flush();
  expect(current!.targetedCurveActive).toBe(false);
  expect(api.cancelRawCurveInteraction).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="viewer-point-loupe"]')).toBeNull();
  expect(position.style.cursor).toBe('');
  expect(vi.mocked(api.saveRawHistory)).toHaveBeenCalledTimes(historyWrites);
  expect(vi.mocked(api.saveRawHistory).mock.calls.some(([request]) => request.action === 'operate')).toBe(false);
});

it.each(['pagehide', 'departure', 'photoSwitch', 'galleryReturn', 'mutation', 'beforeEnd'])('reclaims a decoded Region display on %s', async boundary => {
  const asset = regionRequest().identity.assetId;
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
    handle: '2'.repeat(32), generation: 1, documentToken: 'c'.repeat(32), revision: 1 }));
  vi.stubGlobal('Image', class { src = ''; get naturalWidth() { return this.src === 'blob:raw-1' ? 16 : 8; }
    get naturalHeight() { return this.src === 'blob:raw-1' ? 12 : 8; }
    decode() { return Promise.resolve(); } removeAttribute() {} });
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, fullWidth: 16, fullHeight: 12, aspect: 4/3, window: null } });
  vi.mocked(api.rawRegion).mockImplementation(async (_doc, target) => ({ operation: 'render',
    metadata: regionResponse(target as ReturnType<typeof regionRequest>), blob: new Blob(['region']) }));
  await render(asset); await flush();
  expect(window.genzoroomRegion).toBeUndefined();
  await act(async () => { await current!.connectRegion(); });
  const doc = current!.document!, delivery = current!.regionDelivery!;
  const item = regionRequest({ identity: { assetId: asset, sourceId: 'b'.repeat(64), generation: doc.generation,
    documentToken: doc.documentToken, kind: 'after', revision: doc.revision }, documentRevision: doc.revision,
    fullWidth: 16, fullHeight: 12, window: { x: 0, y: 0, w: 8, h: 8 }, validRegion: { x: 0, y: 0, w: 8, h: 8 }, context: 0 });
  await act(async () => { delivery.submit({ planGeneration: 100, items: [item] }); }); await flush();
  expect(current!.regionDisplay?.after.url).toBe('blob:raw-2');
  expect(current!.regionDisplay?.wholeAfter.url).toBe(current!.url);
  if (boundary === 'pagehide') { await act(async () => window.dispatchEvent(new Event('pagehide'))); }
  else if (boundary === 'departure' || boundary === 'galleryReturn') await render(null);
  else if (boundary === 'photoSwitch') await render('next-photo');
  else if (boundary === 'mutation') await act(async () => current!.changeControls({ 'light.exposure': 1 }));
  else { await render(asset, true); await render(asset, false); }
  await flush();
  expect(current?.regionDisplay).toBeUndefined();
  expect(revokeURL.mock.calls.filter(([url]) => url === 'blob:raw-2')).toHaveLength(1);
});

it('installs the opt-in manual diagnostic trigger without automatic requests and removes it on departure', async () => {
  localStorage.setItem('genzoroom-raw-region-debug', '1');
  try {
    vi.mocked(api.rawRegionOwner).mockResolvedValue({ sourceId: 'b'.repeat(64), supported: false });
    await render('a'); await flush();
    expect(window.genzoroomRegion).toBeDefined(); expect(api.rawRegionOwner).not.toHaveBeenCalled();
    expect(api.rawRegion).not.toHaveBeenCalled();
    await act(async () => { expect(await window.genzoroomRegion!.request({
      visible: { x0: 0, y0: 0, x1: 100, y1: 100 }, context: 0, prefetch: 0 })).toBe(false); });
    expect(api.rawRegion).not.toHaveBeenCalled();
    await render(null); expect(window.genzoroomRegion).toBeUndefined();
  } finally { localStorage.removeItem('genzoroom-raw-region-debug'); }
});

it('connects Region only while Developer Diagnostics is explicitly attached and closes its channel on photo departure', async () => {
  const opened: Array<{ onmessage: ((event: MessageEvent) => void) | null; closed: boolean }> = [];
  class DiagnosticChannel {
    onmessage: ((event: MessageEvent) => void) | null = null; closed = false;
    constructor() { opened.push(this); }
    postMessage() {}
    close() { this.closed = true; }
  }
  vi.stubGlobal('BroadcastChannel', DiagnosticChannel);
  await render('photo-one'); await flush();
  expect(api.rawRegionOwner).not.toHaveBeenCalled(); expect(api.rawRegion).not.toHaveBeenCalled();
  const first = opened[0];
  await act(async () => first.onmessage?.({ data: { type: 'attach', clientId: 'developer-ui' } } as MessageEvent)); await flush();
  expect(api.rawRegionOwner).toHaveBeenCalledTimes(1); expect(api.rawRegion).not.toHaveBeenCalled();
  await render('photo-two'); await flush();
  expect(first.closed).toBe(true); expect(api.rawRegion).not.toHaveBeenCalled();
  expect(opened).toHaveLength(2);
  await render(null); await flush();
  expect(opened[1].closed).toBe(true);
});

it('publishes capability checking immediately, then republishes the asynchronous supported result', async () => {
  const gate = deferred<boolean>();
  const channels: Array<{ onmessage: ((event: MessageEvent) => void) | null; messages: unknown[] }> = [];
  class DiagnosticChannel {
    onmessage: ((event: MessageEvent) => void) | null = null; messages: unknown[] = [];
    constructor() { channels.push(this); }
    postMessage(message: unknown) { this.messages.push(message); }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', DiagnosticChannel);
  vi.mocked(api.rawCapability).mockReturnValue(gate.promise);
  await render('photo-one'); await flush();
  const channel = channels[0];
  await act(async () => channel.onmessage?.({ data: { type: 'attach', clientId: 'developer-ui' } } as MessageEvent));
  const checking = channel.messages.filter((message): message is { type: string; state?: { supported: boolean | null } } =>
    typeof message === 'object' && message !== null && 'type' in message && (message as { type: string }).type === 'state').at(-1);
  expect(checking?.state?.supported).toBeNull();
  await act(async () => gate.resolve(true)); await flush();
  const states = channel.messages.filter((message): message is { type: string; state?: { supported: boolean | null } } =>
    typeof message === 'object' && message !== null && 'type' in message && (message as { type: string }).type === 'state');
  expect(states.at(-1)?.state?.supported).toBe(true);
  expect(api.rawRegion).not.toHaveBeenCalled();
});

it('publishes a distinct owner lookup failure instead of leaving capability indefinitely unknown', async () => {
  const channels: Array<{ onmessage: ((event: MessageEvent) => void) | null; messages: unknown[] }> = [];
  class DiagnosticChannel {
    onmessage: ((event: MessageEvent) => void) | null = null; messages: unknown[] = [];
    constructor() { channels.push(this); }
    postMessage(message: unknown) { this.messages.push(message); }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', DiagnosticChannel);
  vi.mocked(api.rawRegionOwner).mockRejectedValue(new api.RawApiError('raw_stale_handle', 409));
  await render('photo-one'); await flush();
  const channel = channels[0];
  await act(async () => channel.onmessage?.({ data: { type: 'attach', clientId: 'developer-ui' } } as MessageEvent)); await flush();
  const states = channel.messages.filter((message): message is { type: string; state?: { supported: boolean | null; errorCode?: string } } =>
    typeof message === 'object' && message !== null && 'type' in message && (message as { type: string }).type === 'state');
  expect(states.at(-1)?.state).toMatchObject({ supported: null, errorCode: 'raw_region_owner_failed', ownerErrorCode: 'raw_stale_handle', ownerHttpStatus: 409 });
  vi.mocked(api.rawRegionOwner).mockResolvedValue({ sourceId: 'b'.repeat(64), supported: true });
  await act(async () => channel.onmessage?.({ data: { type: 'state.request', clientId: 'developer-ui' } } as MessageEvent)); await flush();
  const recovered = channel.messages.at(-1) as { state: { supported: boolean; errorCode?: string; ownerErrorCode?: string } };
  expect(recovered.state.supported).toBe(true);
  expect(recovered.state.errorCode).toBeUndefined();
  expect(recovered.state.ownerErrorCode).toBeUndefined();
  expect(api.rawRegion).not.toHaveBeenCalled();
});

it.each(['currentBefore', 'oldBeforeReceipt', 'staleAfter', 'beforeKeyChange', 'assetSwitch', 'staleGeometry'] as const)(
  'keeps retained Before sampling ownership correct after an After revision: %s', async boundary => {
  const asset = regionRequest().identity.assetId; enableBefore();
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
    handle: '2'.repeat(32), generation: 1, documentToken: 'c'.repeat(32), revision: 1 }));
  createURL.mockImplementation((blob: Blob) => `blob:${blob.type.includes('region') ? 'region' : 'base'}-${createURL.mock.calls.length}`);
  vi.stubGlobal('Image', class { src = ''; get naturalWidth() { return this.src.includes('region') ? 8 : 16; }
    get naturalHeight() { return this.src.includes('region') ? 8 : 12; } decode() { return Promise.resolve(); } removeAttribute() {} });
  vi.mocked(api.rawPreview).mockImplementation(async (doc, _serial, _signal, kind = 'after', target) => ({
    blob: new Blob(['base'], { type: 'image/base' }), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null, kind,
    quality: target!.quality, key: kind === 'before' ? doc.beforeKey! : undefined,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, fullWidth: 16, fullHeight: 12, aspect: 4/3, window: null } }));
  vi.mocked(api.rawRegion).mockImplementation(async (_doc, target) => ({ operation: 'render',
    metadata: regionResponse(target as ReturnType<typeof regionRequest>), blob: new Blob(['region'], { type: 'image/region' }) }));
  await render(asset, true); await flush();
  await act(async () => { await current!.connectRegion(); });
  const submit = async (generation: number) => {
    const doc = current!.document!;
    const after = regionRequest({ identity: { assetId: asset, sourceId: 'b'.repeat(64), generation: doc.generation,
      documentToken: doc.documentToken, kind: 'after', revision: doc.revision }, documentRevision: doc.revision,
      fullWidth: 16, fullHeight: 12, window: { x: 0, y: 0, w: 8, h: 8 }, validRegion: { x: 0, y: 0, w: 8, h: 8 }, context: 0 });
    const before = { ...after, requestId: 'e'.repeat(32), identity: { assetId: asset, sourceId: 'b'.repeat(64),
      generation: doc.generation, documentToken: doc.documentToken, kind: 'before' as const, beforeKey: doc.beforeKey! } };
    await act(async () => { expect(current!.regionDelivery!.submit({ planGeneration: generation, items: [after, before] })).toBe(true); });
    await flush();
  };
  await submit(100);
  expect(current!.regionDisplay?.before?.metadata.kind).toBe('before');
  const originalBefore = current!.regionDisplay!.wholeBefore!;
  const baseline = originalBefore.url;
  await render(asset, false); await act(async () => { current!.changeControls({ 'light.exposure': 1 }); current!.flushControls(); }); await flush();
  expect(current!.imageRevision).toBe(2);
  await render(asset, true); await flush(); await submit(200);
  expect(current!.regionDisplay?.wholeBefore?.url).toBe(baseline);
  expect(current!.regionDisplay?.wholeBefore?.doc.revision).toBe(2);
  // The bitmap is retained, but the old receipt object is not the displayed sampling owner.
  expect(originalBefore.doc.revision).toBe(1);
  expect(current!.regionDisplay!.wholeBefore).not.toBe(originalBefore);
  expect(vi.mocked(api.rawPreview).mock.calls.filter(call => call[3] === 'before')).toHaveLength(1);
  await act(async () => current!.togglePick()); await flush();
  expect(current!.pickActive).toBe(true);
  await submit(300);
  const displayed = current!.regionDisplay!.wholeBefore!;
  expect(displayed.doc.beforeKey).toBe(current!.document!.beforeKey);
  expect(current!.regionDisplay!.before!.metadata.identity.sourceId).toBe(current!.regionDelivery!.owner!.sourceId);
  const target: api.RawPickTarget = { url: displayed.url, doc: displayed.doc,
    frame: { kind: 'before', geometryId: displayed.frame.geometryId, maxSide: displayed.maxSide!, quality: displayed.quality } };
  if (boundary === 'oldBeforeReceipt') target.doc = originalBefore.doc;
  if (boundary === 'staleAfter') {
    Object.assign(target, current!.pickTargets.after!);
    target.doc = { ...target.doc, revision: target.doc.revision - 1 };
  }
  if (boundary === 'staleGeometry') target.frame = { ...target.frame, geometryId: 'f'.repeat(64) };
  if (boundary === 'beforeKeyChange') {
    vi.mocked(api.setRawControls).mockImplementationOnce(async (doc, patch) => ({ ...rawSettings(doc), revision: doc.revision + 1,
      beforeKey: 'f'.repeat(64), settingsFingerprint: 'f'.repeat(64), values: { ...rawSettings(doc).values, ...patch } }));
    await act(async () => { current!.changeControls({ 'light.exposure': 2 }); current!.flushControls(); }); await flush();
    expect(current!.document!.beforeKey).not.toBe(target.doc.beforeKey);
    await act(async () => current!.togglePick()); await flush();
  }
  if (boundary === 'assetSwitch') {
    await render('next-photo', true); await flush();
    expect(current!.assetId).not.toBe(target.doc.assetId);
    await act(async () => current!.togglePick()); await flush();
  }
  expect(current!.pickActive).toBe(true);
  commitHistory.mockClear();
  await act(async () => current!.pick(target, { x: .4, y: .6 })); await flush();
  if (boundary !== 'currentBefore') {
    expect(commitHistory).not.toHaveBeenCalled();
    return;
  }
  expect(commitHistory).toHaveBeenCalledOnce();
  expect(commitHistory.mock.calls[0][0].doc.revision).toBe(2);
  expect(commitHistory.mock.calls[0][0].operation).toEqual({ kind: 'wbPick', metadata: {}, frame: {
    kind: 'before', geometryId: 'a'.repeat(64), maxSide: displayed.maxSide, quality: displayed.quality, x: .4, y: .6 } });
});
it('gates Point Color picking at capacity and Color OFF and recomputes availability for the next Document', async () => {
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, fullWidth: 16, fullHeight: 12,
      aspect: 4 / 3, window: null } });
  const sample = { lum: .5, chroma: .1, hue: 12, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(api.readRawSettings).mockImplementation(async doc => {
    const settings = rawSettings(doc);
    if (doc.assetId === 'eight') settings.point_colors = Array.from({ length: 8 }, () => sample);
    if (doc.assetId === 'color-off') settings.sections.color = false;
    return settings;
  });
  await render('eight'); await flush(); expect(current!.pointColorPickAvailable).toBe(false);
  await render('color-off'); await flush(); expect(current!.pointColorPickAvailable).toBe(false);
  await render('a'); await flush(); expect(current!.pointColorPickAvailable).toBe(true);
  await render('b'); await flush(); expect(current!.pointColorPickActive).toBe(false);
  expect(current!.pointColorPickAvailable).toBe(true);
});
afterEach(async () => { act(() => root.unmount()); await flush(); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('copies selected confirmed settings through one owner-bound request and keeps Crop explicit', async () => {
  const asset = regionRequest().identity.assetId;
  await render(asset); await flush();
  vi.mocked(api.readRawCopySettings).mockImplementation(async (doc, selectedIds) => ({ ...doc,
    documentRevision: doc.revision, recipeRevision: doc.recipeRevision!, sourceWbMode: doc.sourceWbMode ?? 'unknown', selectedIds: [...selectedIds],
    settings: { light: { exposure: 1.23456789 } } }));
  const historyWrites = vi.mocked(api.saveRawHistory).mock.calls.length;
  await act(async () => { await current!.copySettings('source.dng'); });
  expect(api.readRawCopySettings).toHaveBeenCalledOnce();
  expect(api.saveRawHistory).toHaveBeenCalledTimes(historyWrites);
  expect(vi.mocked(api.readRawCopySettings).mock.calls[0][1]).not.toContain('crop');
  expect(readEditClipboard()).toMatchObject({ engine: 'lightcraft', sourceAssetId: asset, sourceFilename: 'source.dng',
    settings: { light: { exposure: 1.23456789 } } });
  await act(async () => { await current!.copySettings('source.dng', ['crop']); });
  expect(vi.mocked(api.readRawCopySettings).mock.calls[1][1]).toEqual(['crop']);
});

it('does not replace the shared clipboard when a copy reply belongs to a departed owner', async () => {
  const asset = regionRequest().identity.assetId, pending = deferred<api.RawCopySettingsResponse>();
  await render(asset); await flush();
  copyEditSettings(defaultRecipe(), 'jpeg-source', 'source.jpg');
  vi.mocked(api.readRawCopySettings).mockReturnValue(pending.promise);
  const copy = current!.copySettings('stale.dng').then(() => undefined, error => error);
  await flush();
  const source = current!.settings!;
  await render('next-photo'); await flush();
  await act(async () => pending.resolve({ ...source, documentRevision: source.revision,
    recipeRevision: source.recipeRevision!, sourceWbMode: source.sourceWbMode ?? 'unknown', selectedIds: ['basic.exposure'], settings: { light: { exposure: 1 } } }));
  await expect(copy).resolves.toMatchObject({ code: 'raw_stale_handle' });
  expect(readEditClipboard()).toMatchObject({ engine: 'jpeg', sourceAssetId: 'jpeg-source' });
});

it('projects selected copied settings into one settingsPaste History operation', async () => {
  const asset = regionRequest().identity.assetId;
  const confirmed = rawSettings({ workspaceId: 'source-workspace', handle: 'source-handle', assetId: 'source-asset', generation: 1,
    documentToken: 'source-token', revision: 4, recipeRevision: 7 });
  copyLightcraftEditSettings({ ...confirmed, documentRevision: confirmed.revision, sourceWbMode: confirmed.sourceWbMode ?? 'unknown',
    selectedIds: ['basic.exposure', 'whiteBalance'],
    settings: { light: { exposure: 1.25 }, wb: { mode: 'custom', scale: 'kelvin', temp: 5200, tint: 7 } } }, 'source.dng');
  await render(asset); await flush();
  commitHistory.mockImplementationOnce(async request => rawHistoryResult(request, { history: { initialized: true, cursor: 1,
    length: 1, selectedStepId: request.saveId } }));
  await act(async () => { await current!.pasteSettings(['basic.exposure']); });
  const request = vi.mocked(api.saveRawHistory).mock.calls.map(([value]) => value).find(value => value.action === 'operate');
  expect(request).toMatchObject({ action: 'operate', operation: { kind: 'settingsPaste',
    metadata: { sourceAssetId: 'source-asset', sourceFilename: 'source.dng', selectedIds: ['basic.exposure'] },
    copySettings: { light: { exposure: 1.25 } } } });
  expect(current?.history?.length).toBe(1);
});

it('filters only incompatible WB, preserves the clipboard, and disables WB-only paste', async () => {
  const asset = regionRequest().identity.assetId;
  const confirmed = rawSettings({ workspaceId: 'wb-source-workspace', handle: 'wb-source-handle', assetId: 'wb-source', generation: 1,
    documentToken: 'wb-source-token', revision: 1, recipeRevision: 2 });
  copyLightcraftEditSettings({ ...confirmed, documentRevision: confirmed.revision, sourceWbMode: 'absolute',
    selectedIds: ['basic.exposure', 'whiteBalance'], settings: { light: { exposure: 1.25 },
      wb: { mode: 'custom', scale: 'kelvin', temp: 5200, tint: 7 } } }, 'source.dng');
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({
    workspaceId, assetId, handle: assetId, generation: 1, documentToken: assetId, revision: 1, sourceWbMode: 'relative' }));
  await render(asset); await flush();
  expect(current?.clipboardPasteableSettingIds).toEqual(['basic.exposure']);
  expect(current?.clipboardWbCompatibilityBlocked).toBe(true);
  expect(current?.clipboardWbCompatibilityReason).toBe('wbScaleMismatch');
  await act(async () => { await current!.pasteSettings(); });
  const request = vi.mocked(api.saveRawHistory).mock.calls.map(([value]) => value).find(value => value.action === 'operate');
  expect(request).toMatchObject({ operation: { kind: 'settingsPaste',
    metadata: { selectedIds: ['basic.exposure'], sourceWbMode: 'absolute' }, copySettings: { light: { exposure: 1.25 } } } });
  await act(async () => { await current!.pasteSettings(['whiteBalance', 'basic.exposure']); });
  const selectedRequest = vi.mocked(api.saveRawHistory).mock.calls.map(([value]) => value)
    .filter(value => value.action === 'operate').at(-1);
  expect(selectedRequest).toMatchObject({ operation: { kind: 'settingsPaste',
    metadata: { selectedIds: ['basic.exposure'], sourceWbMode: 'absolute' }, copySettings: { light: { exposure: 1.25 } } } });
  expect((readEditClipboard() as ReturnType<typeof readEditClipboard> & { engine: 'lightcraft' })?.selectedIds)
    .toEqual(['basic.exposure', 'whiteBalance']);

  copyLightcraftEditSettings({ ...confirmed, documentRevision: confirmed.revision, sourceWbMode: 'absolute',
    selectedIds: ['whiteBalance'], settings: { wb: { mode: 'custom', scale: 'kelvin', temp: 5200, tint: 7 } } }, 'source.dng');
  await render(asset); await flush();
  expect(current?.canPasteSettings).toBe(false);
  const operationCount = vi.mocked(api.saveRawHistory).mock.calls.length;
  let rejected: unknown;
  await act(async () => { try { await current!.pasteSettings(); } catch (error) { rejected = error; } });
  expect(rejected).toMatchObject({ code: 'raw_wb_incompatible' });
  expect(vi.mocked(api.saveRawHistory)).toHaveBeenCalledTimes(operationCount);

  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({
    workspaceId, assetId, handle: assetId, generation: 1, documentToken: assetId, revision: 1,
    sourceWbMode: assetId === 'relative-target' ? 'relative' : 'absolute' }));
  await render('compatible-target'); await flush();
  expect(current?.canPasteSettings).toBe(true);
  expect(current?.clipboardSettingIds).toEqual(['whiteBalance']);
  await act(async () => { await current!.pasteSettings(); });
  const compatibleRequest = vi.mocked(api.saveRawHistory).mock.calls.map(([value]) => value)
    .filter(value => value.action === 'operate').at(-1);
  expect(compatibleRequest).toMatchObject({ operation: { kind: 'settingsPaste',
    metadata: { selectedIds: ['whiteBalance'], sourceWbMode: 'absolute' },
    copySettings: { wb: { scale: 'kelvin', temp: 5200, tint: 7 } } } });
});

it('matches WB compatibility in availability and paste when payload scale disagrees with source mode', async () => {
  const asset = regionRequest().identity.assetId;
  const confirmed = rawSettings({ workspaceId: 'scale-source-workspace', handle: 'scale-source-handle', assetId: 'scale-source', generation: 1,
    documentToken: 'scale-source-token', revision: 1, recipeRevision: 2 });
  copyLightcraftEditSettings({ ...confirmed, documentRevision: confirmed.revision, sourceWbMode: 'absolute',
    selectedIds: ['basic.exposure', 'whiteBalance'], settings: { light: { exposure: 1.5 },
      wb: { mode: 'custom', scale: 'legacy', temp: 5200, tint: 7 } } }, 'source.dng');
  await render(asset); await flush();
  expect(current?.clipboardPasteableSettingIds).toEqual(['basic.exposure']);
  expect(current?.clipboardWbCompatibilityReason).toBe('wbScaleMismatch');
  expect(current?.canPasteSettings).toBe(true);
  await act(async () => { await current!.pasteSettings(); });
  const operation = vi.mocked(api.saveRawHistory).mock.calls.map(([value]) => value)
    .filter(value => value.action === 'operate').at(-1);
  expect(operation).toMatchObject({ operation: { kind: 'settingsPaste',
    metadata: { selectedIds: ['basic.exposure'], sourceWbMode: 'absolute' }, copySettings: { light: { exposure: 1.5 } } } });
  const clipboard = readEditClipboard();
  expect(clipboard?.engine).toBe('lightcraft');
  if (clipboard?.engine === 'lightcraft') expect(clipboard.settings.wb).toEqual({ mode: 'custom', scale: 'legacy', temp: 5200, tint: 7 });

  copyLightcraftEditSettings({ ...confirmed, documentRevision: confirmed.revision, sourceWbMode: 'absolute',
    selectedIds: ['whiteBalance'], settings: { wb: { mode: 'custom', scale: 'legacy', temp: 5200, tint: 7 } } }, 'source.dng');
  await render(asset); await flush();
  expect(current?.canPasteSettings).toBe(false);
  const callCount = vi.mocked(api.saveRawHistory).mock.calls.length;
  let rejected: unknown;
  await act(async () => { try { await current!.pasteSettings(); } catch (error) { rejected = error; } });
  expect(rejected).toMatchObject({ code: 'raw_wb_incompatible' });
  expect(vi.mocked(api.saveRawHistory)).toHaveBeenCalledTimes(callCount);
});

it('RAW Viewer smoke representative lifecycle', async () => {
  vi.useFakeTimers(); enableAutomaticNative();
  const asset = regionRequest().identity.assetId;
  const report: { stages: Record<string, string>; geometry: Record<string, unknown>; finalState: unknown; failure: unknown } = {
    stages: {}, geometry: {}, finalState: null, failure: null };
  let stage = 'open', resize = () => {};
  const host = document.createElement('div'); document.body.append(host);
  const viewer = createRoot(host), views = vi.fn();
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  const native = vi.mocked(api.rawPreview).getMockImplementation()!;
  vi.mocked(api.rawPreview).mockImplementation(async (...args) => {
    const frame = await native(...args);
    // Draft bitmap size can differ while the Full coordinate frame remains identical.
    if (frame.quality === 'draft') return { ...frame, width: frame.width / 2, height: frame.height / 2,
      blob: new Blob(['draft'], { type: `application/x-size-${frame.width / 2}x${frame.height / 2}` }) };
    return frame;
  });
  const draw = () => act(() => viewer.render(<ImageViewer src={current!.url!} documentKey="smoke"
    rawFrame={current!.frame} previewPixels onRawViewChange={views} alt="smoke" leftOpen={false} rightOpen={false}
    onToggleLeft={() => {}} onToggleRight={() => {}} />));
  const snapshot = () => {
    const f = current!.frame!, view = views.mock.calls.at(-1)![0];
    const box = host.querySelector<HTMLElement>('.raw-native-frame')!;
    return { geometryId: f.geometryId, nativeWidth: f.nativeWidth, nativeHeight: f.nativeHeight,
      fullWidth: f.fullWidth, fullHeight: f.fullHeight, aspect: f.aspect,
      bitmapWidth: current!.width, bitmapHeight: current!.height, displayScale: view.scale,
      displayOffset: { x: view.panX, y: view.panY }, placement: host.querySelector<HTMLElement>('.viewer-image-position')!.style.transform,
      wholeDisplay: { width: box.style.width, height: box.style.height }, regionActive: !!current!.regionDisplay,
      revision: current!.imageRevision, viewGeneration: vi.mocked(api.rawPreview).mock.calls.at(-1)![4]!.viewGeneration };
  };
  const pass = () => { report.stages[stage] = 'pass'; };
  const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(250); }); await flush(); };
  try {
    await render(asset); await flush();
    expect(current?.status).toBe('ready'); expect(current?.settings?.controls.length).toBeGreaterThan(0);
    expect(current?.url).toBeTruthy(); pass();
    const fit = { width: 1000, height: 750, nativeWidth: 4000, nativeHeight: 3000, geometryId: 'a'.repeat(64),
      dpr: 1, scale: .25, fit: true, panX: 0, panY: 0, interacting: false };
    act(() => current!.viewChanged(fit)); await settle();
    stage = 'wholeDraft';
    act(() => { current!.beginControls('light.exposure'); current!.changeControls({ 'light.exposure': 1 }); }); await settle();
    expect(api.setRawControls).toHaveBeenCalledOnce();
    expect(current?.quality).toBe('draft'); expect(current?.imageRevision).toBe(current?.settings?.revision);
    draw();
    const viewport = host.querySelector<HTMLElement>('.viewer-viewport')!;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 1000 });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 750 }); act(() => resize());
    const draft = snapshot(); report.geometry.draft = draft; pass();
    stage = 'wholeFull'; act(() => current!.flushControls('light.exposure')); await flush();
    expect(current?.quality).toBe('full'); draw();
    const full = snapshot(); report.geometry.full = full; pass();
    stage = 'geometryStability';
    const { bitmapWidth: _dw, bitmapHeight: _dh, ...draftGeometry } = draft;
    const { bitmapWidth: _fw, bitmapHeight: _fh, ...fullGeometry } = full;
    expect(fullGeometry).toEqual(draftGeometry); expect(full.bitmapWidth).not.toBe(draft.bitmapWidth); pass();
    stage = 'mutation'; expect(current?.settings?.values['light.exposure']).toBe(1);
    expect(current?.imageRevision).toBe(2); expect(current?.dirty).toBe(false); pass();
    stage = 'region'; act(() => current!.viewChanged({ ...fit, scale: 1, fit: false })); await settle();
    expect(vi.mocked(api.rawRegion).mock.calls.some(call => 'desiredLongEdge' in call[1])).toBe(true);
    expect(current?.regionDisplay?.after.metadata.documentRevision).toBe(2);
    expect(current?.regionDisplay?.after.metadata.geometryId).toBe(current?.frame?.geometryId);
    expect(current?.regionDisplay?.wholeAfter.url).toBe(current?.url); pass();
    stage = 'pan'; act(() => current!.viewChanged({ ...fit, scale: 1, fit: false, panX: 500 })); await settle();
    expect(current?.regionDisplay?.after.metadata.quality).toBe('full'); pass();
    stage = 'zoomOut'; act(() => current!.viewChanged(fit)); await settle();
    expect(current?.regionDisplay).toBeUndefined(); expect(current?.url).toBeTruthy(); pass();
    stage = 'beforeAfter'; const after = current!.url;
    await render(asset, true); await flush(); expect(current?.beforeStatus).toBe('ready'); expect(current?.beforeUrl).toBeTruthy();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[0].documentToken).toBe(current?.document?.documentToken);
    await render(asset, false); await flush(); expect(current?.url).toBe(after); pass();
    report.finalState = { revision: current!.imageRevision,
      viewGeneration: [...vi.mocked(api.rawPreview).mock.calls].reverse().find(call => call[3] === 'after')![4]!.viewGeneration, quality: current!.quality,
      geometryId: current!.frame!.geometryId, regionActive: !!current!.regionDisplay, ownerReleased: false };
    stage = 'close'; const delivery = current!.regionDelivery;
    await render(null); await flush(); expect(current).toBeNull(); expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    expect(delivery?.state.pending).toBeUndefined(); expect(delivery?.state.running).toBeUndefined(); pass();
    report.finalState = { ...(report.finalState as object), ownerReleased: false };
  } catch (cause) {
    report.stages[stage] = 'fail'; report.failure = { stage,
      code: stage === 'geometryStability' ? 'draft_full_geometry_changed' : 'viewer_transition_failed',
      expected: 'stage_completed', actual: 'assertion_or_operation_failed' };
    throw cause;
  } finally {
    act(() => viewer.unmount()); host.remove();
    console.log(`RAW_SMOKE_JSON:${JSON.stringify(report)}`);
  }
});

function enableBefore() {
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), beforeKey: 'b'.repeat(64) }));
  vi.mocked(api.rawPreview).mockImplementation(async (doc, _serial, _signal, kind = 'after') => ({
    blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null, kind,
    ...(kind === 'before' ? { key: doc.beforeKey! } : {}) }));
}

function enableAutomaticNative() {
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
    handle: '2'.repeat(32), generation: 1, documentToken: 'c'.repeat(32), revision: 1 }));
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), beforeKey: 'e'.repeat(64) }));
  createURL.mockImplementation((blob: Blob) => `blob:${blob.type}:${createURL.mock.calls.length}`);
  vi.stubGlobal('Image', class { src = ''; get naturalWidth() { return Number(/size-(\d+)x(\d+)/.exec(this.src)?.[1]); }
    get naturalHeight() { return Number(/size-(\d+)x(\d+)/.exec(this.src)?.[2]); } decode() { return Promise.resolve(); } removeAttribute() {} });
  const blob = (w: number, h: number) => new Blob(['bitmap'], { type: `application/x-size-${w}x${h}` });
  vi.mocked(api.rawPreview).mockImplementation(async (doc, _serial, _signal, kind = 'after', target) => {
    const width = target?.maxSide ?? 1024, height = width * 3/4;
    return { blob: blob(width, height), width, height, epoch: 1, sequence: 1, scopeData: null, kind, quality: target?.quality ?? 'full',
      key: kind === 'before' ? doc.beforeKey! : undefined,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, fullWidth: width, fullHeight: height, aspect: 4/3, window: null } };
  });
  vi.mocked(api.rawRegion).mockImplementation(async (_doc, target) => {
    if ('desiredLongEdge' in target) return { operation: 'plan', metadata: { ...target, kind: target.identity.kind,
      nativeWidth: 4000, nativeHeight: 3000, fullWidth: target.desiredLongEdge, fullHeight: target.desiredLongEdge * 3/4 } };
    return { operation: 'render', metadata: regionResponse(target), blob: blob(target.window.w, target.window.h) };
  });
}

it.each([false, true])('connects real Viewer density to automatic Draft/Full Region and pair=%s without waiting in save', async compare => {
  vi.useFakeTimers(); enableAutomaticNative();
  const asset = regionRequest().identity.assetId;
  await render(asset, compare); await flush();
  const fit = { width: 1000, height: 750, nativeWidth: 4000, nativeHeight: 3000, geometryId: 'a'.repeat(64),
    dpr: 1, scale: .25, fit: true, panX: 0, panY: 0, interacting: false };
  act(() => current!.viewChanged(fit)); await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(api.rawRegion).not.toHaveBeenCalled();
  act(() => current!.viewChanged({ ...fit, scale: 1, fit: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(current!.regionDisplay?.after.metadata.fullWidth).toBe(4000);
  expect(current!.regionDisplay?.wholeAfter.frame.fullWidth).toBe(2048);
  expect(!!current!.regionDisplay?.before).toBe(compare);
  act(() => current!.viewChanged({ ...fit, scale: 1, fit: false, panX: 500, interacting: true }));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(current!.regionDisplay?.after.metadata.quality).toBe('draft');
  act(() => current!.viewChanged({ ...fit, scale: 1, fit: false, panX: 500 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(current!.regionDisplay?.after.metadata.quality).toBe('full');
  if (compare) expect(current!.regionDisplay?.before?.metadata.viewGeneration).toBe(current!.regionDisplay?.after.metadata.viewGeneration);
  await render(null); await flush();
  expect(current).toBeNull();
  expect(new Set(revokeURL.mock.calls.map(([value]) => value)).size).toBe(createURL.mock.calls.length);
});

it.each(['unsupported', 'ownerFailed'])('retains automatic B1 Whole fallback for %s', async mode => {
  vi.useFakeTimers(); enableAutomaticNative();
  if (mode === 'unsupported') vi.mocked(api.rawRegionOwner).mockResolvedValue({ sourceId: 'b'.repeat(64), supported: false });
  else vi.mocked(api.rawRegionOwner).mockRejectedValue(new api.RawApiError('raw_request_failed', 502));
  await render(regionRequest().identity.assetId); await flush();
  act(() => current!.viewChanged({ width: 1000, height: 750, nativeWidth: 4000, nativeHeight: 3000, geometryId: 'a'.repeat(64), dpr: 1, scale: 1, fit: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(current?.status).toBe('ready'); expect(current?.url).toBeTruthy(); expect(current?.width).toBe(2048);
  expect(current?.regionDisplay).toBeUndefined(); expect(api.rawRegion).not.toHaveBeenCalled();
});

it.each(['photoSwitch', 'pagehide', 'unmount', 'saveDeparture'])('invalidates automatic Region at %s while Whole remains independently owned', async boundary => {
  vi.useFakeTimers(); enableAutomaticNative();
  await render(regionRequest().identity.assetId); await flush();
  act(() => current!.viewChanged({ width: 1000, height: 750, nativeWidth: 4000, nativeHeight: 3000, geometryId: 'a'.repeat(64), dpr: 1, scale: 1, fit: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(current!.regionDisplay).toBeDefined();
  const regionURL = current!.regionDisplay!.after.url;
  if (boundary === 'photoSwitch') await render('next-photo');
  else if (boundary === 'pagehide') await act(async () => window.dispatchEvent(new Event('pagehide')));
  else if (boundary === 'unmount') { act(() => root.unmount()); root = createRoot(document.createElement('div')); }
  else await act(async () => current!.prepareSave());
  await flush();
  expect(revokeURL.mock.calls.filter(([value]) => value === regionURL)).toHaveLength(1);
  if (boundary === 'saveDeparture') { expect(current!.url).toBeTruthy(); expect(current!.regionDisplay).toBeUndefined(); }
});

it('does not join a transmitted automatic image when saving a departure', async () => {
  vi.useFakeTimers(); enableAutomaticNative();
  const render = vi.mocked(api.rawRegion).getMockImplementation()!, pending = deferred<api.RawRegionResult>();
  let target: Parameters<typeof api.rawRegion>[1] | undefined;
  vi.mocked(api.rawRegion).mockImplementation(async (...args) => {
    if ('desiredLongEdge' in args[1]) return render(...args);
    target = args[1]; return pending.promise;
  });
  await act(async () => { root.render(<Harness id={regionRequest().identity.assetId} />); }); await flush();
  act(() => current!.viewChanged({ width: 1000, height: 750, nativeWidth: 4000, nativeHeight: 3000, geometryId: 'a'.repeat(64), dpr: 1, scale: 1, fit: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
  expect(target).toBeDefined(); expect(current!.regionDisplay).toBeUndefined();
  await act(async () => current!.prepareSave());
  expect(current!.url).toBeTruthy(); expect(current!.locked).toBe(true);
  await act(async () => pending.resolve({ operation: 'render', metadata: regionResponse(target as ReturnType<typeof regionRequest>), blob: new Blob(['late']) })); await flush();
  expect(current!.regionDisplay).toBeUndefined();
});

describe('RAW native Before cache', () => {
  it('adopts a larger same-revision Whole, pairs Before, and freezes size during a gesture', async () => {
    vi.useFakeTimers(); enableBefore();
    let width = 16, height = 12;
    vi.stubGlobal('Image', class { src = ''; get naturalWidth() { return width; } get naturalHeight() { return height; }
      decode() { return Promise.resolve(); } removeAttribute() {} });
    vi.mocked(api.rawPreview).mockImplementation(async (doc, _serial, _signal, kind = 'after', target) => {
      width = target!.maxSide; height = width * 3 / 4;
      return { blob: new Blob(['png']), width, height, epoch: 1, sequence: 1, scopeData: null, kind, quality: target!.quality,
        ...(kind === 'before' ? { key: doc.beforeKey! } : {}), frame: { geometryId: 'a'.repeat(64), nativeWidth: 3990,
          nativeHeight: 3000, fullWidth: width, fullHeight: height, aspect: 4 / 3, window: null } };
    });
    await render('a', true); await flush();
    const view = { width: 1600, height: 1200, nativeWidth: 3990, nativeHeight: 3000,
      dpr: 1, scale: .4, geometryId: 'a'.repeat(64), fit: true };
    act(() => current!.viewChanged(view));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
    expect(current).toMatchObject({ width: 1600, requestSide: 1600, imageRevision: 1, quality: 'full', beforeStatus: 'ready' });
    expect(current?.beforeUrl).toBeTruthy();
    expect(api.rawPreview).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.anything(), 'before', expect.objectContaining({ maxSide: 1600 }));
    const requests = vi.mocked(api.rawPreview).mock.calls.length, saves = vi.mocked(api.saveRawHistory).mock.calls.length;
    act(() => current!.viewChanged({ ...view, width: 1601 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
    expect(api.rawPreview).toHaveBeenCalledTimes(requests); expect(api.saveRawHistory).toHaveBeenCalledTimes(saves);
    act(() => { current!.beginControls('light.exposure'); current!.changeControls({ 'light.exposure': 1 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
    act(() => current!.viewChanged({ ...view, dpr: 2 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await flush();
    expect(current).toMatchObject({ requestSide: 1600, quality: 'draft' });
    act(() => current!.flushControls()); await flush();
    expect(current).toMatchObject({ requestSide: 2048, width: 2048, quality: 'full', dirty: false });
    expect(api.setRawControls).toHaveBeenCalledTimes(1);
  });

  it('rejects a superseded resolution result before decode', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    const gate = deferred<api.RawFrame>(); vi.mocked(api.rawPreview).mockReturnValueOnce(gate.promise);
    const view = { width: 1600, height: 1200, nativeWidth: 3990, nativeHeight: 3000,
      dpr: 1, scale: .4, geometryId: 'a'.repeat(64), fit: true };
    act(() => current!.viewChanged(view)); await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    act(() => current!.viewChanged({ ...view, dpr: 2 })); await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const decoded = createURL.mock.calls.length;
    await act(async () => gate.resolve({ blob: new Blob(['stale']), width: 16, height: 12, epoch: 1, sequence: 2 , scopeData: null})); await flush();
    expect(createURL).toHaveBeenCalledTimes(decoded + 1); // Only the latest target is decoded.
    expect(current?.requestSide).toBe(2048);
  });
  it.each([[10, 40], [10, 250], [300, 40]])('adopts monotonic ACK Drafts during continuous input (mutation %ims, render %ims)', async (mutationMs, renderMs) => {
    vi.useFakeTimers();
    const diagnostics = vi.spyOn(frontendLogger, 'add');
    await render('a'); await flush();
    const mutate = vi.mocked(api.setRawControls).getMockImplementation()!;
    vi.mocked(api.setRawControls).mockImplementation(async (...args) => {
      await new Promise(resolve => setTimeout(resolve, mutationMs));
      return mutate(...args);
    });
    vi.mocked(api.rawPreview).mockImplementation(async (_doc, _serial, _signal, _kind, target) => {
      await new Promise(resolve => setTimeout(resolve, renderMs));
      return { blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null, quality: target?.quality };
    });
    const adopted: number[] = [];
    for (let i = 0; i < 60; i++) {
      act(() => current!.changeControls({ 'light.exposure': i / 100 }));
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      if (current?.quality === 'draft' && adopted.at(-1) !== current.imageRevision) adopted.push(current.imageRevision!);
    }
    expect(adopted.length).toBeGreaterThanOrEqual(5);
    expect(adopted.every((revision, i) => i === 0 || revision > adopted[i - 1])).toBe(true);
    expect(current?.displayError).toBeUndefined();
    act(() => current!.flushControls());
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); }); await flush();
    expect(current?.quality).toBe('full'); expect(current?.imageRevision).toBe(current?.settings?.revision);
    expect(current?.settings?.values['light.exposure']).toBe(.59); expect(current?.dirty).toBe(false);
    const summary = diagnostics.mock.calls.find(([entry]) => entry.event === 'interaction.summary' && entry.context?.phase === 'fullDisplayed')?.[0].context;
    expect(summary).toMatchObject({ inputs: 60, fullDisplayMs: expect.any(Number), draftAdoptions: expect.any(Number) });
    expect(Number(summary?.draftAdoptions)).toBeGreaterThanOrEqual(5);
    diagnostics.mockRestore();
  });

  it('displays a Full fallback for an acknowledged edit during a gesture', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    vi.mocked(api.rawPreview).mockImplementation(async () => ({ blob: new Blob(['full']), width: 16, height: 12,
      epoch: 1, sequence: 2, scopeData: null, quality: 'full', frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000,
        nativeHeight: 3000, aspect: 4 / 3, fullWidth: 16, fullHeight: 12, window: null } }));
    act(() => { current!.beginControls('light.exposure'); current!.changeControls({ 'light.exposure': 1 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('draft');
    expect(current?.quality).toBe('full'); expect(current?.imageRevision).toBe(current?.settings?.revision);
    expect(current?.displayError).toBeUndefined();
  });

  it('cancels and rejects a running ACK Draft from the previous view', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    const gate = deferred<api.RawFrame>(); vi.mocked(api.rawPreview).mockReturnValueOnce(gate.promise);
    act(() => current!.changeControls({ 'light.exposure': 1 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
    const previous = current?.url;
    act(() => current!.viewChanged()); await flush();
    expect(api.cancelRawPreview).toHaveBeenCalledWith(expect.objectContaining({ revision: 2 }), 'after', 2);
    await act(async () => gate.resolve({ blob: new Blob(['old view']), width: 16, height: 12, epoch: 1, sequence: 2 , scopeData: null})); await flush();
    expect(createURL).toHaveBeenCalledTimes(2); expect(current?.url).not.toBe(previous);
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.viewGeneration).toBe(1);
    act(() => current!.flushControls()); await flush(); expect(current?.quality).toBe('full');
  });

  it('keeps a saved gesture successful when its final Full fails', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    act(() => current!.changeControls({ 'light.exposure': 1 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
    vi.mocked(api.rawPreview).mockRejectedValueOnce(new api.RawApiError('raw_render_failed'));
    act(() => current!.flushControls()); await flush();
    expect(current?.dirty).toBe(false); expect(current?.saveError).toBeUndefined();
    expect(current?.displayError).toBe('raw_render_failed'); expect(current?.quality).toBe('draft');
  });

  it('bounds stalled Draft courtesy, discards its old revision and still saves', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    const gate = deferred<void>(); decode = () => gate.promise;
    act(() => current!.changeControls({ 'light.exposure': 1 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
    act(() => current!.changeControls({ 'light.exposure': 2 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); }); await flush();
    expect(api.setRawControls).toHaveBeenCalledTimes(2);
    expect(current?.imageRevision).toBe(1); expect(current?.displayError).toBeUndefined();
    decode = async () => {}; await act(async () => gate.resolve()); await flush();
    expect(current?.imageRevision).toBe(3);
    act(() => current!.flushControls()); await flush();
    expect(current?.dirty).toBe(false); expect(current?.quality).toBe('full');
  });

  it('adopts an ACK Draft across new desired input, then resumes after an input pause', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    const gate = deferred<void>(); decode = () => gate.promise;
    act(() => current!.changeControls({ 'light.exposure': 1 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
    const revision = current!.settings!.revision;
    act(() => current!.changeControls({ 'light.exposure': 2 }));
    decode = async () => {}; await act(async () => gate.resolve()); await flush();
    expect(current?.quality).toBe('draft'); expect(current?.imageRevision).toBe(revision);
    expect(current?.desired?.['light.exposure']).toBe(2); expect(current?.settings?.values['light.exposure']).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); }); await flush();
    expect(current?.imageRevision).toBe(revision + 1);
    act(() => current!.changeControls({ 'light.exposure': 3 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); }); await flush();
    expect(current?.imageRevision).toBe(revision + 2);
    act(() => current!.flushControls()); await flush(); expect(current?.quality).toBe('full');
  });

  it('discards a delayed Full after an edit and drains the latest Draft before final Full', async () => {
    const gate = deferred<api.RawFrame>(); vi.mocked(api.rawPreview).mockReturnValueOnce(gate.promise);
    await render('a'); await flush();
    expect(current?.locked).toBe(false);
    act(() => { current!.beginControls('light.exposure'); current!.changeControls({ 'light.exposure': 1 }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 170)); }); await flush();
    expect(api.rawPreview).toHaveBeenCalledOnce();
    expect(api.cancelRawPreview).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'a' }), 'after', 1);
    await act(async () => gate.resolve({ blob: new Blob(['stale']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null})); await flush();
    expect(createURL).toHaveBeenCalledOnce();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('draft');
    act(() => current!.flushControls()); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('full');
    expect(api.setRawControls).toHaveBeenCalledOnce();
  });

  it('displays an independent Before with different geometry while keeping saving usable', async () => {
    enableBefore();
    const implementation = vi.mocked(api.rawPreview).getMockImplementation()!;
    vi.mocked(api.rawPreview).mockImplementation(async (...args) => ({ ...await implementation(...args),
      quality: args[4]?.quality ?? 'full', frame: { geometryId: (args[3] === 'before' ? 'b' : 'a').repeat(64),
        nativeWidth: 6000, nativeHeight: 4500, aspect: 4 / 3, fullWidth: 16, fullHeight: 12, window: null } }));
    await render('a', true); await flush();
    expect(current?.beforeUrl).toBeTruthy(); expect(current?.beforeStatus).toBe('ready');
    expect(current?.frame?.nativeWidth).toBe(6000); expect(current?.width).toBe(16);
    await act(async () => current!.prepareSave());
    expect(current?.saveError).toBeUndefined();
  });
  it.each([false, true])('cleans up rejected curve updates and reopens durable state when cancel is unknown: %s', async unknown => {
    await render('a'); await flush();
    vi.mocked(api.discardRawWorkspace).mockResolvedValue();
    if (unknown) vi.mocked(api.cancelRawCurveInteraction).mockRejectedValueOnce(new api.RawApiError('raw_session_desynchronized'));
    const preview = vi.mocked(api.rawPreview).getMockImplementation()!;
    vi.mocked(api.rawPreview).mockImplementation(async (...args) => {
      if (args[5]) throw new api.RawApiError(unknown ? 'raw_connection_failed' : 'raw_invalid_request');
      return preview(...args);
    });
    act(() => current!.beginCurveInteraction('master')); await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }]));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); }); await flush();
    expect(api.cancelRawCurveInteraction).toHaveBeenCalledOnce();
    expect(api.discardRawWorkspace).toHaveBeenCalledTimes(unknown ? 1 : 0);
    expect(current!.locked).toBe(false);
    expect(vi.mocked(api.saveRawHistory).mock.calls.some(([request]) => request.action === 'operate')).toBe(false);
  });

  it('fails RAW departure while a rejected curve update is still awaiting Native cancel', async () => {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), sourceWidth: 16, sourceHeight: 12 }));
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 16, nativeHeight: 12, aspect: 4/3,
        fullWidth: 16, fullHeight: 12, window: null } });
    vi.mocked(api.updateRawTargetedCurve).mockRejectedValueOnce(new api.RawApiError('raw_session_edit_limit'));
    await render('a'); await flush();
    let finishCancel!: () => void;
    vi.mocked(api.cancelRawCurveInteraction).mockReturnValueOnce(new Promise<void>(resolve => { finishCancel = resolve; }));
    const initialHistoryWrites = vi.mocked(api.saveRawHistory).mock.calls.length;

    act(() => current!.toggleTargetedCurve()); await flush();
    act(() => { expect(current!.beginTargetedCurve({ x: .5, y: .5 })).toBe(true); });
    act(() => current!.updateTargetedCurve([1]));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); await flush(); });
    expect(api.updateRawTargetedCurve).toHaveBeenCalledOnce();
    expect(api.cancelRawCurveInteraction).toHaveBeenCalledOnce();

    await expect(current!.prepareSave()).rejects.toMatchObject({ code: 'raw_save_unconfirmed' });
    expect(vi.mocked(api.saveRawHistory).mock.calls).toHaveLength(initialHistoryWrites);
    expect(api.discardRawWorkspace).not.toHaveBeenCalled();

    await act(async () => { finishCancel(); await flush(); });
    act(() => current!.resumeEditing());
    expect(current!.locked).toBe(false);
  });

  it('caps only curve-interaction Draft requests at 512px and restores Full after Pointer Up', async () => {
    await render('a'); await flush();
    act(() => current!.viewChanged({ width: 1600, height: 1200, dpr: 2, scale: 1,
      nativeWidth: 6000, nativeHeight: 4000, geometryId: 'a'.repeat(64), fit: true }));
    await new Promise(resolve => setTimeout(resolve, 200)); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.maxSide).toBe(2048);
    const before = vi.mocked(api.rawPreview).mock.calls.length;
    act(() => current!.beginCurveInteraction('master'));
    await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }]));
    await new Promise(resolve => setTimeout(resolve, 70)); await flush();
    const curveCall = vi.mocked(api.rawPreview).mock.calls.slice(before).find(call => call[5]);
    expect(curveCall?.[4]).toMatchObject({ quality: 'draft', maxSide: 512 });
    act(() => current!.finishCurveInteraction('master', [{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }], true));
    await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).toMatchObject({ quality: 'full', maxSide: 2048 });
  });

  it('keeps a smaller adaptive side for curve Draft when the viewport needs less than 512px', async () => {
    await render('a'); await flush();
    act(() => current!.viewChanged({ width: 300, height: 225, dpr: 1, scale: 1,
      nativeWidth: 6000, nativeHeight: 4000, geometryId: 'a'.repeat(64), fit: true }));
    await new Promise(resolve => setTimeout(resolve, 200)); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.maxSide).toBe(320);
    const before = vi.mocked(api.rawPreview).mock.calls.length;
    act(() => current!.beginCurveInteraction('red'));
    await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }]));
    await new Promise(resolve => setTimeout(resolve, 70)); await flush();
    const curveCall = vi.mocked(api.rawPreview).mock.calls.slice(before).find(call => call[5]);
    expect(curveCall?.[4]).toMatchObject({ quality: 'draft', maxSide: 320 });
    act(() => current!.cancelCurveInteraction()); await flush();
    expect(api.cancelRawCurveInteraction).toHaveBeenCalledOnce();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('full');
  });
  it('publishes a completed curve Draft while newer pointer input is pending', async () => {
    const initialHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const draftHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    initialHistogram.r[12] = 3; draftHistogram.r[87] = 9;
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['base']), width: 16, height: 12, epoch: 1, sequence: 1,
      scopeData: previewScopes(initialHistogram, 12) });
    await render('a'); await flush();
    expect(current?.scopeData?.histogram?.r[12]).toBe(3);
    const first = deferred<api.RawFrame>();
    const before = vi.mocked(api.rawPreview).mock.calls.length;
    vi.mocked(api.rawPreview).mockReturnValueOnce(first.promise);
    act(() => current!.beginCurveInteraction('master'));
    await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .4, y: .6 }, { x: 1, y: 1 }]));
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    expect(api.rawPreview).toHaveBeenCalledTimes(before + 1);
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .6, y: .8 }, { x: 1, y: 1 }]));
    const previousUrl = current?.url;
    await act(async () => { first.resolve({ blob: new Blob(['draft-a']), width: 16, height: 12, epoch: 1, sequence: 1,
      quality: 'draft', scopeData: previewScopes(draftHistogram, 87) }); await flush(); });
    expect(current?.url).not.toBe(previousUrl);
    expect(current?.scopeData?.histogram?.r[87]).toBe(9);
    expect(current?.scopeData?.waveform[87]).toBe(87);
    expect(current?.scopeData?.vectorscope[87]).toBe(8_700_007);
    const replayed = deferred<api.RawFrame>();
    vi.mocked(api.rawPreview).mockReturnValueOnce(replayed.promise);
    act(() => current!.cancelCurveInteraction()); await flush();
    expect(current?.scopeData?.histogram?.r[12]).toBe(3);
    expect(current?.scopeData?.waveform[12]).toBe(12);
    expect(current?.scopeData?.vectorscope[12]).toBe(1_200_007);
    await act(async () => { replayed.resolve({ blob: new Blob(['replayed']), width: 16, height: 12, epoch: 1, sequence: 4,
      scopeData: previewScopes(draftHistogram, 87) }); await flush(); });
    expect(current?.scopeData?.histogram?.r[87]).toBe(9);
    expect(current?.scopeData?.waveform[87]).toBe(87);
    expect(current?.scopeData?.vectorscope[87]).toBe(8_700_007);
  });
  it('clears an interaction Scope when the restored baseline has none', async () => {
    const draftHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    draftHistogram.r[77] = 7;
    vi.mocked(api.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target, interaction) => ({
      blob: new Blob(['preview']), width: 16, height: 12, epoch: 1, sequence, kind,
      quality: target?.quality ?? (interaction ? 'draft' : 'full'),
      scopeData: interaction ? previewScopes(draftHistogram, 77) : null,
    }));
    await render('empty-scope-baseline'); await flush();
    expect(current?.scopeData).toBeUndefined();
    act(() => current!.beginCurveInteraction('master')); await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }]));
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    expect(current?.scopeData?.histogram.r[77]).toBe(7);
    expect(current?.scopeData?.waveform[77]).toBe(77);
    act(() => current!.cancelCurveInteraction()); await flush();
    expect(current?.scopeData).toBeUndefined();
  });
  it('restores the baseline Scope when its crop-edit image has no Whole Surface', async () => {
    const baseHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const draftHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    baseHistogram.r[15] = 2; draftHistogram.r[69] = 6;
    const crop: api.RawCrop = { geometry: { rect: { x0: .2, y0: .2, x1: .8, y1: .8 }, angle: 0 },
      aspect: null, flip_h: false, flip_v: false };
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), crop, orientation: 'Normal' }));
    vi.mocked(api.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target, interaction) => ({
      blob: new Blob(['preview']), width: 16, height: 12, epoch: 1, sequence, kind, quality: target?.quality ?? 'full',
      scopeData: interaction ? previewScopes(draftHistogram, 69)
        : target?.mode === 'crop-edit' ? null : previewScopes(baseHistogram, 15),
      frame: { geometryId: target?.mode === 'crop-edit' ? 'e'.repeat(64) : 'a'.repeat(64),
        nativeWidth: 4000, nativeHeight: 3000, aspect: 4 / 3, fullWidth: 16, fullHeight: 12, window: null },
      ...(target?.mode === 'crop-edit' ? { cropDisplay: { canonicalGeometry: { crop, orientation: 'Normal' as const },
        settingsFingerprint: 'a'.repeat(64), bitmapSpace: 'oriented-warped-unstraightened-flipped' as const } } : {}),
    }));
    await render('crop-baseline-scope'); await flush();
    expect(current?.scopeData?.histogram.r[15]).toBe(2);
    await act(async () => { await current!.crop.setMode(true); await flush(); });
    expect(current?.scopeData?.histogram.r[15]).toBe(2);
    act(() => current!.beginCurveInteraction('master')); await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }]));
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    expect(current?.scopeData?.histogram.r[69]).toBe(6);
    act(() => current!.cancelCurveInteraction()); await flush();
    expect(current?.scopeData?.histogram.r[15]).toBe(2);
    expect(current?.scopeData?.waveform[15]).toBe(15);
  });
  it('keeps a newer curve Draft when an older decoded image finishes later', async () => {
    await render('a'); await flush();
    const first = deferred<api.RawFrame>(), decodeA = deferred<void>(), decodeB = deferred<void>();
    vi.mocked(api.rawPreview).mockReturnValueOnce(first.promise);
    let decodeCount = 0;
    decode = () => ++decodeCount === 1 ? decodeA.promise : decodeB.promise;
    act(() => current!.beginCurveInteraction('green')); await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .4, y: .6 }, { x: 1, y: 1 }]));
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .6, y: .8 }, { x: 1, y: 1 }]));
    await act(async () => { first.resolve({ blob: new Blob(['draft-a']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null, quality: 'draft' }); await flush(); });
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    expect(api.rawPreview).toHaveBeenCalledTimes(3);
    const beforeNewDecode = current?.url;
    await act(async () => { decodeB.resolve(); await flush(); });
    const newerUrl = current?.url;
    expect(newerUrl).not.toBe(beforeNewDecode);
    await act(async () => { decodeA.resolve(); await flush(); });
    expect(current?.url).toBe(newerUrl);
    act(() => current!.cancelCurveInteraction()); await flush();
  });
  it.each(['light.exposure', 'detail.sharpenAmount', 'detail.sharpenMasking', 'detail.nrLuminance', 'detail.nrDetail',
    'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness'] as const)('requests Draft on acknowledged %s interaction and Full on end without another mutation', async control => {
    await render('a'); await flush();
    act(() => { current!.beginControls(control); current!.changeControls({ [control]: 1 }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 170)); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('draft');
    const revision = current!.settings!.revision;
    act(() => current!.flushControls(control)); await flush();
    const calls = vi.mocked(api.rawPreview).mock.calls;
    expect(calls.at(-1)?.[4]?.quality).toBe('full');
    expect(calls.at(-1)?.[0].revision).toBe(revision);
    expect(calls.at(-1)?.[1]).toBeGreaterThan(calls.at(-2)![1]);
    expect(api.setRawControls).toHaveBeenCalledOnce();
  });

  it('finishes saving while Draft decode is stalled and rejects its late publication', async () => {
    await render('a'); await flush();
    const gate = deferred<void>(); decode = () => gate.promise;
    act(() => { current!.beginControls('light.exposure'); current!.changeControls({ 'light.exposure': 1 }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 170)); }); await flush();
    const previous = current!.url;
    act(() => current!.flushControls()); await flush();
    await act(async () => { await current!.prepareSave(); });
    expect(current?.dirty).toBe(false); expect(current?.saveError).toBeUndefined();
    decode = async () => {};
    await act(async () => gate.resolve()); await flush();
    expect(current?.url).toBe(previous);
    act(() => current!.resumeEditing());
    act(() => current!.viewChanged()); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('full');
    expect(current?.url).not.toBe(previous);
  });
  it('loads lazily, reuses across edits and toggles, and releases on document change', async () => {
    enableBefore();
    await render('a'); await flush();
    expect(api.rawPreview).toHaveBeenCalledTimes(1);
    const saves = vi.mocked(api.saveRawHistory).mock.calls.length;
    await render('a', true); await flush();
    const before = current?.beforeUrl;
    expect(before).toBeTruthy(); expect(current?.beforeStatus).toBe('ready');
    expect(api.rawPreview).toHaveBeenCalledTimes(2);
    expect(api.saveRawHistory).toHaveBeenCalledTimes(saves);
    expect(current?.dirty).toBe(false);
    await render('a', false); await render('a', true); await flush();
    expect(api.rawPreview).toHaveBeenCalledTimes(2);
    act(() => { current!.changeControls({ 'light.exposure': 1 }); current!.flushControls(); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.filter(call => call[3] === 'before')).toHaveLength(1);
    expect(current?.beforeUrl).toBe(before);
    await render('b', false); await flush();
    expect(current?.beforeUrl).toBeUndefined();
    await render('b', true); await flush();
    expect(revokeURL).toHaveBeenCalledWith(before);
    expect(vi.mocked(api.rawPreview).mock.calls.filter(call => call[3] === 'before')).toHaveLength(2);
  });
  it('selects Before Scope only when its matching Preview is ready, then restores After Scope', async () => {
    const afterHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const beforeHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    afterHistogram.r[30] = 3; beforeHistogram.r[90] = 9;
    const pendingBefore = deferred<api.RawFrame>();
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), beforeKey: 'b'.repeat(64) }));
    vi.mocked(api.rawPreview).mockImplementation(async (doc, _serial, _signal, kind = 'after') => kind === 'before'
      ? pendingBefore.promise
      : { blob: new Blob(['after']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: previewScopes(afterHistogram, 30),
        frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4 / 3, fullWidth: 16, fullHeight: 12, window: null } });
    await render('scope-sync'); await flush();
    expect(current?.scopeData?.histogram.r[30]).toBe(3);
    expect(current?.scopeData?.waveform[30]).toBe(30);
    expect(current?.scopeData?.vectorscope[30]).toBe(3_000_007);
    await render('scope-sync', true); await flush();
    expect(current?.beforeStatus).toBe('loading');
    expect(current?.scopeData).toBeUndefined();
    await act(async () => { pendingBefore.resolve({ blob: new Blob(['before']), width: 16, height: 12, epoch: 1, sequence: 2,
      kind: 'before', key: 'b'.repeat(64), scopeData: previewScopes(beforeHistogram, 90),
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4 / 3, fullWidth: 16, fullHeight: 12, window: null } }); await flush(); });
    expect(current?.scopeData?.histogram.r[90]).toBe(9);
    expect(current?.scopeData?.waveform[90]).toBe(90);
    expect(current?.scopeData?.vectorscope[90]).toBe(9_000_007);
    act(() => current!.changeControls({ 'light.exposure': 0.5 }));
    expect(current?.beforeStatus).toBe('ready');
    expect(current?.beforeUrl).toBeUndefined();
    expect(current?.scopeData).toBeUndefined();
    act(() => current!.flushControls()); await flush();
    expect(current?.beforeUrl).toBeTruthy();
    expect(current?.scopeData?.histogram.r[90]).toBe(9);
    expect(current?.scopeData?.waveform[90]).toBe(90);
    await render('scope-sync', false); await flush();
    expect(current?.scopeData?.histogram.r[30]).toBe(3);
    expect(current?.scopeData?.waveform[30]).toBe(30);
    expect(current?.scopeData?.vectorscope[30]).toBe(3_000_007);
  });

  it('keeps the Workspace across Asset effects and releases it on hook unmount', async () => {
    let created = 0;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `owner-${++created}`);
    await render('a'); await flush();
    await render('b'); await flush();

    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenLastCalledWith('owner-1', 'b');
    expect(current?.document?.workspaceId).toBe('owner-1');

    await act(async () => root.unmount()); await flush();
    expect(vi.mocked(api.releaseRawWorkspace).mock.calls.map(([workspaceId]) => workspaceId))
      .toEqual(['owner-1']);
  });

  it('closes the confirmed Document before opening the next Asset in the same Workspace', async () => {
    await render('a'); await flush();
    const previous = current!.document!;
    await render('b'); await flush();

    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    const closed = vi.mocked(api.closeRawDocument).mock.calls[0]![0];
    expect(closed).toMatchObject({ workspaceId: previous.workspaceId, handle: previous.handle,
      generation: previous.generation, documentToken: previous.documentToken, revision: previous.revision });
    expect(api.openRawDocument).toHaveBeenNthCalledWith(2, previous.workspaceId, 'b');
    expect(vi.mocked(api.closeRawDocument).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.openRawDocument).mock.invocationCallOrder[1]);
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });

  it('does not open the successor when Document Close fails', async () => {
    vi.mocked(api.closeRawDocument).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
    await render('a'); await flush();
    await render('b'); await flush();

    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    expect(api.abortRawWorkspaceRequests).not.toHaveBeenCalled();
    expect(current).toMatchObject({ assetId: 'b', status: 'error' });
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });

  it('retries an uncertain Close with the same identity before opening the latest Asset', async () => {
    vi.mocked(api.closeRawDocument).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
    await render('a'); await flush();
    await render('b'); await flush();
    const identity = vi.mocked(api.closeRawDocument).mock.calls[0]![0];
    await render('c'); await flush();

    expect(api.closeRawDocument).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.closeRawDocument).mock.calls.map(([doc]) => doc)).toEqual([identity, identity]);
    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenLastCalledWith(identity.workspaceId, 'c');
    expect(api.openRawDocument).not.toHaveBeenCalledWith(identity.workspaceId, 'b');
  });

  it('replaces a Workspace confirmed empty after Native-loss Close before opening the successor', async () => {
    let created = 0, oldWorkspaceOpen = 0;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `workspace-${++created}`);
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
      if (workspaceId === 'workspace-1' && assetId === 'b' && oldWorkspaceOpen++ === 0)
        throw new api.RawApiError('raw_workspace_conflict', 409);
      return { workspaceId, assetId, handle: assetId, generation: workspaceId === 'workspace-1' ? 1 : 2,
        documentToken: assetId, revision: 1, sourceWidth: 4000, sourceHeight: 3000 };
    });
    vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => {
      if (id === 'workspace-1') throw new api.RawApiError('raw_workspace_conflict', 409);
    });
    vi.mocked(api.rawWorkspaceEmpty).mockImplementation(async id => id === 'workspace-1');

    await render('a'); await flush();
    await render('b'); await flush();

    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).toHaveBeenCalledWith('workspace-1');
    expect(api.rawWorkspaceEmpty).toHaveBeenCalledWith('workspace-1');
    expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
    expect(api.openRawDocument).toHaveBeenCalledWith('workspace-2', 'b');
    expect(current).toMatchObject({ assetId: 'b', status: 'ready', document: { generation: 2 } });
  });

  it('retains a closed Workspace across a temporary missing Asset and releases it on hook unmount', async () => {
    await render('a'); await flush();
    await render(null); await flush();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();

    await render('b'); await flush();
    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenLastCalledWith('workspace', 'b');
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();

    await act(async () => root.unmount()); await flush();
    expect(api.releaseRawWorkspace).toHaveBeenCalledWith('workspace');
  });

  it('releases a retained closed Workspace on pagehide while no Asset effect is active', async () => {
    await render('a'); await flush();
    await render(null); await flush();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();

    await act(async () => window.dispatchEvent(new Event('pagehide'))); await flush();
    expect(api.releaseRawWorkspace).toHaveBeenCalledWith('workspace');
  });

  it('keeps After editing usable when Before fails or decoded dimensions do not match', async () => {
    enableBefore(); await render('a'); await flush();
    const after = current?.url;
    vi.mocked(api.rawPreview).mockRejectedValueOnce(new api.RawApiError('raw_before_unsupported'));
    await render('a', true); await flush();
    expect(current?.beforeStatus).toBe('error'); expect(current?.url).toBe(after);
    expect(current?.editError).toBeUndefined(); expect(current?.locked).toBe(false);
    act(() => { current!.changeControls({ 'light.exposure': 1 }); current!.flushControls(); }); await flush();
    expect(current?.settings?.values['light.exposure']).toBe(1); expect(current?.dirty).toBe(false);
    vi.mocked(api.rawPreview).mockResolvedValueOnce({ blob: new Blob(), width: 17, height: 12,
      epoch: 1, sequence: 1, scopeData: null, kind: 'before', key: 'b'.repeat(64) });
    act(() => current?.retryBefore()); await flush();
    expect(current?.beforeStatus).toBe('error'); expect(current?.beforeUrl).toBeUndefined();
  });

  it('discards a Before result decoded after its document was replaced', async () => {
    enableBefore(); await render('a'); await flush();
    const pending = deferred<void>(); decode = () => pending.promise;
    await render('a', true); await flush();
    const candidate = `blob:raw-${createURL.mock.calls.length}`;
    decode = async () => {};
    await render('b'); await flush();
    await act(async () => pending.resolve()); await flush();
    expect(current?.assetId).toBe('b'); expect(current?.beforeUrl).toBeUndefined();
    expect(revokeURL).toHaveBeenCalledWith(candidate);
  });
  it('does not restore the first A Before decode after A to B to A', async () => {
    enableBefore();
    let openCount = 0;
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
      handle: `handle-${++openCount}`, generation: 1, documentToken: String(openCount).padStart(32, '0'), revision: 1 }));
    await render('a'); await flush();
    const oldDecode = deferred<void>(); decode = () => oldDecode.promise;
    await render('a', true); await flush();
    const oldCandidate = `blob:raw-${createURL.mock.calls.length}`;
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[3]).toBe('before');

    decode = async () => {};
    await render('b', true); await flush();
    await render('a', true); await flush();
    const newBeforeUrl = current!.beforeUrl;
    expect(newBeforeUrl).toBeDefined(); expect(newBeforeUrl).not.toBe(oldCandidate);
    await act(async () => oldDecode.resolve()); await flush();
    expect(current?.beforeUrl).toBe(newBeforeUrl);
    expect(revokeURL).toHaveBeenCalledWith(oldCandidate);
  });
  it('rejects the first A Before response after A to B to A', async () => {
    enableBefore();
    let openCount = 0;
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
      handle: `handle-${++openCount}`, generation: 1, documentToken: String(openCount).padStart(32, '0'), revision: 1 }));
    await render('a'); await flush();
    const firstA = current!.document!, pendingBefore = deferred<api.RawFrame>();
    const normalPreview = vi.mocked(api.rawPreview).getMockImplementation()!;
    vi.mocked(api.rawPreview).mockImplementation((doc, serial, signal, kind = 'after', target, ...rest) =>
      kind === 'before' && doc.documentToken === firstA.documentToken ? pendingBefore.promise
        : normalPreview(doc, serial, signal, kind, target, ...rest));
    await render('a', true); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[3]).toBe('before');

    await render('b', true); await flush();
    await render('a', true); await flush();
    const newBeforeUrl = current!.beforeUrl;
    const urlCount = createURL.mock.calls.length;
    expect(newBeforeUrl).toBeDefined();
    await act(async () => pendingBefore.resolve({ blob: new Blob(['old-before']), width: 16, height: 12,
      epoch: 1, sequence: 99, scopeData: null, kind: 'before', key: firstA.beforeKey ?? undefined }));
    await flush();
    expect(current?.beforeUrl).toBe(newBeforeUrl);
    expect(createURL.mock.calls).toHaveLength(urlCount);
  });
});
describe('RAW document lifetime', () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  const pointFrame = { blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } };
  async function beginPointColor() {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockResolvedValue(pointFrame);
    await render('a'); await flush();
    act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
    await flush();
  }

  it('keeps the curve Draft target plain while Whole Preview shows a Point Color range', async () => {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockResolvedValue(pointFrame);
    await render('a'); await flush();
    act(() => current!.setPointColorRangeIndex(0)); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.pointColorRangeIndex).toBe(0);
    act(() => current!.beginCurveInteraction('master')); await flush();
    act(() => current!.updateCurveInteraction([{ x: 0, y: 0 }, { x: .5, y: .7 }, { x: 1, y: 1 }]));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); });
    const curveCall = vi.mocked(api.rawPreview).mock.calls.find(call => call[5]);
    expect(curveCall?.[4]).toMatchObject({ quality: 'draft' });
    expect(curveCall?.[4]).not.toHaveProperty('pointColorRangeIndex');
    act(() => current!.cancelCurveInteraction()); await flush();
  });

  it('drops a late sharpen overlay and restores the paused Point Color preview', async () => {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockResolvedValue(pointFrame);
    await render('a'); await flush();
    act(() => current!.setPointColorRangeIndex(0)); await flush();
    const overlay = deferred<api.RawFrame>();
    vi.mocked(api.rawPreview).mockReturnValueOnce(overlay.promise);
    vi.mocked(api.cancelRawPreview).mockClear();
    act(() => current!.setSharpenPreview('detail')); await flush();
    const overlaySerial = vi.mocked(api.rawPreview).mock.calls.at(-1)![1];
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).toMatchObject({ quality: 'full', sharpenPreview: 'detail' });
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).not.toHaveProperty('pointColorRangeIndex');
    vi.mocked(api.cancelRawPreview).mockClear();
    act(() => current!.setSharpenPreview(null));
    expect(vi.mocked(api.cancelRawPreview).mock.calls.filter(call => call[2] === overlaySerial)).toHaveLength(1);
    act(() => current!.flushControls()); await flush();
    expect(vi.mocked(api.cancelRawPreview).mock.calls.filter(call => call[2] === overlaySerial)).toHaveLength(1);
    expect(current!.url).toBeUndefined();
    await act(async () => overlay.resolve({ ...pointFrame, blob: new Blob(['late-overlay']) })); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).toMatchObject({ pointColorRangeIndex: 0 });
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.quality).toBe('full');
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).not.toHaveProperty('sharpenPreview');
    expect(current!.url).toMatch(/^blob:raw-/);
    expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([request]) => request.action !== 'initialize')).toHaveLength(0);
  });

  it('adopts a plain Point Color Draft while Show Range is paused for Before', async () => {
    await beginPointColor();
    const previous = current!.url;
    act(() => current!.setPointColorRangeIndex(0));
    await render('a', true);
    vi.mocked(api.rawPreview).mockResolvedValueOnce({ ...pointFrame, quality: 'draft', interactionSequence: 1 });
    act(() => current!.updatePointColorInteraction(38));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); });
    await flush();
    expect(vi.mocked(api.updateRawPointColorInteraction).mock.calls[0]?.[3].pointColorRangeIndex).toBeUndefined();
    expect(current!.quality).toBe('draft');
    expect(current!.url).not.toBe(previous);
    await act(async () => { current!.cancelPointColorInteraction(); });
    await flush();
  });

  it('updates the Histogram from a normal Point Color dedicated Draft', async () => {
    const draftHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    draftHistogram.r[134] = 17;
    await beginPointColor();
    vi.mocked(api.rawPreview).mockResolvedValueOnce({ ...pointFrame, quality: 'draft', interactionSequence: 1,
      scopeData: previewScopes(draftHistogram, 134) });
    act(() => current!.updatePointColorInteraction(38));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).not.toHaveProperty('pointColorRangeIndex');
    expect(current!.scopeData?.histogram?.r[134]).toBe(17);
    expect(current!.scopeData?.waveform[134]).toBe(134);
    await act(async () => { current!.cancelPointColorInteraction(); }); await flush();
  });

  it('keeps the latest ordinary Scope after Point Color range Resume and restores its baseline on Cancel', async () => {
    const scopeA = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const scopeB = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    scopeA.r[18] = 4; scopeB.g[73] = 7;
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockImplementation(async (_doc, sequence, _signal, kind = 'after', target, _curve, _targeted, _mixer, interaction) => ({
      ...pointFrame, sequence, kind, quality: target?.quality ?? 'full', interactionSequence: interaction?.sequence,
      scopeData: target?.pointColorRangeIndex !== undefined ? null
        : interaction ? previewScopes(scopeB, 73) : previewScopes(scopeA, 18),
    }));
    await render('a'); await flush();
    expect(current?.scopeData?.histogram?.r[18]).toBe(4);
    expect(current?.scopeData?.waveform[18]).toBe(18);
    act(() => current!.setPointColorRangeIndex(0)); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.pointColorRangeIndex).toBe(0);
    expect(current?.scopeData?.histogram?.r[18]).toBe(4);
    expect(current?.scopeData?.waveform[18]).toBe(18);
    act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); }); await flush();
    act(() => current!.updatePointColorInteraction(8));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.pointColorRangeIndex).toBe(0);
    expect(current?.scopeData?.histogram?.r[18]).toBe(4);
    expect(current?.scopeData?.waveform[18]).toBe(18);
    act(() => current!.setPointColorRangeIndex(null)); await flush();
    act(() => current!.updatePointColorInteraction(16));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]).not.toHaveProperty('pointColorRangeIndex');
    expect(current?.scopeData?.histogram?.g[73]).toBe(7);
    expect(current?.scopeData?.waveform[73]).toBe(73);
    expect(current?.scopeData?.vectorscope[73]).toBe(7_300_007);
    act(() => current!.setPointColorRangeIndex(0)); await flush();
    act(() => current!.updatePointColorInteraction(24));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); }); await flush();
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.pointColorRangeIndex).toBe(0);
    expect(current?.scopeData?.histogram?.g[73]).toBe(7);
    expect(current?.scopeData?.waveform[73]).toBe(73);

    const replayed = deferred<api.RawFrame>();
    const requestsBeforeCancel = vi.mocked(api.rawPreview).mock.calls.length;
    vi.mocked(api.rawPreview).mockReturnValueOnce(replayed.promise);
    await act(async () => { current!.cancelPointColorInteraction(); await flush(); });
    expect(vi.mocked(api.rawPreview).mock.calls).toHaveLength(requestsBeforeCancel + 1);
    expect(vi.mocked(api.rawPreview).mock.results[requestsBeforeCancel]?.value).toBe(replayed.promise);
    expect(current?.scopeData?.histogram?.r[18]).toBe(4);
    expect(current?.scopeData?.waveform[18]).toBe(18);
    await act(async () => { replayed.resolve({ ...pointFrame, scopeData: previewScopes(scopeB, 73) }); await flush(); });
  });

  it('keeps the adopted Scope aligned through a sharpen Whole Preview and refreshes it on ordinary return', async () => {
    const scopeA = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const scopeB = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    scopeA.r[21] = 4; scopeB.r[82] = 8;
    let ordinarySequence = 0;
    vi.mocked(api.rawPreview).mockImplementation(async (doc, sequence, _signal, kind = 'after', target) => ({
      blob: new Blob(['preview']), width: 16, height: 12, epoch: 1, sequence, kind,
      scopeData: doc.assetId === 'different-photo' || target?.sharpenPreview ? null : previewScopes(ordinarySequence++ === 0 ? scopeA : scopeB,
        ordinarySequence === 1 ? 21 : 82),
      quality: target?.quality ?? 'full',
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4 / 3,
        fullWidth: 16, fullHeight: 12, window: null },
    }));
    await render('scope-sharpen'); await flush();
    expect(current?.scopeData?.histogram.r[21]).toBe(4);
    const pendingAck = deferred<api.RawSettings>();
    vi.mocked(api.setRawControls).mockReturnValueOnce(pendingAck.promise);
    act(() => { current!.changeControls({ 'light.contrast': 12 }); current!.flushControls(); });
    await flush();
    expect(current?.pending).toBe(true);
    act(() => current!.setSharpenPreview('detail')); await flush();
    const beforeAckPreviewCount = vi.mocked(api.rawPreview).mock.calls.length;
    const doc = current!.document!;
    const acknowledged = rawSettings(doc);
    pendingAck.resolve({ ...acknowledged, revision: doc.revision + 1, settingsFingerprint: '2'.repeat(64),
      values: { ...acknowledged.values, 'light.contrast': 12 } });
    await flush();
    expect(vi.mocked(api.rawPreview).mock.calls).toHaveLength(beforeAckPreviewCount + 1);
    expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.sharpenPreview).toBe('detail');
    expect(current?.scopeData?.histogram.r[21]).toBe(4);
    expect(current?.scopeData?.waveform[21]).toBe(21);
    expect(current?.scopeData?.vectorscope[21]).toBe(2_100_007);
    act(() => current!.setSharpenPreview(null)); await flush();
    expect(current?.scopeData?.histogram.r[82]).toBe(8);
    expect(current?.scopeData?.waveform[82]).toBe(82);
    expect(current?.scopeData?.vectorscope[82]).toBe(8_200_007);
    await render('different-photo'); await flush();
    expect(current?.scopeData).toBeUndefined();
  });

  it('discards an acknowledged Point Color draft through the common Workspace endpoint', async () => {
    await beginPointColor();
    await act(async () => { await current!.discardChanges(); });
    expect(api.cancelRawPointColorInteraction).not.toHaveBeenCalled();
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    expect(api.discardRawWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace' });
    expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([request]) => request.action === 'commit')).toHaveLength(0);
  });

  it('discards an open Mixer interaction without Native Cancel or History confirmation', async () => {
    vi.useFakeTimers();
    vi.mocked(api.rawPreview).mockResolvedValue(pointFrame);
    await render('mixer-explicit-discard'); await flush();
    expect({ status: current?.status, locked: current?.locked, color: current?.settings?.sections.color,
      frame: !!current?.frame, imageRevision: current?.imageRevision, revision: current?.document?.revision,
      source: [current?.document?.sourceWidth, current?.document?.sourceHeight] }).toEqual({ status: 'ready', locked: false,
      color: true, frame: true, imageRevision: 1, revision: 1, source: [4000, 3000] });
    act(() => current!.toggleMixerTarget('hue'));
    act(() => { expect(current!.beginMixerTarget({ x: .5, y: .5 })).toBe(true); }); await flush();
    act(() => current!.updateMixerTarget(4));
    await act(async () => { await vi.advanceTimersByTimeAsync(60); }); await flush();

    await act(async () => { await current!.discardChanges(); });
    expect(api.discardRawWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace' });
    expect(api.cancelRawMixerInteraction).not.toHaveBeenCalled();
    expect(api.saveRawHistory).not.toHaveBeenCalledWith(expect.objectContaining({ operation: { kind: 'mixerTarget' } }));
    expect(current?.status).toBe('error');
  });

  it('does not require Native Cancel before explicit Point Color discard', async () => {
    await beginPointColor();
    const discard = deferred<void>();
    vi.mocked(api.discardRawWorkspace).mockReturnValueOnce(discard.promise);

    let request!: Promise<void>;
    act(() => { request = current!.discardChanges(); });
    await flush();
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    expect(api.cancelRawPointColorInteraction).not.toHaveBeenCalled();
    expect(api.discardRawWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace' });
    await act(async () => { discard.resolve(); await request; });
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    expect(api.saveRawHistory).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'operate' }));
  });

  it('retains explicit discard ownership across unmount and waits before opening the next Document', async () => {
    await beginPointColor();
    const discard = deferred<void>();
    vi.mocked(api.discardRawWorkspace).mockReturnValueOnce(discard.promise);
    let request!: Promise<void>;
    act(() => { request = current!.discardChanges(); });
    await flush();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await render(null);
    await render('b'); await flush();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    await act(async () => { discard.resolve(); await flush(); });
    await flush();
    await request;
    expect(api.openRawDocument).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.openRawDocument).mock.calls.at(-1)?.[1]).toBe('b');
  });

  it('does not read settings or Cancel the interaction before explicit discard', async () => {
    await beginPointColor();
    const settingsReads = vi.mocked(api.readRawSettings).mock.calls.length;

    await act(async () => { await current!.discardChanges(); });
    expect(api.cancelRawPointColorInteraction).not.toHaveBeenCalled();
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    expect(api.discardRawWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace' });
    expect(api.readRawSettings).toHaveBeenCalledTimes(settingsReads);
  });

  it('confirms Backend empty after a lost discard reply', async () => {
    await beginPointColor();
    vi.mocked(api.discardRawWorkspace).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
    vi.mocked(api.rawWorkspaceEmpty).mockResolvedValueOnce(true);

    await act(async () => { await current!.discardChanges(); });
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    expect(api.rawWorkspaceEmpty).toHaveBeenCalledWith('workspace');

    await render('b'); await flush();
    expect(current?.assetId).toBe('b');
    expect(api.openRawDocument).toHaveBeenCalledTimes(2);
  });

  it('retries the same Workspace ID when a later open resumes uncertain discard', async () => {
    await beginPointColor();
    vi.mocked(api.discardRawWorkspace).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'))
      .mockResolvedValueOnce();
    vi.mocked(api.rawWorkspaceEmpty).mockResolvedValue(false);
    await expect(act(async () => { await current!.discardChanges(); })).rejects.toMatchObject({ code: 'raw_connection_failed' });

    await render('b'); await flush();
    expect(vi.mocked(api.discardRawWorkspace).mock.calls.map(([request]) => request)).toEqual([
      { workspaceId: 'workspace' }, { workspaceId: 'workspace' },
    ]);
    expect(api.openRawDocument).toHaveBeenCalledTimes(2);
    expect(current?.assetId).toBe('b');
  });

  it.each(['delivered', 'superseded'])('saves a departing Finish after a %s Preview before opening the successor', async delivery => {
    await beginPointColor();
    const preview = deferred<api.RawFrame>(), history = deferred<api.RawHistoryResult>(), release = deferred<void>();
    vi.mocked(api.rawPreview).mockReturnValueOnce(preview.promise);
    commitHistory.mockReturnValueOnce(history.promise);
    vi.mocked(api.releaseRawWorkspace).mockReturnValueOnce(release.promise);
    act(() => { current!.updatePointColorInteraction(38); current!.finishPointColorInteraction(); });
    await flush();
    expect(api.updateRawPointColorInteraction).toHaveBeenCalledOnce();
    await render('b');
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    // The waiting successor can also depart without replacing the original release barrier.
    await render('c'); await flush();
    expect(commitHistory).not.toHaveBeenCalled();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    await act(async () => {
      if (delivery === 'superseded') preview.reject(new api.RawSuperseded('replaced'));
      else preview.resolve({ ...pointFrame, interactionId: 'd'.repeat(32), interactionSequence: 1 });
    }); await flush();
    expect(commitHistory).toHaveBeenCalledOnce();
    const request = commitHistory.mock.calls[0]![0];
    expect(request.operation?.metadata).toEqual({ control: 'pointColor.0.hueShift', value: 38 });
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    await act(async () => { history.resolve(rawHistoryResult(request)); }); await flush();
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    await act(async () => { release.resolve(); }); await flush();
    expect(vi.mocked(api.openRawDocument).mock.calls.map(call => call[1])).toEqual(['a', 'c']);
    expect(api.cancelRawPointColorInteraction).not.toHaveBeenCalled();
  });

  it('cancels an open Point Color draft once during repeated save preparation before switching Documents', async () => {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
        fullWidth: 16, fullHeight: 12, window: null } });
    await render('a'); await flush();
    const priorHistoryCalls = vi.mocked(api.saveRawHistory).mock.calls.length;
    act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
    await flush();
    act(() => current!.updatePointColorInteraction(38));
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    expect(api.updateRawPointColorInteraction).toHaveBeenCalledOnce();

    let first!: Promise<void>, second!: Promise<void>;
    act(() => { first = current!.prepareSave(); second = current!.prepareSave(); });
    await act(async () => { await Promise.all([first, second]); });

    expect(api.cancelRawPointColorInteraction).toHaveBeenCalledOnce();
    expect(current?.pointColorInteracting).toBe(false);
    expect(current?.dirty).toBe(false);
    expect(api.saveRawHistory).toHaveBeenCalledTimes(priorHistoryCalls);
    expect(current?.settings?.point_colors[0]?.hue_shift).toBe(0);
    await render('b'); await flush();
    expect(current?.assetId).toBe('b');
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });

  it('waits for Point Color Native cancel ACK before releasing a workspace on unmount', async () => {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
        fullWidth: 16, fullHeight: 12, window: null } });
    const cancel = deferred<void>();
    vi.mocked(api.cancelRawPointColorInteraction).mockReturnValueOnce(cancel.promise);
    await render('a'); await flush();
    expect({ status: current?.status, locked: current?.locked, frame: !!current?.frame,
      revision: current?.document?.revision, imageRevision: current?.imageRevision,
      pointColorPickAvailable: current?.pointColorPickAvailable }).toEqual({ status: 'ready', locked: false, frame: true,
        revision: 1, imageRevision: 1, pointColorPickAvailable: true });
    const priorHistoryCalls = vi.mocked(api.saveRawHistory).mock.calls.length;
    act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
    await flush();
    await act(async () => root.unmount()); await flush();
    expect(api.cancelRawPointColorInteraction).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    expect(api.saveRawHistory).toHaveBeenCalledTimes(priorHistoryCalls);

    await act(async () => { cancel.resolve(); await flush(); });
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
  });

  it('waits for an in-flight Point Color History finish before allowing Document departure', async () => {
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
      quality: 'draft', interactionId: 'd'.repeat(32), interactionSequence: 1,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
        fullWidth: 16, fullHeight: 12, window: null } });
    await render('a'); await flush();
    act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
    await flush();
    act(() => current!.updatePointColorInteraction(38));
    await new Promise(resolve => setTimeout(resolve, 60)); await flush();
    const pending = deferred<api.RawHistoryResult>(); commitHistory.mockReturnValueOnce(pending.promise);
    act(() => current!.finishPointColorInteraction());
    await flush();
    expect(commitHistory).toHaveBeenCalledOnce();
    const request = commitHistory.mock.calls[0]![0];
    let departing!: Promise<void>;
    act(() => { departing = current!.prepareSave(); }); await flush();
    expect(api.cancelRawPointColorInteraction).not.toHaveBeenCalled();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();

    await act(async () => { pending.resolve(rawHistoryResult(request)); await departing; }); await flush();
    expect(current?.dirty).toBe(false);
    expect(api.cancelRawPointColorInteraction).not.toHaveBeenCalled();
    await render('b'); await flush(); await new Promise(resolve => setTimeout(resolve, 0)); await flush();
    expect(current?.assetId).toBe('b');
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });

  it('drains an accepted adjacent control when departure freezes a pending first commit', async () => {
    await render('a'); await flush();
    const pending = deferred<api.RawHistoryResult>(); commitHistory.mockReturnValueOnce(pending.promise);
    act(() => { current!.changeControls({ 'light.exposure': 1 }); current!.changeControls({ 'light.contrast': 20 }); });
    await flush();
    let departing!: Promise<void>;
    act(() => { departing = current!.prepareSave(); }); await flush();
    const request = commitHistory.mock.calls[0][0]; expect(request.control).toBe('light.exposure');
    await act(async () => { pending.resolve(rawHistoryResult(request)); await departing; }); await flush();
    expect(commitHistory).toHaveBeenCalledTimes(2); expect(current?.settings?.values['light.contrast']).toBe(20);
    expect(current?.dirty).toBe(false); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });
  it('can persist verified native readback when only its edited Preview fails', async () => {
    await render('a'); await flush();
    vi.mocked(api.rawPreview).mockRejectedValueOnce(new api.RawApiError('raw_render_failed'));
    act(() => { current!.changeControls({ 'light.exposure': 2 }); current!.flushControls(); }); await flush();
    expect(current?.displayError).toBe('raw_render_failed'); expect(current?.editError).toBeUndefined(); expect(current?.saveError).toBeUndefined();
    expect(commitHistory).toHaveBeenCalledOnce(); expect(current?.dirty).toBe(false);
    await act(async () => { await current!.prepareSave(); });
    expect(current?.settings?.values['light.exposure']).toBe(2);
  });
  it('retries failed native readback before creating the History commit request', async () => {
    await render('a'); await flush();
    vi.mocked(api.setRawControls).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
    act(() => { current!.changeControls({ 'light.exposure': 2 }); current!.flushControls(); }); await flush();
    expect(current?.saveError).toBe('raw_connection_failed'); expect(commitHistory).not.toHaveBeenCalled();
    await act(async () => { await current!.retrySave(); }); await flush();
    expect(current?.saveError).toBeUndefined(); expect(current?.settings?.values['light.exposure']).toBe(2);
    expect(commitHistory).toHaveBeenCalledOnce(); expect(current?.dirty).toBe(false);
  });
  it('commits a departing document before closing it or opening its successor', async () => {
    await render('a'); await flush();
    act(() => current!.changeControls({ 'light.exposure': 2 }));
    const pending = deferred<api.RawHistoryResult>(); commitHistory.mockReturnValueOnce(pending.promise);
    await render('b'); await flush();
    expect(api.openRawDocument).toHaveBeenCalledOnce(); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    const request = commitHistory.mock.calls[0][0]; expect(request.doc.assetId).toBe('a');
    await act(async () => pending.resolve(rawHistoryResult(request))); await flush();
    expect(current?.assetId).toBe('b'); expect(current?.dirty).toBe(false);
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });
  it('waits for a successful Close before opening only the latest successor in the same Workspace', async () => {
    let created = 0;
    const close = deferred<void>();
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `normal-${++created}`);
    vi.mocked(api.closeRawDocument).mockReturnValueOnce(close.promise);

    await render('a'); await flush();
    await render('b'); await flush();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenCalledOnce();

    await render('c'); await flush();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    await act(async () => { close.resolve(); await flush(); });
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenLastCalledWith('normal-1', 'c');
    expect(api.openRawDocument).not.toHaveBeenCalledWith('normal-1', 'b');
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    expect(current?.document?.assetId).toBe('c');
  });
  it.each(['raw_connection_failed', 'raw_session_capacity'] as const)(
    'releases an uncertain or full Resident Workspace before one Open retry: %s', async failureCode => {
      const order: string[] = [];
      let createCount = 0, bOpens = 0, releaseCount = 0;
      vi.mocked(api.createRawWorkspace).mockImplementation(async () => {
        const id = `workspace-${++createCount}`; order.push(`create:${id}`); return id;
      });
      vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
        order.push(`open:${workspaceId}:${assetId}`);
        if (assetId === 'b' && ++bOpens === 1) throw new api.RawApiError(failureCode);
        return { workspaceId, assetId, handle: `handle-${assetId}-${bOpens}`, generation: 1,
          documentToken: String(bOpens + 1).padStart(32, '0'), revision: 1 };
      });
      vi.mocked(api.closeRawDocument).mockImplementation(async doc => { order.push(`close:${doc.assetId}`); });
      vi.mocked(api.releaseRawWorkspace).mockImplementation(async workspaceId => {
        order.push(`release:${workspaceId}`);
        if (workspaceId === 'workspace-1' && releaseCount++ === 0) throw new api.RawApiError('raw_connection_failed');
      });
      vi.mocked(api.rawWorkspaceEmpty).mockResolvedValueOnce(false);

      await render('a'); await flush();
      await render('b'); await flush();

      expect(order).toEqual(['create:workspace-1', 'open:workspace-1:a', 'close:a', 'open:workspace-1:b',
        'release:workspace-1', 'release:workspace-1', 'create:workspace-2', 'open:workspace-2:b']);
      expect(api.rawWorkspaceEmpty).toHaveBeenCalledWith('workspace-1');
      const restoredDoc = current!.document!;
      expect(restoredDoc).toMatchObject({ workspaceId: 'workspace-2', assetId: 'b' });
      expect(vi.mocked(api.readRawSettings).mock.calls.at(-1)?.[0]).toMatchObject({ workspaceId: 'workspace-2', assetId: 'b' });
      expect(vi.mocked(api.readRawHistory).mock.calls.at(-1)?.[0]).toMatchObject({ workspaceId: 'workspace-2', assetId: 'b' });
      expect(current?.history).toBeDefined();
    });
  it('keeps Open stopped when old Workspace release and emptiness checks cannot confirm recovery', async () => {
    let createCount = 0;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `workspace-${++createCount}`);
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
      if (assetId === 'b') throw new api.RawApiError('raw_connection_failed');
      return { workspaceId, assetId, handle: 'handle-a', generation: 1, documentToken: 'a'.repeat(32), revision: 1 };
    });
    vi.mocked(api.releaseRawWorkspace).mockRejectedValue(new api.RawApiError('raw_connection_failed'));
    vi.mocked(api.rawWorkspaceEmpty).mockResolvedValue(false);
    await render('a'); await flush();
    await render('b'); await flush();
    expect(api.releaseRawWorkspace).toHaveBeenCalledTimes(2);
    expect(api.rawWorkspaceEmpty).toHaveBeenCalledTimes(2);
    expect(api.createRawWorkspace).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenCalledTimes(2);
    expect(current?.status).toBe('error');
  });
  it('does not loop when the one recovery Open also fails and cleans that Workspace', async () => {
    let createCount = 0;
    const releases: string[] = [];
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `workspace-${++createCount}`);
    vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => { releases.push(id); });
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
      if (assetId === 'b') throw new api.RawApiError('raw_connection_failed');
      return { workspaceId, assetId, handle: 'handle-a', generation: 1, documentToken: 'a'.repeat(32), revision: 1 };
    });
    await render('a'); await flush();
    await render('b'); await flush();
    expect(api.openRawDocument).toHaveBeenCalledTimes(3);
    expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
    expect(releases.filter(id => id === 'workspace-2')).toEqual(['workspace-2']);
    expect(current?.status).toBe('error');
  });
  it('does not keep or open a replacement Workspace when unmounted during recovery Open', async () => {
    const retry = deferred<api.RawDocument>();
    let createCount = 0, bOpens = 0;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `workspace-${++createCount}`);
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
      if (assetId === 'b' && ++bOpens === 1) throw new api.RawApiError('raw_session_capacity');
      if (assetId === 'b') return retry.promise;
      return { workspaceId, assetId, handle: 'handle-a', generation: 1, documentToken: 'a'.repeat(32), revision: 1 };
    });
    await render('a'); await flush();
    await render('b'); await flush();
    expect(api.openRawDocument).toHaveBeenCalledTimes(3);
    expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
    await render(null);
    await act(async () => retry.resolve({ workspaceId: 'workspace-2', assetId: 'b', handle: 'handle-b',
      generation: 1, documentToken: 'b'.repeat(32), revision: 1 }));
    await flush();
    expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
    expect(api.readRawSettings).not.toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'workspace-2' }));
    expect(api.releaseRawWorkspace).toHaveBeenCalledWith('workspace-2');
  });
  it('rejects old slider callbacks after a successor RAW document has opened', async () => {
    await render('a'); await flush(); const old = current!;
    await render('b'); await flush();
    act(() => { old.changeControls({ 'light.exposure': 2 }); old.flushControls(); }); await flush();
    expect(api.setRawControls).not.toHaveBeenCalled(); expect(current?.document?.assetId).toBe('b');
  });
  it('discards a Preview revision immediately when newer desired values arrive', async () => {
    vi.useFakeTimers();
    await render('raw'); await flush();
    const pending = deferred<api.RawFrame>(); vi.mocked(api.rawPreview).mockReturnValueOnce(pending.promise);
    act(() => { current!.changeControls({ 'light.exposure': 1 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await flush();
    act(() => { current!.changeControls({ 'light.exposure': 2 }); current!.flushControls(); });
    await act(async () => pending.resolve({ blob: new Blob(['old']), width: 16, height: 12, epoch: 1, sequence: 2 , scopeData: null})); await flush();
    expect(api.setRawControls).toHaveBeenCalledTimes(2); expect(createURL).toHaveBeenCalledTimes(2);
    expect(current?.url).toBe('blob:raw-2'); expect(current?.settings?.values['light.exposure']).toBe(2);
    expect(current?.pending).toBe(false); expect(revokeURL).toHaveBeenCalledWith('blob:raw-1');
  });
  it('keeps an in-flight mutation owned but never publishes it after switching to JPEG', async () => {
    await render('raw'); await flush();
    const pending = deferred<api.RawSettings>(); vi.mocked(api.setRawControls).mockReturnValueOnce(pending.promise);
    act(() => { current!.changeControls({ 'light.contrast': 20 }); current!.flushControls(); }); await flush();
    expect(current?.pending).toBe(true);
    await render(null);
    await act(async () => pending.resolve({ ...rawSettings({ workspaceId: 'workspace', handle: 'raw', assetId: 'raw',
      generation: 1, documentToken: 'raw', revision: 2 }) })); await flush();
    expect(current).toBeNull(); expect(api.rawPreview).toHaveBeenCalledOnce(); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });
  it('does nothing for JPEG and only publishes a decoded, verified native frame', async () => {
    await render(null); expect(api.rawCapability).not.toHaveBeenCalled();
    await render('raw'); await flush();
    expect(current?.status).toBe('ready'); expect(current?.url).toBe('blob:raw-1');
    expect(api.rawPreview).toHaveBeenCalledOnce(); expect(api.readRawDocument).toHaveBeenCalledOnce();
    await render(null); await flush();
    expect(revokeURL).toHaveBeenCalledWith('blob:raw-1');
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });
  it('does not open a document when capability is unavailable', async () => {
    vi.mocked(api.rawCapability).mockResolvedValue(false);
    await render('raw'); await flush();
    expect(current?.status).toBe('unavailable'); expect(api.openRawDocument).not.toHaveBeenCalled();
    expect(createURL).not.toHaveBeenCalled();
  });
  it('reports native Preview failure without substituting a viewing Preview', async () => {
    vi.mocked(api.rawPreview).mockRejectedValue(new api.RawApiError('raw_unavailable'));
    await render('raw'); await flush();
    expect(current?.status).toBe('ready'); expect(current?.displayError).toBeDefined(); expect(current?.url).toBeUndefined();
  });
  it('does not cancel a transmitted import and releases it before opening the next RAW', async () => {
    const pending = deferred<api.RawDocument>();
    vi.mocked(api.openRawDocument).mockReturnValueOnce(pending.promise);
    await render('a'); await flush(); await render('b');
    expect(current?.status).toBe('loading'); expect(api.openRawDocument).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ workspaceId: 'workspace', handle: 'a', assetId: 'a', generation: 1, revision: 1, documentToken: 'a' }));
    await flush();
    expect(current?.document?.assetId).toBe('b');
    expect(vi.mocked(api.releaseRawWorkspace).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.openRawDocument).mock.invocationCallOrder[1]);
    expect(api.rawPreview).toHaveBeenCalledOnce();
  });
  it('keeps the successor Open behind Document Close while an old Preview response is draining', async () => {
    const pendingPreview = deferred<api.RawFrame>(), pendingClose = deferred<void>();
    vi.mocked(api.rawPreview).mockReturnValueOnce(pendingPreview.promise);
    vi.mocked(api.closeRawDocument).mockReturnValueOnce(pendingClose.promise);
    await render('a'); await flush();
    await render('b'); await flush();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    expect(api.abortRawWorkspaceRequests).not.toHaveBeenCalled();

    await act(async () => pendingPreview.resolve({ blob: new Blob(['old-A']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null}));
    await flush();
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    expect(createURL).not.toHaveBeenCalled();

    await act(async () => pendingClose.resolve()); await flush();
    expect(api.openRawDocument).toHaveBeenLastCalledWith('workspace', 'b');
    expect(current?.document?.assetId).toBe('b');
    expect(api.abortRawWorkspaceRequests).not.toHaveBeenCalled();
  });
  it('rejects an old HTTP Preview after switching to JPEG', async () => {
    const pending = deferred<api.RawFrame>(); vi.mocked(api.rawPreview).mockReturnValueOnce(pending.promise);
    await render('raw'); await flush(); await render(null);
    await act(async () => pending.resolve({ blob: new Blob(['old']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null}));
    await flush(); expect(current).toBeNull(); expect(createURL).not.toHaveBeenCalled();
  });
  it('rejects the first A Preview after A to B to A when generation is unchanged', async () => {
    const oldPreview = deferred<api.RawFrame>(), order: string[] = [];
    let openCount = 0;
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
      const opened = ++openCount;
      order.push(`open:${assetId}`);
      return { workspaceId, assetId, handle: `handle-${opened}`, generation: 1,
        documentToken: String(opened).padStart(32, '0'), revision: 1 };
    });
    vi.mocked(api.closeRawDocument).mockImplementation(async doc => { order.push(`close:${doc.assetId}`); });
    vi.mocked(api.rawPreview).mockImplementationOnce(() => oldPreview.promise).mockResolvedValue({
      blob: new Blob(['current']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null});

    await render('a'); await flush();
    const firstA = vi.mocked(api.rawPreview).mock.calls[0]![0];
    order.length = 0;
    await render('b'); await flush();
    await render('a'); await flush();
    const currentA = current!.document!;
    const currentUrl = current!.url;
    const urlsBeforeOldReply = createURL.mock.calls.length;

    expect(currentA.generation).toBe(firstA.generation);
    expect(currentA.documentToken).not.toBe(firstA.documentToken);
    expect(currentUrl).toBeDefined();
    expect(order).toEqual(['close:a', 'open:b', 'close:b', 'open:a']);

    await act(async () => oldPreview.resolve({ blob: new Blob(['old-A']), width: 16, height: 12, epoch: 1, sequence: 2 , scopeData: null}));
    await flush();
    expect(current?.document?.documentToken).toBe(currentA.documentToken);
    expect(current?.url).toBe(currentUrl);
    expect(createURL.mock.calls).toHaveLength(urlsBeforeOldReply);
    expect(api.abortRawWorkspaceRequests).not.toHaveBeenCalled();
  });
  it('revokes the first A decode candidate after A to B to A without replacing the new A Preview', async () => {
    const oldDecode = deferred<void>();
    let decodeCount = 0, openCount = 0;
    decode = () => ++decodeCount === 1 ? oldDecode.promise : Promise.resolve();
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
      handle: `handle-${++openCount}`, generation: 1, documentToken: String(openCount).padStart(32, '0'), revision: 1 }));
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['frame']), width: 16, height: 12, epoch: 1, sequence: 1 , scopeData: null});

    await render('a'); await flush();
    const oldCandidate = `blob:raw-${createURL.mock.calls.length}`;
    expect(createURL).toHaveBeenCalledOnce();
    await render('b'); await flush();
    await render('a'); await flush();
    const newAUrl = current!.url;
    const currentUrlCount = createURL.mock.calls.length;
    expect(newAUrl).toBeDefined(); expect(newAUrl).not.toBe(oldCandidate);

    await act(async () => oldDecode.resolve()); await flush();
    expect(current?.url).toBe(newAUrl);
    expect(createURL.mock.calls).toHaveLength(currentUrlCount);
    expect(revokeURL).toHaveBeenCalledWith(oldCandidate);
  });
  it('revokes a decode candidate on navigation and never publishes the old document', async () => {
    const pending = deferred<void>(); decode = () => pending.promise;
    await render('a'); await flush(); expect(createURL).toHaveBeenCalledOnce();
    await render(null); await flush();
    expect(current).toBeNull(); expect(revokeURL).toHaveBeenCalledWith('blob:raw-1');
    await act(async () => pending.resolve()); await flush(); expect(current).toBeNull();
  });
  it('rejects an engine identity change during decode', async () => {
    vi.mocked(api.readRawDocument).mockRejectedValue(new api.RawApiError('raw_stale_handle'));
    await render('a'); await flush();
    expect(current?.status).toBe('ready'); expect(current?.displayError).toBeDefined(); expect(current?.url).toBeUndefined();
    expect(revokeURL).toHaveBeenCalledWith('blob:raw-1');
  });
  it('releases native ownership and the displayed URL on pagehide', async () => {
    await render('a'); await flush();
    await act(async () => window.dispatchEvent(new Event('pagehide'))); await flush();
    expect(current?.status).toBe('error'); expect(current?.url).toBeUndefined();
    expect(revokeURL).toHaveBeenCalledWith('blob:raw-1');
    expect(api.releaseRawWorkspace).toHaveBeenCalledWith('workspace');
  });
  it('saves each gesture immediately and never sends recipe-only autosave', async () => {
    vi.useFakeTimers(); await render('a'); await flush();
    act(() => { current!.changeControls({ 'light.exposure': 1 }); current!.flushControls(); }); await flush();
    expect(current?.dirty).toBe(false);
    const url = current?.url;
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(commitHistory).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); }); await flush();
    expect(commitHistory).toHaveBeenCalledOnce(); expect(current?.dirty).toBe(false); expect(current?.url).toBe(url);
  });
  it('freezes input, flushes desired values, waits for readback and SQLite acknowledgement before leaving', async () => {
    await render('a'); await flush();
    const mutation = deferred<api.RawSettings>(), saving = deferred<api.RawHistoryResult>();
    vi.mocked(api.setRawControls).mockReturnValueOnce(mutation.promise);
    commitHistory.mockReturnValueOnce(saving.promise);
    act(() => current!.changeControls({ 'light.exposure': 2 }));
    let transition!: Promise<void>;
    act(() => { transition = current!.prepareSave(); }); await flush();
    expect(current?.locked).toBe(true); expect(commitHistory).not.toHaveBeenCalled();
    act(() => current!.changeControls({ 'light.exposure': 4 }));
    const confirmed = { ...current!.settings!, revision: 2, settingsFingerprint: '2'.repeat(64),
      values: { ...current!.settings!.values, 'light.exposure': 2 } };
    await act(async () => mutation.resolve(confirmed)); await flush();
    expect(commitHistory).toHaveBeenCalledOnce(); expect(current?.saving).toBe(true);
    const request = commitHistory.mock.calls[0][0];
    await act(async () => saving.resolve(rawHistoryResult(request)));
    await act(async () => transition); expect(current?.dirty).toBe(false);
    expect(api.setRawControls).toHaveBeenCalledOnce();
  });
  it('ignores the save completion for a document that has been replaced', async () => {
    await render('a'); await flush();
    act(() => { current!.changeControls({ 'light.exposure': 1 }); });
    const gate = deferred<api.RawHistoryResult>(); commitHistory.mockReturnValueOnce(gate.promise);
    let transition!: Promise<unknown>;
    act(() => { transition = current!.prepareSave().catch(error => error); }); await flush();
    const request = commitHistory.mock.calls[0][0];
    await render('b');
    await act(async () => gate.resolve(rawHistoryResult(request)));
    await transition; await flush();
    expect(current?.assetId).toBe('b'); expect(current?.saveError).toBeUndefined();
  });
});

describe('RAW History document integration', () => {
  function backend(attempts = 0) {
    const model = fakeRawHistory(2, 2, attempts);
    vi.mocked(api.readRawSettings).mockImplementation(async doc => model.settings(doc));
    vi.mocked(api.saveRawHistory).mockImplementation(async request => model.save(request));
    vi.mocked(api.readRawHistory).mockImplementation(async doc => model.history(doc));
    return model;
  }
  it('publishes SQLite cursor, controls and a fresh Preview after moving', async () => {
    const model = backend(); await render('a'); await flush();
    expect(current?.history?.cursor).toBe(2); expect(current?.historySteps).toHaveLength(2);
    act(() => current!.undo()); await flush();
    expect(current?.history?.cursor).toBe(1); expect(current?.settings?.values['light.exposure']).toBe(1);
    expect(current?.url).toBe('blob:raw-2'); expect(current?.canRedo).toBe(true); expect(current?.dirty).toBe(false);
    act(() => current!.jumpHistory(null)); await flush(); expect(current?.history?.cursor).toBe(0);
    expect(current?.canUndo).toBe(false); expect(current?.history?.length).toBe(2);
    act(() => current!.redo()); await flush(); expect(current?.history?.cursor).toBe(1);
    expect(model.entries).toHaveLength(2);
  });
  it('waits for a cursor save before departure and suppresses repeated moves', async () => {
    const model = backend(); await render('a'); await flush();
    const pending = deferred<api.RawHistoryResult>(); vi.mocked(api.saveRawHistory).mockReturnValueOnce(pending.promise);
    act(() => current!.undo()); await flush(); const request = vi.mocked(api.saveRawHistory).mock.calls[1][0];
    act(() => { current!.undo(); current!.redo(); current!.jumpHistory(null); });
    let departing!: Promise<void>; act(() => { departing = current!.prepareSave(); }); await flush();
    expect(current?.locked).toBe(true); expect(api.saveRawHistory).toHaveBeenCalledTimes(2);
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(model.save(request)); await departing; }); await flush();
    expect(current?.history?.cursor).toBe(1); expect(current?.dirty).toBe(false);
  });
  it('keeps a failed History move locked and replays its immutable request on Retry', async () => {
    const model = backend(); await render('a'); await flush();
    vi.mocked(api.saveRawHistory).mockImplementationOnce(async request => {
      model.save(request); throw new api.RawSaveError('raw_history_save_failed', 'unknown');
    });
    act(() => current!.undo()); await flush();
    const request = vi.mocked(api.saveRawHistory).mock.calls[1][0];
    expect(current?.saveError).toBe('raw_history_save_failed'); expect(current?.history?.cursor).toBe(2);
    await act(async () => { await current!.retrySave(); }); await flush();
    expect(vi.mocked(api.saveRawHistory).mock.calls[2][0]).toEqual(request);
    expect(current?.history?.cursor).toBe(1); expect(current?.locked).toBe(false);
  });
  it('refreshes History from SQLite after a move reaches 200 and renews the session', async () => {
    backend(199); let generation = 1;
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
      generation, handle: `handle-${generation}`, documentToken: `token-${generation}`, revision: 1 }));
    vi.mocked(api.releaseRawWorkspace).mockImplementation(async () => { generation++; });
    await render('a'); await flush();
    act(() => current!.undo());
    await act(async () => { for (let i = 0; i < 160; i++) await Promise.resolve(); });
    expect(current?.document?.generation).toBe(2); expect(current?.history?.cursor).toBe(1); expect(current?.canRedo).toBe(true);
    expect(current?.historySteps).toHaveLength(2); expect(api.readRawHistory).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.saveRawHistory).mock.calls.map(([r]) => r.action)).toEqual(['initialize', 'undo', 'initialize']);
  });
  it('renews the shared session budget when edits across Assets reach 200', async () => {
    const model = backend(198); let generation = 1;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `budget-workspace-${generation}`);
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({ workspaceId, assetId,
      generation, handle: `budget-${assetId}-${generation}`, documentToken: `token-${assetId}-${generation}`, revision: 1 }));
    vi.mocked(api.releaseRawWorkspace).mockImplementation(async () => { generation++; });
    await render('a'); await flush();
    act(() => current!.undo()); await flush();
    expect(current?.settings?.mutationAttempts).toBe(199);

    await render('b'); await flush();
    expect(current?.document?.workspaceId).toBe('budget-workspace-1');
    expect(current?.settings?.mutationAttempts).toBe(199);
    act(() => current!.redo()); await flush();

    expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
    expect(current?.document).toMatchObject({ assetId: 'b', workspaceId: 'budget-workspace-2', generation: 2 });
    expect(current?.settings?.mutationAttempts).toBe(1);
    expect(current?.history?.cursor).toBe(2);
    expect(current?.settings?.recipeFingerprint).toBe(current?.settings?.settingsFingerprint);
    expect(current?.settings?.recipeRevision).toBeGreaterThan(0);
    expect(model.cursor()).toBe(2);
    const finalEdit = vi.mocked(api.saveRawHistory).mock.calls.findIndex(([request]) => request.action === 'redo');
    expect(vi.mocked(api.saveRawHistory).mock.invocationCallOrder[finalEdit]).toBeLessThan(vi.mocked(api.releaseRawWorkspace).mock.invocationCallOrder[0]);
  });
  it('never publishes a late History move or its Preview into the successor document', async () => {
    const model = backend(); await render('a'); await flush(); const old = current!;
    const pending = deferred<api.RawHistoryResult>(); vi.mocked(api.saveRawHistory).mockReturnValueOnce(pending.promise);
    act(() => current!.undo()); await flush(); const request = vi.mocked(api.saveRawHistory).mock.calls[1][0];
    await render('b');
    await act(async () => pending.resolve(model.save(request))); await flush();
    expect(current?.assetId).toBe('b'); expect(current?.saveError).toBeUndefined();
    const count = vi.mocked(api.saveRawHistory).mock.calls.length;
    act(() => old.undo()); await flush(); expect(api.saveRawHistory).toHaveBeenCalledTimes(count);
    expect(api.rawPreview).toHaveBeenCalledTimes(2);
  });
  it('reserves the move on the queue even when unmounted in the same event', async () => {
    backend(); await render('a'); await flush();
    act(() => { current!.undo(); root.render(<Harness id="b" />); }); await flush();
    expect(vi.mocked(api.saveRawHistory).mock.calls.map(([r]) => [r.doc.assetId, r.action])).toEqual([
      ['a', 'initialize'], ['a', 'undo'], ['b', 'initialize']]);
    expect(current?.assetId).toBe('b'); expect(api.closeRawDocument).toHaveBeenCalledOnce();
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });
  it('keeps a confirmed cursor save when only its Preview fails', async () => {
    backend(); await render('a'); await flush();
    vi.mocked(api.rawPreview).mockRejectedValueOnce(new api.RawApiError('raw_render_failed'));
    act(() => current!.undo()); await flush();
    expect(current?.history?.cursor).toBe(1); expect(current?.dirty).toBe(false);
    expect(current?.displayError).toBe('raw_render_failed'); expect(current?.editError).toBeUndefined(); expect(current?.saveError).toBeUndefined();
  });
});


describe('bounded RAW session renewal', () => {
  it.each(['vignette.amount', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights', 'effects.texture', 'effects.clarity', 'effects.dehaze', 'detail.nrLuminance', 'detail.nrDetail', 'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness'] as const)(
    'saves and restores %s after native renewal without another owner', async control => {
    vi.useFakeTimers(); renewal();
    await render('a'); await drain();
    act(() => { current!.beginControls(control); current!.changeControls({ [control]: 73 }); current!.flushControls(control); });
    await drain();
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
    expect(current?.document?.generation).toBe(2);
    expect(current?.settings?.values[control]).toBe(73);
    expect(current?.locked).toBe(false); expect(current?.dirty).toBe(false);
  });
  function renewal() {
    let generation = 1, attempts = 199;
    let saved: api.RawHistoryRequest | undefined;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => `workspace-${generation}`);
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => ({
      workspaceId, assetId, handle: `handle-${generation}`, generation, documentToken: `token-${generation}`, revision: 1 }));
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), mutationAttempts: attempts,
      ...(saved ? { values: saved.doc.values, vignetteStyle: saved.doc.vignetteStyle, settingsFingerprint: saved.doc.settingsFingerprint,
        recipeFingerprint: saved.doc.settingsFingerprint, recipeRevision: saved.expectedRecipeRevision + 1 } : {}) }));
    vi.mocked(api.setRawControls).mockImplementation(async (doc, patch) => ({ ...doc as api.RawSettings,
      revision: doc.revision + 1, mutationAttempts: ++attempts, settingsFingerprint: String(attempts).padStart(64, '0'),
      values: { ...(doc as api.RawSettings).values, ...patch } }));
    commitHistory.mockImplementation(async request => {
      const next = request.operation?.kind === 'vignetteStyle' ? { ...request.doc,
        vignetteStyle: request.operation.metadata.style, revision: request.doc.revision + 1,
        mutationAttempts: ++attempts, settingsFingerprint: String(attempts).padStart(64, '0') } : request.doc;
      saved = { ...request, doc: next };
      return rawHistoryResult(saved);
    });
    vi.mocked(api.releaseRawWorkspace).mockImplementation(async () => { generation++; attempts = 1; });
    return { saved: () => saved };
  }
  it('persists mode before native renewal and restores the confirmed style', async () => {
    vi.useFakeTimers(); renewal(); await render('a'); await drain();
    act(() => current!.operate({ kind: 'vignetteStyle', metadata: { style: 'paintOverlay' } })); await drain();
    expect(current?.settings?.vignetteStyle).toBe('paintOverlay');
    expect(current?.document?.generation).toBe(2); expect(current?.locked).toBe(false);
    expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'operate', operation: { kind: 'vignetteStyle', metadata: { style: 'paintOverlay' } } }));
  });
  async function drain() { await act(async () => { for (let i = 0; i < 150; i++) await Promise.resolve(); }); }
  it('runs a Mixer target drag through ordered Draft updates and one Native History operation', async () => {
    vi.useFakeTimers();
    const ordinaryHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const mixerHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    ordinaryHistogram.r[20] = 2; mixerHistogram.r[220] = 13;
    vi.mocked(api.rawPreview).mockImplementation(async (doc, sequence, _signal, kind = 'after', _target, _curve, _targeted, mixer) => ({
      blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
      interactionSequence: mixer?.sequence,
      scopeData: previewScopes(mixer ? mixerHistogram : ordinaryHistogram, mixer ? 220 : 20),
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null },
    }));
    await render('mixer-target'); await drain();
    expect(current?.frame).toBeTruthy();
    expect(current?.scopeData?.histogram?.r[20]).toBe(2);
    expect(current?.scopeData?.waveform[20]).toBe(20);
    act(() => current!.toggleMixerTarget('hue'));
    expect(current?.mixerTargetActive).toBe('hue');
    let began = false;
    act(() => { began = current!.beginMixerTarget({ x: .25, y: .75 }); });
    expect(began).toBe(true); await drain();
    expect(api.beginRawMixerInteraction).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'mixer-target' }), 'hue', .25, .75);
    act(() => current!.updateMixerTarget(3));
    await act(async () => { await vi.advanceTimersByTimeAsync(60); }); await drain();
    expect(current?.scopeData?.histogram?.r[220]).toBe(13);
    expect(current?.scopeData?.waveform[220]).toBe(220);
    expect(api.updateRawMixerInteraction).toHaveBeenCalledWith(expect.anything(), expect.any(Number), expect.any(AbortSignal),
      expect.objectContaining({ quality: 'draft', mode: 'whole' }), expect.objectContaining({ target: 'hue', delta: 3, sequence: 1 }));
    expect(current?.mixerTargetValues).toEqual({ 'mixer.red.hue': 1.5, 'mixer.orange.hue': .75 });
    await act(async () => { current!.finishMixerTarget(); await drain(); });
    expect({ calls: commitHistory.mock.calls.length, mode: current?.mixerTargetActive, locked: current?.locked, error: current?.operationError,
      displayError: current?.displayError, saveError: current?.saveError, mixerPreviews: vi.mocked(api.rawPreview).mock.calls.filter(call => call[7]).length })
      .toEqual({ calls: 1, mode: null, locked: false, error: undefined, displayError: undefined, saveError: undefined, mixerPreviews: 1 });
    expect(commitHistory).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'operate',
      operation: { kind: 'mixerTarget', metadata: { target: 'hue' } }, mixerInteractionId: 'b'.repeat(32) }));
    expect(current?.mixerTargetActive).toBeNull();
    expect(vi.mocked(api.rawPreview).mock.calls.some(call => call[3] === 'after' && call[7]?.sequence === 1)).toBe(true);
  });
  it('cancels an in-flight ordinary Preview before Mixer Begin and resumes it after ownership ends', async () => {
    vi.useFakeTimers();
    const pending = deferred<api.RawFrame>();
    let ordinaryCalls = 0;
    let holdNextOrdinary = false;
    const order: string[] = [];
    vi.mocked(api.rawPreview).mockImplementation(async (doc, sequence, _signal, kind = 'after', _target, _curve, _targeted, mixer) => {
      if (!mixer) {
        ordinaryCalls++;
        if (holdNextOrdinary) { holdNextOrdinary = false; return pending.promise; }
      }
      return { blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
        interactionSequence: mixer?.sequence, scopeData: null,
        frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null } };
    });
    vi.mocked(api.cancelRawPreview).mockImplementation(async () => { order.push('cancel-preview'); });
    vi.mocked(api.beginRawMixerInteraction).mockImplementation(async () => { order.push('begin-mixer'); return 'b'.repeat(32); });
    await render('mixer-preview-race'); await drain();
    holdNextOrdinary = true;
    act(() => current!.viewChanged({ width: 1000, height: 750, nativeWidth: 4000, nativeHeight: 3000,
      geometryId: 'a'.repeat(64), dpr: 1, scale: .5, fit: false }));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); }); await drain();
    expect(ordinaryCalls).toBe(2);
    act(() => current!.toggleMixerTarget('hue'));
    act(() => { expect(current!.beginMixerTarget({ x: .5, y: .5 })).toBe(true); }); await drain();
    expect(order.indexOf('cancel-preview')).toBeLessThan(order.indexOf('begin-mixer'));

    const ordinaryBeforeOwnedRetry = ordinaryCalls;
    act(() => current!.retryPreview()); await drain();
    expect(ordinaryCalls).toBe(ordinaryBeforeOwnedRetry);
    pending.resolve({ blob: new Blob(['old']), width: 16, height: 12, epoch: 1, sequence: 2, scopeData: null, kind: 'after' });
    await drain();
    await act(async () => { current!.finishMixerTarget(); await drain(); });
    expect(ordinaryCalls).toBeGreaterThan(ordinaryBeforeOwnedRetry);
    expect(current?.locked).toBe(false);
  });
  it('keeps Mixer input and commit available after its Draft image request fails', async () => {
    vi.useFakeTimers();
    const histogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    const updatedHistogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
    histogram.r[20] = 2; updatedHistogram.r[220] = 13;
    let mixerPreviews = 0;
    vi.mocked(api.rawPreview).mockImplementation(async (doc, sequence, _signal, kind = 'after', _target, _curve, _targeted, mixer) => {
      if (mixer && ++mixerPreviews === 1) throw new api.RawApiError('raw_connection_failed');
      return { blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind,
        interactionSequence: mixer?.sequence, scopeData: previewScopes(mixer ? updatedHistogram : histogram, mixer ? 220 : 20),
        frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null } };
    });
    await render('mixer-draft-preview-failure'); await drain();
    expect(current?.scopeData?.histogram?.r[20]).toBe(2);
    expect(current?.scopeData?.waveform[20]).toBe(20);
    act(() => current!.toggleMixerTarget('hue'));
    act(() => { expect(current!.beginMixerTarget({ x: .4, y: .6 })).toBe(true); }); await drain();
    act(() => current!.updateMixerTarget(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(60); }); await drain();
    expect(current?.scopeData?.histogram?.r[20]).toBe(2);
    expect(current?.mixerTargetActive).toBe('hue');
    act(() => current!.updateMixerTarget(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(60); }); await drain();
    expect(current?.scopeData?.histogram?.r[220]).toBe(13);
    expect(current?.scopeData?.waveform[220]).toBe(220);
    await act(async () => { current!.finishMixerTarget(); await drain(); });
    expect(mixerPreviews).toBe(2);
    expect(commitHistory).toHaveBeenCalledWith(expect.objectContaining({ operation: { kind: 'mixerTarget', metadata: { target: 'hue' } } }));
    expect(current?.mixerTargetActive).toBeNull();
    expect(current?.locked).toBe(false);
  });
  it('cancels a Mixer target drag through Native recovery without recording History', async () => {
    vi.useFakeTimers();
    vi.mocked(api.rawPreview).mockImplementation(async (doc, sequence, _signal, kind = 'after', _target, _curve, _targeted, mixer) => ({
      blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind, interactionSequence: mixer?.sequence,
      scopeData: null,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null },
    }));
    await render('mixer-cancel'); await drain();
    act(() => current!.toggleMixerTarget('sat'));
    act(() => { expect(current!.beginMixerTarget({ x: .5, y: .5 })).toBe(true); }); await drain();
    act(() => current!.updateMixerTarget(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(60); }); await drain();
    const historyCalls = vi.mocked(api.saveRawHistory).mock.calls.length;
    await act(async () => { current!.cancelMixerTargetGesture(); await drain(); });
    expect(api.cancelRawMixerInteraction).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'mixer-cancel' }), 'b'.repeat(32));
    expect(vi.mocked(api.saveRawHistory)).toHaveBeenCalledTimes(historyCalls);
    expect(current?.mixerTargetActive).toBeNull(); expect(current?.mixerTargetValues).toEqual({}); expect(current?.locked).toBe(false);
  });
  it('cancels the active Mixer Native owner before switching photos', async () => {
    vi.useFakeTimers();
    vi.mocked(api.rawPreview).mockImplementation(async (doc, sequence, _signal, kind = 'after') => ({
      blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence, kind, scopeData: null,
      frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null },
    }));
    await render('mixer-depart'); await drain();
    act(() => current!.toggleMixerTarget('lum'));
    act(() => { expect(current!.beginMixerTarget({ x: .4, y: .6 })).toBe(true); }); await drain();
    await render('next-photo'); await drain();
    expect(api.cancelRawMixerInteraction).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'mixer-depart' }), 'b'.repeat(32));
    expect(vi.mocked(api.saveRawHistory).mock.calls.some(([request]) => request.operation?.kind === 'mixerTarget')).toBe(false);
    expect(current?.document?.assetId).toBe('next-photo');
  });
  it('reacquires native Before after renewal and revokes the previous generation URL', async () => {
    renewal();
    const readSettings = vi.mocked(api.readRawSettings).getMockImplementation()!;
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...await readSettings(doc),
      beforeKey: String(doc.generation).padStart(64, '0') }));
    vi.mocked(api.rawPreview).mockImplementation(async (doc, _serial, _signal, kind = 'after') => ({
      blob: new Blob(), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null, kind,
      ...(kind === 'before' ? { key: doc.beforeKey! } : {}) }));
    await render('a', true); await drain();
    const before = current?.beforeUrl;
    expect(before).toBeTruthy();
    act(() => { current!.changeControls({ 'light.exposure': 1 }); current!.flushControls(); }); await drain();
    expect(current?.document?.generation).toBe(2);
    expect(revokeURL).toHaveBeenCalledWith(before);
    expect(vi.mocked(api.rawPreview).mock.calls.filter(call => call[3] === 'before')).toHaveLength(2);
    expect(current?.beforeUrl).toBeTruthy(); expect(current?.beforeUrl).not.toBe(before);
    expect(current?.dirty).toBe(false);
  });
  it('saves a compound Reset before renewal and restores its WB, category state and History cursor', async () => {
    renewal();
    let saved: api.RawHistoryResult | undefined;
    vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), mutationAttempts: doc.generation === 1 ? 199 : 1,
      ...(saved ? { values: saved.values, sections: saved.sections, settingsFingerprint: saved.settingsFingerprint,
        recipeFingerprint: saved.recipeFingerprint, recipeRevision: saved.recipeRevision } : {}) }));
    vi.mocked(api.saveRawHistory).mockImplementation(async request => {
      if (request.action === 'initialize') return rawHistoryResult(request, saved ? { history: saved.history } : {});
      const next = { ...request.doc, revision: request.doc.revision + 1, mutationAttempts: 201,
        settingsFingerprint: '8'.repeat(64), recipeFingerprint: '8'.repeat(64), sections: { light: true, color: false, grading: true, effects: true, detail: true, optics: true, calibration: true },
        values: { ...request.doc.values, 'wb.temp': 4875, 'wb.tint': 13 } };
      saved = rawHistoryResult({ ...request, doc: next }, { history: { initialized: true, length: 1, cursor: 1, selectedStepId: request.saveId } });
      return saved;
    });
    await render('a'); await drain();
    act(() => current!.operate({ kind: 'sectionReset', metadata: { section: 'color' } })); await drain();
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
    expect(current?.document?.generation).toBe(2);
    expect(current?.settings?.sections.color).toBe(false);
    expect(current?.settings?.values['wb.temp']).toBe(4875);
    expect(current?.history?.cursor).toBe(1); expect(current?.locked).toBe(false); expect(current?.dirty).toBe(false);
  });
  async function threshold() {
    await render('a'); await drain();
    act(() => { current!.beginControls('light.exposure'); current!.changeControls({ 'light.exposure': 1 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); }); await drain();
    expect(current?.settings?.mutationAttempts).toBe(200);
  }
  it('pauses native changes during a drag at 200, flushes the final desired value and restores it after saving', async () => {
    vi.useFakeTimers(); const model = renewal(); await threshold();
    const old = current!;
    for (let i = 0; i < 300; i++) act(() => current!.changeControls({ 'light.exposure': i / 100 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); await drain();
    expect(api.setRawControls).toHaveBeenCalledOnce(); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    expect(current?.desired?.['light.exposure']).toBe(2.99);
    act(() => current!.flushControls()); await drain();
    expect(model.saved()?.doc.values['light.exposure']).toBe(2.99);
    expect(model.saved()?.doc.mutationAttempts).toBe(201);
    expect(current?.document?.generation).toBe(2); expect(current?.settings?.values['light.exposure']).toBe(2.99);
    expect(current?.dirty).toBe(false); expect(current?.locked).toBe(false);
    const count = vi.mocked(api.setRawControls).mock.calls.length;
    act(() => { old.changeControls({ 'light.exposure': 4 }); old.flushControls(); }); await drain();
    expect(api.setRawControls).toHaveBeenCalledTimes(count);
    expect(commitHistory.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.releaseRawWorkspace).mock.invocationCallOrder[0]);
    expect(revokeURL).toHaveBeenCalledWith('blob:raw-1');
  });
  it('can prepare departure at the threshold without a pointer-end event or a queue deadlock', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    act(() => current!.changeControls({ 'light.exposure': 3 }));
    await act(async () => { await current!.prepareSave(); }); await drain();
    expect(commitHistory.mock.calls[0][0].doc.values['light.exposure']).toBe(3);
    expect(current?.dirty).toBe(false); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  });
  it('keeps the old document and exact save request after saving fails, then retries before release', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    const save = commitHistory.getMockImplementation()!;
    commitHistory.mockRejectedValueOnce(new api.RawSaveError('raw_connection_failed', 'unknown'));
    act(() => current!.flushControls()); await drain();
    expect(current?.saveError).toBe('raw_connection_failed'); expect(current?.locked).toBe(true);
    expect(current?.document?.generation).toBe(1); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    const first = commitHistory.mock.calls[0][0];
    commitHistory.mockImplementation(save);
    await act(async () => { await current!.retrySave(); }); await drain();
    expect(commitHistory.mock.calls[1][0]).toEqual(first);
    expect(current?.document?.generation).toBe(2); expect(current?.regenerationError).toBeUndefined();
  });
  it('never creates a replacement while cleanup is pending and retries the same release owner', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    vi.mocked(api.releaseRawWorkspace).mockRejectedValueOnce(new api.RawApiError('raw_cache_cleanup_pending'));
    act(() => current!.flushControls()); await drain();
    expect(api.createRawWorkspace).toHaveBeenCalledOnce(); expect(current?.status).toBe('error');
    expect(current?.regenerationError).toBe('raw_cache_cleanup_pending');
    act(() => current!.retryRegeneration()); await drain();
    expect(vi.mocked(api.releaseRawWorkspace).mock.calls.slice(0, 2)).toEqual([['workspace-1'], ['workspace-1']]);
    expect(current?.document?.generation).toBe(2); expect(current?.locked).toBe(false);
  });
  it.each(['create', 'open', 'settings'] as const)(
    'keeps one regeneration owner and requires Retry after replacement %s fails', async stage => {
      vi.useFakeTimers(); renewal(); await threshold();
      if (stage === 'create') vi.mocked(api.createRawWorkspace).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
      if (stage === 'open') vi.mocked(api.openRawDocument).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
      if (stage === 'settings') vi.mocked(api.readRawSettings).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));

      act(() => current!.flushControls()); await drain();
      expect(current?.status).toBe('error'); expect(current?.regenerationError).toBe('raw_connection_failed');
      expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
      expect(api.openRawDocument).toHaveBeenCalledTimes(stage === 'create' ? 1 : 2);

      act(() => current!.retryRegeneration()); await drain();
      expect(current?.status).toBe('ready'); expect(current?.regenerationError).toBeUndefined();
      expect(current?.document?.generation).toBe(stage === 'create' ? 2 : 3);
      expect(current?.settings?.mutationAttempts).toBe(1);
      expect(api.createRawWorkspace).toHaveBeenCalledTimes(3);
      expect(api.openRawDocument).toHaveBeenCalledTimes(stage === 'create' ? 2 : 3);
      expect(api.releaseRawWorkspace).toHaveBeenCalledTimes(stage === 'create' ? 1 : 2);
    });
  it.each(['unmount', 'pagehide', 'Asset change'] as const)(
    'releases a Workspace created after %s during regeneration instead of leaking its owner', async departure => {
    vi.useFakeTimers(); renewal(); await threshold();
    const createGate = deferred<string>();
    vi.mocked(api.createRawWorkspace).mockImplementationOnce(() => createGate.promise);
    act(() => current!.flushControls()); await drain();
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
    expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);

    if (departure === 'unmount') await render(null);
    else if (departure === 'pagehide') await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    else await render('b');
    createGate.resolve('workspace-2'); await drain();
    expect(api.releaseRawWorkspace).toHaveBeenLastCalledWith('workspace-2');
    if (departure === 'Asset change') {
      expect(api.openRawDocument).toHaveBeenCalledTimes(2);
      expect(current?.document).toMatchObject({ assetId: 'b', workspaceId: 'workspace-3' });
    } else expect(api.openRawDocument).toHaveBeenCalledOnce();
  });
  it('releases rather than Closes when Asset changes during replacement Open, then opens the successor', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    const openGate = deferred<api.RawDocument>();
    vi.mocked(api.openRawDocument).mockImplementationOnce(() => openGate.promise);
    act(() => current!.flushControls()); await drain();
    expect(api.openRawDocument).toHaveBeenCalledTimes(2);
    await render('b');
    openGate.resolve({ workspaceId: 'workspace-2', assetId: 'a', handle: 'replacement-a', generation: 2,
      documentToken: 'replacement-token', revision: 1 });
    await drain();
    expect(api.closeRawDocument).not.toHaveBeenCalled();
    expect(api.releaseRawWorkspace).toHaveBeenCalledTimes(2);
    expect(current?.document?.assetId).toBe('b');
    expect(current?.document?.workspaceId).toBe('workspace-3');
  });
  it('waits for regeneration to settle before applying explicit Discard to its current Workspace', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    const openGate = deferred<api.RawDocument>();
    vi.mocked(api.openRawDocument).mockImplementationOnce(() => openGate.promise);
    vi.mocked(api.discardRawWorkspace).mockResolvedValue();
    act(() => current!.flushControls()); await drain();
    let discard!: Promise<void>;
    act(() => { discard = current!.discardChanges(); });
    await drain();
    expect(api.discardRawWorkspace).not.toHaveBeenCalled();

    openGate.resolve({ workspaceId: 'workspace-2', assetId: 'a', handle: 'replacement-a', generation: 2,
      documentToken: 'replacement-token', revision: 1 });
    await act(async () => { await discard; }); await drain();
    expect(api.discardRawWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace-2' });
    expect(api.closeRawDocument).not.toHaveBeenCalled();
    expect(current?.code).toBe('raw_document_closed');
  });
  it('does not accept default settings after a failed restore and keeps the saved recipe for retry', async () => {
    vi.useFakeTimers(); const model = renewal(); await threshold();
    const read = vi.mocked(api.readRawSettings).getMockImplementation()!;
    vi.mocked(api.readRawSettings).mockImplementationOnce(async doc => rawSettings(doc));
    act(() => current!.flushControls()); await drain();
    expect(model.saved()).toBeDefined(); expect(current?.status).toBe('error');
    expect(current?.regenerationError).toBe('raw_recipe_restore_mismatch');
    vi.mocked(api.readRawSettings).mockImplementation(read);
    act(() => current!.retryRegeneration()); await drain();
    expect(current?.document?.generation).toBe(3); expect(current?.settings?.values['light.exposure']).toBe(1);
  });
  it('does not publish a replacement Preview after switching to JPEG mid-renewal', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    const gate = deferred<api.RawFrame>(); vi.mocked(api.rawPreview).mockReturnValueOnce(gate.promise);
    act(() => current!.flushControls()); await drain();
    expect(current?.regenerating).toBe(false); await render(null);
    await act(async () => gate.resolve({ blob: new Blob(['stale']), width: 16, height: 12, epoch: 2, sequence: 1 , scopeData: null})); await drain();
    expect(current).toBeNull(); expect(createURL).toHaveBeenCalledTimes(2);
    expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
    expect(api.closeRawDocument).toHaveBeenCalledOnce();
  });
  it('waits for renewal save before allowing departure and rejects edits during renewal', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    const gate = deferred<void>(), save = commitHistory.getMockImplementation()!;
    commitHistory.mockImplementationOnce(async request => { await gate.promise; return save(request); });
    act(() => current!.flushControls()); await drain();
    expect(current?.regenerating).toBe(false); expect(current?.locked).toBe(true);
    let leaving!: Promise<void>;
    act(() => { current!.changeControls({ 'light.exposure': 4 }); leaving = current!.prepareSave(); });
    await drain(); expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    await act(async () => { gate.resolve(); await leaving; }); await drain();
    expect(current?.settings?.values['light.exposure']).toBe(1);
    expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
    act(() => current!.resumeEditing()); await drain();
    expect(current?.document?.generation).toBe(2); expect(current?.dirty).toBe(false);
    expect(api.setRawControls).toHaveBeenCalledOnce();
  });
  it('recovers a lost release acknowledgement only after the Backend confirms an empty owner', async () => {
    vi.useFakeTimers(); renewal(); await threshold();
    const release = vi.mocked(api.releaseRawWorkspace).getMockImplementation()!;
    vi.mocked(api.releaseRawWorkspace).mockImplementationOnce(async id => {
      await release(id); throw new api.RawApiError('raw_connection_failed');
    });
    act(() => current!.flushControls()); await drain();
    expect(api.createRawWorkspace).toHaveBeenCalledOnce(); expect(current?.status).toBe('error');
    vi.mocked(api.releaseRawWorkspace).mockRejectedValueOnce(new api.RawApiError('raw_workspace_conflict', 409));
    vi.mocked(api.rawWorkspaceEmpty).mockResolvedValueOnce(true);
    act(() => current!.retryRegeneration()); await drain();
    expect(api.rawWorkspaceEmpty).toHaveBeenCalledOnce(); expect(api.rawWorkspaceEmpty).toHaveBeenCalledWith('workspace-1');
    expect(current?.document?.generation).toBe(2);
    expect(current?.regenerationError).toBeUndefined();
  });
  it('serializes A to B to C to A with an in-flight import on the existing queue', async () => {
    renewal(); const gate = deferred<api.RawDocument>();
    vi.mocked(api.openRawDocument).mockReturnValueOnce(gate.promise);
    await render('a'); await drain(); await render('b'); await render('c'); await render('a');
    expect(api.openRawDocument).toHaveBeenCalledOnce();
    await act(async () => gate.resolve({ workspaceId: 'workspace-1', assetId: 'a', handle: 'old', generation: 1, documentToken: 'old', revision: 1 }));
    await drain();
    expect(current?.status).toBe('ready'); expect(current?.document?.assetId).toBe('a');
    expect(api.openRawDocument).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.releaseRawWorkspace).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.createRawWorkspace).mock.invocationCallOrder[1]);
  });
});

it('isolates crop display mode, drops delayed edit decode on exit, and disables normal sampling surfaces',async()=>{
  const crop:api.RawCrop={geometry:{rect:{x0:.2,y0:.2,x1:.8,y1:.8},angle:0},aspect:null,flip_h:false,flip_v:false};
  vi.mocked(api.rawPreview).mockImplementation(async(doc,_serial,_signal,_kind,target)=>({blob:new Blob(['png']),width:16,height:12,epoch:1,sequence:1, scopeData: null,quality:'full',
    frame:{geometryId:target?.mode==='crop-edit'?'e'.repeat(64):'a'.repeat(64),nativeWidth:4000,nativeHeight:3000,aspect:4/3,fullWidth:16,fullHeight:12,window:null},
    ...(target?.mode==='crop-edit'?{cropDisplay:{canonicalGeometry:{crop,orientation:'Normal'},bitmapSpace:'oriented-warped-unstraightened-flipped' as const,settingsFingerprint:doc.settingsFingerprint!}}:{})}));
  await render('a');await flush();
  await act(async()=>current!.crop.setMode(true));await flush();
  expect(current!.crop.active).toBe(true);expect(current!.crop.surface?.display.canonicalGeometry.crop).toEqual(crop);
  expect(current!.pickAvailable).toBe(false);expect(current!.beforeAvailable).toBe(false);expect(current!.regionDisplay).toBeUndefined();
  const delayed=deferred<void>();decode=()=>delayed.promise;
  await act(async()=>current!.viewChanged());await flush();
  await act(async()=>current!.crop.setMode(false));decode=async()=>{};
  await act(async()=>delayed.resolve());await flush();
  expect(current!.crop.active).toBe(false);expect(current!.crop.surface).toBeUndefined();
  expect(current!.frame?.geometryId).toBe('a'.repeat(64));
  expect(vi.mocked(api.rawPreview).mock.calls.at(-1)?.[4]?.mode).toBe('whole');
});

it('rejects a retained old category callback after Asset replacement',async()=>{
 await render('a');await flush();const old=current!.crop.setMode;await render('b');await flush();
 await expect(old(true)).rejects.toThrow('raw_document_closed');expect(current!.crop.active).toBe(false);
});

it('flushes an unsaved scalar gesture before entering Crop without recreating the Native document',async()=>{
 await render('a');await flush();
 await act(async()=>{current!.beginControls('light.exposure');current!.changeControls({'light.exposure':1.25});});
 await act(async()=>current!.crop.setMode(true));await flush();
 expect(current!.crop.active).toBe(true);expect(current!.settings!.values['light.exposure']).toBe(1.25);
 expect(api.openRawDocument).toHaveBeenCalledOnce();expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
 expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([r])=>r.action==='commit')).toHaveLength(1);
});

it('rejects retained Crop mutation callbacks after returning to Develop on the same document',async()=>{
 await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();const old=current!.crop;
 await act(async()=>current!.crop.setMode(false));await flush();
 await expect(old.begin()).rejects.toThrow('raw_busy');
 await expect(old.operate({type:'rotateRight',params:{}})).rejects.toThrow('raw_busy');
 expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([r])=>r.action==='operate')).toHaveLength(0);
});

it.each(['drag','straighten'] as const)('retains paired crop pixels through %s ACK and a delayed final Preview, with immediate provisional feedback',async(type)=>{
 const initial:api.RawCrop={geometry:{rect:{x0:.2,y0:.2,x1:.8,y1:.8},angle:0},aspect:null,flip_h:false,flip_v:false};
 vi.mocked(api.readRawSettings).mockImplementation(async doc=>({...rawSettings(doc),crop:structuredClone(initial),orientation:'Normal'}));
 vi.mocked(api.beginRawGeometry).mockImplementation(async(doc,id)=>({...doc,gestureId:id,sequence:-1}));
 const ack=deferred<void>(),preview=deferred<void>();let hold=false;
 const frame=(doc:api.RawDocument,target?:api.RawDisplayTarget):api.RawFrame=>({blob:new Blob(['png']),width:16,height:12,epoch:1,sequence:1, scopeData: null,
  frame:{geometryId:target?.mode==='crop-edit'?'e'.repeat(64):'a'.repeat(64),nativeWidth:4000,nativeHeight:3000,aspect:4/3,fullWidth:16,fullHeight:12,window:null},
  ...(target?.mode==='crop-edit'?{cropDisplay:{canonicalGeometry:{crop:structuredClone((doc as api.RawSettings).crop!),orientation:'Normal'},settingsFingerprint:doc.settingsFingerprint!,bitmapSpace:'oriented-warped-unstraightened-flipped'}}:{})});
 vi.mocked(api.rawPreview).mockImplementation(async(doc,_n,_signal,_kind,target)=>{if(hold)await preview.promise;return frame(doc,target);});
 vi.mocked(api.updateRawGeometry).mockImplementation(async(doc,id,sequence,operation)=>{
  if(sequence===0)await ack.promise;
  return {...doc as api.RawSettings,revision:doc.revision+1,settingsFingerprint:String(sequence+2000).padStart(64,'0'),gestureId:id,sequence,
   crop:{...initial,geometry:{rect:{x0:.31,y0:.31,x1:.69,y1:.69},angle:operation.type==='straighten'?operation.params.angle:0}}};
 });
 await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();
 const snapshot=current!.crop.surface!,before=vi.mocked(api.rawPreview).mock.calls.length;hold=true;
 await act(async()=>current!.crop.begin(type));
 const intent=(n:number):api.RawGeometryOperation=>type==='straighten'?{type:'straighten',params:{angle:n}}:{type:'drag',params:{handle:'move',from:[.5,.5],to:[.5+n/1000,.5],start:[.2,.2,.8,.8]}};
 await act(async()=>current!.crop.update(intent(1)));await flush();
 await act(async()=>{for(let n=2;n<=45;n++)current!.crop.update(intent(n));});
 expect(current!.crop.surface).toBe(snapshot);expect(current!.crop.presentation?.phase).toBe('provisional');
 expect(current!.settings!.crop).toEqual(initial);
 expect(type==='straighten'?current!.crop.presentation!.crop.geometry.angle:current!.crop.presentation!.crop.geometry.rect.x0).toBeCloseTo(type==='straighten'?45:.245);
 expect(api.rawPreview).toHaveBeenCalledTimes(before);
 await act(async()=>ack.resolve());await flush();
 expect(current!.document!.revision).toBe(snapshot.doc.revision);expect(current!.crop.surface).toBe(snapshot);
 expect(snapshot.display.canonicalGeometry.crop).toEqual(initial);expect(api.rawPreview).toHaveBeenCalledTimes(before);
 expect(api.updateRawGeometry).not.toHaveBeenCalled();
 await act(async()=>current!.crop.end());await flush();
 expect(current!.crop.presentation?.phase).toBe('readback');expect(current!.crop.presentation?.crop.geometry.rect.x0).toBe(.31);
 expect(current!.crop.surface?.url).toBe(snapshot.url);expect(revokeURL).not.toHaveBeenCalledWith(snapshot.url);
 expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([r])=>r.action==='commit')).toHaveLength(1);
 await act(async()=>preview.resolve());await flush();
 expect(current!.crop.surface?.url).not.toBe(snapshot.url);expect(current!.crop.surface!.display.canonicalGeometry.crop).toEqual(current!.settings!.crop);
 expect(current!.crop.surface!.doc.settingsFingerprint).toBe(current!.settings!.settingsFingerprint);expect(current!.crop.presentation).toBeUndefined();
 expect(revokeURL.mock.calls.filter(([u])=>u===snapshot.url)).toHaveLength(1);
});

it.each(['mutation','commit','preview'] as const)('keeps a coherent Crop snapshot and drops provisional state on %s failure',async(failure)=>{
 const initial:api.RawCrop={geometry:{rect:{x0:.2,y0:.2,x1:.8,y1:.8},angle:0},aspect:null,flip_h:false,flip_v:false};
 vi.mocked(api.readRawSettings).mockImplementation(async doc=>({...rawSettings(doc),crop:structuredClone(initial),orientation:'Normal'}));
 vi.mocked(api.beginRawGeometry).mockImplementation(async(doc,id)=>({...doc,gestureId:id,sequence:-1}));
 vi.mocked(api.rawPreview).mockImplementation(async(doc,_n,_s,_kind,target)=>({blob:new Blob(['png']),width:16,height:12,epoch:1,sequence:1, scopeData: null,frame:{geometryId:'e'.repeat(64),nativeWidth:4000,nativeHeight:3000,aspect:4/3,fullWidth:16,fullHeight:12,window:null},
  ...(target?.mode==='crop-edit'?{cropDisplay:{canonicalGeometry:{crop:structuredClone((doc as api.RawSettings).crop!),orientation:'Normal'},settingsFingerprint:doc.settingsFingerprint!,bitmapSpace:'oriented-warped-unstraightened-flipped' as const}}:{})}));
 vi.mocked(api.updateRawGeometry).mockReset().mockImplementation(async(doc,id,sequence)=>{if(failure==='mutation')throw new api.RawApiError('raw_connection_failed');
  return {...doc as api.RawSettings,revision:doc.revision+1,settingsFingerprint:'f'.repeat(64),crop:{...initial,geometry:{...initial.geometry,angle:20}},gestureId:id,sequence};});
 await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();const snapshot=current!.crop.surface!,saved=current!.settings!;
 if(failure==='commit')commitHistory.mockRejectedValueOnce(new api.RawSaveError('raw_history_save_failed','unknown'));
 if(failure==='preview')vi.mocked(api.rawPreview).mockRejectedValue(new api.RawApiError('raw_connection_failed'));
 await act(async()=>current!.crop.begin('straighten'));await act(async()=>current!.crop.update({type:'straighten',params:{angle:20}}));await flush();
 await act(async()=>{try{await current!.crop.end();}catch{}});await flush();
 expect(current!.crop.surface).toBe(snapshot);expect(snapshot.display.canonicalGeometry.crop).toEqual(initial);expect(revokeURL).not.toHaveBeenCalledWith(snapshot.url);
 if(failure==='preview'){expect(current!.crop.presentation?.phase).toBe('readback');expect(current!.displayError).toBe('raw_connection_failed');}
 else {expect(current!.crop.presentation).toBeUndefined();expect(current!.saveError).toBeTruthy();
  vi.mocked(api.readRawSettings).mockResolvedValue({...saved,revision:4});vi.mocked(api.recoverRawGeometry).mockResolvedValue({...saved,revision:5});
  await act(async()=>current!.crop.recover());await flush();expect(current!.settings!.crop).toEqual(initial);expect(api.updateRawGeometry).toHaveBeenCalledOnce();}
});

function cropVisualFixture(){
 const crop:api.RawCrop={geometry:{rect:{x0:.2,y0:.2,x1:.8,y1:.8},angle:0},aspect:null,flip_h:false,flip_v:false};
 vi.mocked(api.readRawSettings).mockImplementation(async doc=>({...rawSettings(doc),crop,orientation:'Normal'}));
 vi.mocked(api.beginRawGeometry).mockImplementation(async(doc,id)=>({...doc,gestureId:id,sequence:-1}));
 vi.mocked(api.updateRawGeometry).mockImplementation(async(doc,id,sequence,op)=>({...doc as api.RawSettings,revision:doc.revision+1,settingsFingerprint:'f'.repeat(64),crop:{...crop,geometry:{...crop.geometry,angle:op.type==='straighten'?op.params.angle:0}},gestureId:id,sequence}));
 vi.mocked(api.rawPreview).mockImplementation(async(doc,_n,_signal,_kind,target)=>({blob:new Blob(['png']),width:16,height:12,epoch:1,sequence:1, scopeData: null,
  frame:{geometryId:'e'.repeat(64),nativeWidth:4000,nativeHeight:3000,aspect:4/3,fullWidth:16,fullHeight:12,window:null},...(target?.mode==='crop-edit'?{cropDisplay:{settingsFingerprint:doc.settingsFingerprint!,canonicalGeometry:{crop:structuredClone((doc as api.RawSettings).crop!),orientation:'Normal'},bitmapSpace:'oriented-warped-unstraightened-flipped' as const}}:{})}));
 return crop;
}
it('pins the gesture bitmap before Native begin so an older decode cannot replace its source',async()=>{
 cropVisualFixture();await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();
 const snapshot=current!.crop.surface!,late=deferred<void>();decode=()=>late.promise;
 await act(async()=>current!.retryPreview());await flush();
 await act(async()=>current!.crop.begin('straighten'));await act(async()=>current!.crop.update({type:'straighten',params:{angle:20}}));await flush();
 await act(async()=>late.resolve());await flush();
 expect(current!.crop.surface).toBe(snapshot);expect(current!.crop.presentation?.crop.geometry.angle).toBe(20);expect(revokeURL).not.toHaveBeenCalledWith(snapshot.url);
 decode=async()=>{};await act(async()=>current!.crop.end());await flush();
});
it('does not authorize old pixels from matching public controls after a History restore changes the full fingerprint',async()=>{
 const crop=cropVisualFixture();await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();const snapshot=current!.crop.surface!;
 await act(async()=>current!.crop.begin('straighten'));await act(async()=>current!.crop.update({type:'straighten',params:{angle:20}}));await flush();
 const gate=deferred<void>(),renderPreview=vi.mocked(api.rawPreview).getMockImplementation()!;
 vi.mocked(api.rawPreview).mockImplementation(async(...args)=>{await gate.promise;return renderPreview(...args);});
 await act(async()=>current!.crop.end());await flush();expect(current!.crop.presentation?.phase).toBe('readback');
 commitHistory.mockImplementation(async request=>rawHistoryResult({...request,doc:{...request.doc,revision:request.doc.revision+1,settingsFingerprint:'c'.repeat(64),crop}}, {history:{initialized:true,cursor:0,length:1,selectedStepId:null}}));
 await act(async()=>current!.undo());await flush();
 expect(current!.crop.surface).toBe(snapshot);expect(current!.crop.presentation).toBeUndefined();expect(current!.crop.canStart).toBe(false);
 await act(async()=>gate.resolve());await flush();expect(current!.crop.surface!.doc.settingsFingerprint).toBe('c'.repeat(64));expect(current!.crop.canStart).toBe(true);
});

it.each([199,200,255,256])('renews safely around %s attempts and preserves Crop/History identity across the next Drop',async(attempts)=>{
 const crop=cropVisualFixture();let generation=1,saved:api.RawHistoryResult|undefined;
 vi.mocked(api.openRawDocument).mockImplementation(async(workspaceId,assetId)=>({workspaceId,assetId,handle:'h'+generation,generation,documentToken:'t'+generation,revision:1}));
 vi.mocked(api.readRawSettings).mockImplementation(async doc=>({...rawSettings(doc),crop,orientation:'Normal',mutationAttempts:doc.generation===1?attempts:0,
  settingsFingerprint:saved?.settingsFingerprint ?? '1'.padStart(64,'0'),recipeRevision:saved?.recipeRevision??0,recipeFingerprint:saved?.recipeFingerprint??null}));
 vi.mocked(api.saveRawHistory).mockImplementation(async request=>{saved=rawHistoryResult(request,request.action==='initialize' && saved?{history:saved.history}:{});return saved;});
 vi.mocked(api.releaseRawWorkspace).mockImplementation(async()=>{generation++;});
 vi.mocked(api.updateRawGeometry).mockImplementation(async(doc,id,sequence,op)=>({...doc as api.RawSettings,revision:doc.revision+1,mutationAttempts:(doc as api.RawSettings).mutationAttempts+1,settingsFingerprint:'f'.repeat(64),gestureId:id,sequence,crop:{...crop,geometry:{...crop.geometry,angle:op.type==='straighten'?op.params.angle:0}}}));
 await render('a');for(let n=0;n<4;n++)await flush();
 if(attempts>=200){expect(current!.document!.generation).toBe(2);expect(current!.settings!.mutationAttempts).toBe(0);}
 await act(async()=>current!.crop.setMode(true));await flush();
 await act(async()=>current!.crop.begin('straighten'));await act(async()=>{for(let n=0;n<100;n++)current!.crop.update({type:'straighten',params:{angle:n*.4}});});
 expect(api.updateRawGeometry).not.toHaveBeenCalled();await act(async()=>current!.crop.end());for(let n=0;n<4;n++)await flush();
 expect(api.updateRawGeometry).toHaveBeenCalledOnce();expect(current!.document!.generation).toBe(2);expect(current!.crop.active).toBe(true);expect(current!.locked).toBe(false);
});
it('discards a local unsent Crop gesture on unexpected unmount without Native update or commit',async()=>{
 cropVisualFixture();vi.mocked(api.recoverRawGeometry).mockImplementation(async doc=>doc);
 await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();
 await act(async()=>current!.crop.begin('straighten'));await act(async()=>current!.crop.update({type:'straighten',params:{angle:30}}));
 await act(async()=>root.unmount());for(let n=0;n<3;n++)await flush();
 expect(api.updateRawGeometry).not.toHaveBeenCalled();expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([r])=>r.action==='commit')).toHaveLength(0);expect(api.releaseRawWorkspace).toHaveBeenCalledOnce();
});

it('uses the Backend discard barrier without waiting for a lost Drop response and prevents a later History write',async()=>{
 cropVisualFixture();vi.mocked(api.discardRawWorkspace).mockResolvedValue();
 const reply=deferred<api.RawGeometryGesture>();vi.mocked(api.updateRawGeometry).mockImplementation(()=>reply.promise);
 await render('a');await flush();await act(async()=>current!.crop.setMode(true));await flush();
 await act(async()=>current!.crop.begin('straighten'));await act(async()=>current!.crop.update({type:'straighten',params:{angle:20}}));
 const saved=current!.settings!;let end!:Promise<void>;await act(async()=>{end=current!.crop.end().catch(()=>{});});await flush();
 await act(async()=>current!.discardChanges());expect(api.discardRawWorkspace).toHaveBeenCalledWith({workspaceId:'workspace'});
 await act(async()=>{reply.resolve({...saved,revision:saved.revision+1,settingsFingerprint:'f'.repeat(64),gestureId:'g',sequence:0});await end;});await flush();
 expect(vi.mocked(api.saveRawHistory).mock.calls.filter(([r])=>r.action==='commit')).toHaveLength(0);
});


it('displays Full Whole Frame without diagnostics and releases its URL on departure', async () => {
  const frame = { geometryId: 'a'.repeat(64), nativeWidth: 6000, nativeHeight: 4500, aspect: 4 / 3,
    fullWidth: 16, fullHeight: 12, window: null };
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12,
    epoch: 1, sequence: 1, scopeData: null, kind: 'after', quality: 'full', frame });
  await render('a'); await flush();
  expect(current).toMatchObject({ status: 'ready', width: 16, height: 12, quality: 'full', frame });
  const url = current!.url!;
  expect(host.textContent).toContain(url);
  await render(null); await flush();
  expect(revokeURL).toHaveBeenCalledWith(url);
});

it('keeps a conflicting Point Color release owner and retries the same ID on a later open', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockResolvedValue();
  let created = 0, releaseAttempts = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => `pc-retry-${++created}`);
  vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => {
    if (id === 'pc-retry-1' && releaseAttempts++ < 4) throw new api.RawApiError('raw_workspace_conflict', 409);
  });
  vi.mocked(api.rawWorkspaceEmpty).mockImplementation(async () => false);
  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  await remount('b');
  expect(api.cancelRawPointColorInteraction).toHaveBeenCalledOnce();
  expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'pc-retry-1')).toHaveLength(4);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([id]) => id.startsWith('pc-retry-'))).toHaveLength(1);
  expect(current).toMatchObject({ assetId: 'b', status: 'error', code: 'raw_workspace_conflict' });

  await remount('c');
  expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'pc-retry-1')).toHaveLength(5);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([id]) => id.startsWith('pc-retry-'))).toHaveLength(2);
  expect(current?.assetId).toBe('c');
});

it.each([
  ['raw_connection_failed', undefined], ['raw_workspace_conflict', 409], ['raw_request_failed', 503],
] as const)('opens the successor when %s release failure is confirmed empty', async (code, status) => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockResolvedValue();
  let created = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => `pc-empty-${++created}`);
  vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => {
    if (id === 'pc-empty-1') throw new api.RawApiError(code, status);
  });
  vi.mocked(api.rawWorkspaceEmpty).mockImplementation(async id => id === 'pc-empty-1');
  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  await remount('b');
  expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'pc-empty-1')).toHaveLength(1);
  expect(vi.mocked(api.rawWorkspaceEmpty).mock.calls.filter(([id]) => id === 'pc-empty-1')).toHaveLength(1);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([id]) => id.startsWith('pc-empty-'))).toHaveLength(2);
  expect(current?.document?.assetId).toBe('b');
});

it('retries a pre-send Point Color release failure once with the same workspace ID', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockResolvedValue();
  let created = 0, releaseAttempts = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => `pc-pre-send-${++created}`);
  vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => {
    if (id === 'pc-pre-send-1' && releaseAttempts++ === 0) throw new api.RawApiError('raw_connection_failed');
  });
  vi.mocked(api.rawWorkspaceEmpty).mockImplementation(async id => id !== 'pc-pre-send-1');
  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  await remount('b');
  expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'pc-pre-send-1')).toHaveLength(2);
  expect(vi.mocked(api.rawWorkspaceEmpty).mock.calls.filter(([id]) => id === 'pc-pre-send-1')).toHaveLength(1);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([id]) => id.startsWith('pc-pre-send-'))).toHaveLength(2);
  expect(current?.document?.assetId).toBe('b');
});

it('retains the release owner when status lookup fails and retries it on a later open', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  let created = 0;
  let releaseAttempts = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => `pc-query-${++created}`);
  vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => {
  if (id === 'pc-query-1' && releaseAttempts++ < 2)
      throw new api.RawApiError('raw_connection_failed');
  });
  vi.mocked(api.rawWorkspaceEmpty).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'))
    .mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  await remount('b');
  expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'pc-query-1')).toHaveLength(2);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([id]) => id.startsWith('pc-query-'))).toHaveLength(1);
  expect(current).toMatchObject({ assetId: 'b', status: 'error' });

  await remount('c');
  expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'pc-query-1')).toHaveLength(3);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([id]) => id.startsWith('pc-query-'))).toHaveLength(2);
  expect(current?.document?.assetId).toBe('c');
});

it.each((['discard', 'create', 'open', 'settings'] as const).flatMap(stage =>
  (['unmountWhileWaiting', 'switchAtCompletion'] as const).map(timing => [stage, timing] as const)))
  ('transfers Recovery ownership after %s when the hook %s', async (stage, timing) => {
    const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
      range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
    const sourceDoc: api.RawDocument = { workspaceId: 'source-ws', assetId: 'a', handle: 'source-handle', generation: 1,
      documentToken: 'source-token', revision: 1 };
    const recoveryDoc: api.RawDocument = { workspaceId: 'recovery-ws', assetId: 'a', handle: 'recovery-handle', generation: 2,
      documentToken: 'recovery-token', revision: 1 };
    const nextDoc: api.RawDocument = { workspaceId: 'next-ws', assetId: 'b', handle: 'next-handle', generation: 1,
      documentToken: 'next-token', revision: 1 };
    const discardGate = deferred<void>(), createGate = deferred<string>(), openGate = deferred<api.RawDocument>();
    const settingsGate = deferred<api.RawSettings>(), releaseGate = deferred<void>();
    let createCount = 0;
    vi.mocked(api.createRawWorkspace).mockImplementation(async () => {
      createCount++;
      if (createCount === 1) return 'source-ws';
      if (stage === 'discard') return 'next-ws';
      if (createCount === 2) return stage === 'create' ? createGate.promise : 'recovery-ws';
      return 'next-ws';
    });
    vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => {
      if (workspaceId === 'source-ws') return sourceDoc;
      if (workspaceId === 'recovery-ws') {
        if (assetId === 'b') return { ...nextDoc, workspaceId };
        return stage === 'open' ? openGate.promise : recoveryDoc;
      }
      return nextDoc;
    });
    let settingsCalls = 0;
    vi.mocked(api.readRawSettings).mockImplementation(async doc => {
      settingsCalls++;
      if (doc.workspaceId === 'recovery-ws' && doc.assetId === 'a' && stage === 'settings') return settingsGate.promise;
      return { ...rawSettings(doc), point_colors: doc.workspaceId === 'source-ws' ? [pointColor] : [] };
    });
    vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12,
      epoch: 1, sequence: 1, scopeData: null, frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
        aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null } });
    vi.mocked(api.cancelRawPointColorInteraction).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
    vi.mocked(api.discardRawWorkspace).mockImplementation(async () => stage === 'discard' ? discardGate.promise : undefined);
    vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => id === 'recovery-ws' ? releaseGate.promise : undefined);

    await render('a'); await flush();
    act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
    await flush();
    act(() => current!.cancelPointColorInteraction());
    await flush();
    expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
    if (stage === 'create') expect(vi.mocked(api.createRawWorkspace)).toHaveBeenCalledTimes(2);
    if (stage === 'open') expect(vi.mocked(api.openRawDocument)).toHaveBeenCalledTimes(2);
    if (stage === 'settings') expect(settingsCalls).toBe(2);

    const resolveStage = () => {
      if (stage === 'discard') discardGate.resolve();
      if (stage === 'create') createGate.resolve('recovery-ws');
      if (stage === 'open') openGate.resolve(recoveryDoc);
      if (stage === 'settings') settingsGate.resolve({ ...rawSettings(recoveryDoc), point_colors: [] });
    };
    if (timing === 'unmountWhileWaiting') {
      await render(null);
      resolveStage();
    } else {
      await act(async () => { resolveStage(); root.render(<Harness id="b" />); });
    }
    await flush();

    if (stage !== 'discard') {
      if (stage === 'settings' && timing === 'switchAtCompletion') {
        expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'recovery-ws')).toHaveLength(0);
        expect(vi.mocked(api.closeRawDocument).mock.calls.map(([doc]) => doc.handle)).toEqual(['recovery-handle']);
        expect(vi.mocked(api.openRawDocument).mock.calls.filter(([, assetId]) => assetId === 'b')).toHaveLength(1);
      } else {
        expect(vi.mocked(api.releaseRawWorkspace).mock.calls.filter(([id]) => id === 'recovery-ws')).toHaveLength(1);
        expect(vi.mocked(api.openRawDocument).mock.calls.filter(([, assetId]) => assetId === 'b')).toHaveLength(0);
        if (timing === 'unmountWhileWaiting') { await render('b'); await flush(); }
        await act(async () => { releaseGate.resolve(); }); await flush();
      }
    } else if (timing === 'unmountWhileWaiting') {
      await render('b'); await flush();
    }

    expect(current?.document?.assetId).toBe('b');
    expect(vi.mocked(api.openRawDocument).mock.calls.filter(([, assetId]) => assetId === 'b')).toHaveLength(1);
    const expectedWorkspace = stage === 'settings' && timing === 'switchAtCompletion' ? 'recovery-ws' : 'next-ws';
    expect(vi.mocked(api.openRawDocument).mock.calls.find(([, assetId]) => assetId === 'b')?.[0]).toBe(expectedWorkspace);
    if (stage === 'settings' && timing === 'switchAtCompletion') {
      await act(async () => root.unmount()); await flush();
      releaseGate.resolve(); await flush();
    }
  });

it.each([['raw_connection_failed', undefined], ['raw_workspace_conflict', 409], ['raw_request_failed', 503]] as const)
  ('reconciles a Recovery discard %s before opening the next document when Backend is empty', async (code, status) => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  const sourceDoc: api.RawDocument = { workspaceId: 'recovery-source', assetId: 'a', handle: 'source-handle', generation: 1,
    documentToken: 'source-token', revision: 1 };
  const nextDoc: api.RawDocument = { workspaceId: 'recovery-next', assetId: 'c', handle: 'next-handle', generation: 1,
    documentToken: 'next-token', revision: 1 };
  const discardGate = deferred<void>(), emptyGate = deferred<boolean>();
  let created = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => ++created === 1 ? 'recovery-source' : 'recovery-next');
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => workspaceId === 'recovery-source'
    ? sourceDoc : { ...nextDoc, workspaceId, assetId });
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    point_colors: doc.workspaceId === 'recovery-source' ? [pointColor] : [] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
  vi.mocked(api.discardRawWorkspace).mockImplementationOnce(async request => {
    expect(request).toEqual({ workspaceId: 'recovery-source' });
    return discardGate.promise;
  });
  vi.mocked(api.rawWorkspaceEmpty).mockImplementationOnce(async workspaceId => {
    expect(workspaceId).toBe('recovery-source');
    return emptyGate.promise;
  });

  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  act(() => current!.cancelPointColorInteraction()); await flush();
  expect(api.discardRawWorkspace).toHaveBeenCalledOnce();

  await render(null);
  // Model a successful Backend discard whose HTTP acknowledgement was lost.
  discardGate.reject(new api.RawApiError(code, status));
  await flush();
  expect(api.rawWorkspaceEmpty).not.toHaveBeenCalled();

  await render('b'); await flush();
  expect(api.rawWorkspaceEmpty).toHaveBeenCalledOnce();
  expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
  expect(api.openRawDocument).not.toHaveBeenCalledWith('recovery-next', 'b');
  await render('c'); await flush();
  expect(api.rawWorkspaceEmpty).toHaveBeenCalledOnce();
  expect(api.createRawWorkspace).toHaveBeenCalledOnce();

  emptyGate.resolve(true);
  await flush();
  expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
  expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
  expect(api.openRawDocument).toHaveBeenCalledWith('recovery-next', 'c');
  expect(current?.document?.assetId).toBe('c');
});

it('retries an uncertain Recovery discard only for its original workspace after confirming it remains occupied', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  let created = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => ++created === 1 ? 'recovery-source' : 'recovery-next');
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    point_colors: doc.workspaceId === 'recovery-source' ? [pointColor] : [] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
  const discardGate = deferred<void>();
  vi.mocked(api.discardRawWorkspace).mockImplementationOnce(() => discardGate.promise).mockResolvedValueOnce();
  vi.mocked(api.rawWorkspaceEmpty).mockResolvedValueOnce(false);

  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  act(() => current!.cancelPointColorInteraction()); await flush();
  await render(null);
  discardGate.reject(new api.RawApiError('raw_connection_failed'));
  await flush();

  await render('b'); await flush();
  expect(api.rawWorkspaceEmpty).toHaveBeenCalledWith('recovery-source');
  expect(vi.mocked(api.discardRawWorkspace).mock.calls.map(([request]) => request)).toEqual([
    { workspaceId: 'recovery-source' }, { workspaceId: 'recovery-source' },
  ]);
  expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
  expect(current?.document?.assetId).toBe('b');
});

it('retains a Recovery discard owner after status lookup failure for a later open to reconcile', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  let created = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => ++created === 1 ? 'recovery-source' : 'recovery-next');
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    point_colors: doc.workspaceId === 'recovery-source' ? [pointColor] : [] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
  const discardGate = deferred<void>();
  vi.mocked(api.discardRawWorkspace).mockImplementationOnce(() => discardGate.promise);
  vi.mocked(api.rawWorkspaceEmpty).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'))
    .mockResolvedValueOnce(true);

  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  act(() => current!.cancelPointColorInteraction()); await flush();
  await render(null);
  discardGate.reject(new api.RawApiError('raw_connection_failed'));
  await flush();

  await render('b'); await flush();
  expect(api.rawWorkspaceEmpty).toHaveBeenNthCalledWith(1, 'recovery-source');
  expect(api.createRawWorkspace).toHaveBeenCalledOnce();
  await render('c'); await flush();
  expect(api.rawWorkspaceEmpty).toHaveBeenNthCalledWith(2, 'recovery-source');
  expect(api.discardRawWorkspace).toHaveBeenCalledOnce();
  expect(api.createRawWorkspace).toHaveBeenCalledTimes(2);
  expect(current?.document?.assetId).toBe('c');
});

it('retains a stale Recovery workspace owner after an uncertain release until a later open confirms empty', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  const sourceDoc: api.RawDocument = { workspaceId: 'recovery-source', assetId: 'a', handle: 'source-handle', generation: 1,
    documentToken: 'source-token', revision: 1 };
  const nextDoc: api.RawDocument = { workspaceId: 'recovery-next', assetId: 'b', handle: 'next-handle', generation: 1,
    documentToken: 'next-token', revision: 1 };
  const createGate = deferred<string>();
  let created = 0, releases = 0, confirmations = 0;
  vi.mocked(api.createRawWorkspace).mockImplementation(async () => {
    created++;
    return created === 1 ? 'recovery-source' : created === 2 ? createGate.promise : 'recovery-next';
  });
  vi.mocked(api.openRawDocument).mockImplementation(async (workspaceId, assetId) => workspaceId === 'recovery-source'
    ? sourceDoc : nextDoc);
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc),
    point_colors: doc.workspaceId === 'recovery-source' ? [pointColor] : [] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12,
    epoch: 1, sequence: 1, scopeData: null, frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000,
      aspect: 4/3, fullWidth: 16, fullHeight: 12, window: null } });
  vi.mocked(api.cancelRawPointColorInteraction).mockRejectedValueOnce(new api.RawApiError('raw_connection_failed'));
  vi.mocked(api.discardRawWorkspace).mockResolvedValue();
  vi.mocked(api.releaseRawWorkspace).mockImplementation(async id => {
    if (id !== 'recovery-stale') return;
    releases++;
    if (releases <= 3) throw new api.RawApiError('raw_workspace_conflict', 409);
  });
  vi.mocked(api.rawWorkspaceEmpty).mockImplementation(async id => {
    expect(id).toBe('recovery-stale');
    confirmations++;
    return confirmations === 3;
  });

  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  act(() => current!.cancelPointColorInteraction()); await flush();
  expect(vi.mocked(api.createRawWorkspace)).toHaveBeenCalledTimes(2);
  await render('b');
  createGate.resolve('recovery-stale');
  await flush();
  expect(releases).toBe(3);
  expect(confirmations).toBe(3);
  expect(vi.mocked(api.openRawDocument).mock.calls.filter(([, assetId]) => assetId === 'b')).toHaveLength(1);
  expect(current?.document?.assetId).toBe('b');
});

it('keeps a Point Color owner at the saving boundary when History outcome is unknown', async () => {
  const pointColor = { lum: .5, chroma: .1, hue: 20, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
    range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
  vi.mocked(api.readRawSettings).mockImplementation(async doc => ({ ...rawSettings(doc), point_colors: [pointColor] }));
  vi.mocked(api.rawPreview).mockResolvedValue({ blob: new Blob(['png']), width: 16, height: 12, epoch: 1, sequence: 1, scopeData: null,
    quality: 'draft', interactionId: 'd'.repeat(32), interactionSequence: 1,
    frame: { geometryId: 'a'.repeat(64), nativeWidth: 4000, nativeHeight: 3000, aspect: 4/3,
      fullWidth: 16, fullHeight: 12, window: null } });
  await render('a'); await flush();
  act(() => { expect(current!.beginPointColorInteraction('pointColor.0.hueShift', 0)).toBe(true); });
  await flush();
  act(() => current!.updatePointColorInteraction(38));
  await new Promise(resolve => setTimeout(resolve, 60)); await flush();
  commitHistory.mockRejectedValueOnce(new api.RawSaveError('raw_connection_failed', 'unknown'));
  act(() => current!.finishPointColorInteraction()); await flush();
  await render('b'); await flush();
  expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  expect(api.rawWorkspaceEmpty).not.toHaveBeenCalled();
  expect(api.openRawDocument).toHaveBeenCalledOnce();
  expect(current).toMatchObject({ assetId: 'b', status: 'error' });

  await render('c'); await flush();
  expect(api.releaseRawWorkspace).not.toHaveBeenCalled();
  expect(api.openRawDocument).toHaveBeenCalledOnce();
});
