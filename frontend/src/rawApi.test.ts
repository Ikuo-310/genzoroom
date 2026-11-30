// @vitest-environment jsdom
import { LIGHTCRAFT_ENGINE } from './lightcraftEngine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRawWorkspace,closeRawDocument,abortRawWorkspaceRequests,discardRawWorkspace, rawCapability, rawPreview, beginRawCurveInteraction, cancelRawCurveInteraction, updateRawTargetedCurve, beginRawMixerInteraction, beginRawPointColorInteraction, updateRawMixerInteraction, cancelRawMixerInteraction, endRawMixerInteraction, readRawDocument, readRawSettings, readRawCopySettings, setRawControls, saveRawHistory, readRawHistory, rawWorkspaceEmpty,
  RAW_CONTROL_IDS, RAW_HISTORY_CONTROL_IDS, RAW_COPY_SETTING_IDS, RAW_DEFAULT_COPY_SETTING_IDS, type RawDocument, type RawHistoryRequest, type RawHistoryOperation, validRawCurve, validRawCurveInput } from './rawApi';
import { downloadRawLensDatabase, readRawLensDatabaseStatus } from './rawApi';
import { rawSettings } from './test/rawSettings';
import { RawSuperseded } from './rawApi';
import { rawHistoryResult, rawHistoryData } from './test/rawHistory';

const doc: RawDocument = { workspaceId: 'a'.repeat(32), handle: 'b'.repeat(32), documentToken: 'c'.repeat(32),
  assetId: 'asset', generation: 1, revision: 2, sourceWbMode: 'absolute' };
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const interactionBeginReply = (interactionId: string) => ({ workspaceId: doc.workspaceId, handle: doc.handle, assetId: doc.assetId,
  generation: doc.generation, documentToken: doc.documentToken, revision: doc.revision, interactionId });
function histogramBytes(values: Record<number, number> = {}) {
  const bytes = new Uint8Array(4100), view = new DataView(bytes.buffer);
  for (const [index, value] of Object.entries(values)) view.setUint32(Number(index) * 4, value, true);
  return bytes;
}
function waveformBytes() {
  const bytes = new Uint8Array(65536), view = new DataView(bytes.buffer);
  view.setUint16(0, 1, true); view.setUint16(2, 256, true);
  view.setUint16(8192 * 2, 513, true); view.setUint16((8192 + 37) * 2, 1025, true);
  view.setUint16(16384 * 2, 2049, true); view.setUint16(24575 * 2, 32768, true);
  view.setUint16(24576 * 2, 4097, true); view.setUint16(30000 * 2, 12345, true);
  view.setUint16(32767 * 2, 65535, true);
  return bytes;
}
function vectorscopeBytes() {
  const bytes = new Uint8Array(264196), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89abcdef, true);
  view.setUint32(1234 * 4, 0x10203040, true);
  view.setUint32(bytes.byteLength - 4, 0xfedcba98, true);
  return bytes;
}
function joinBytes(...parts: Uint8Array<ArrayBuffer>[]) {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.byteLength; }
  return result;
}
function response(patch: Record<string, string> = {}, bytes: Uint8Array<ArrayBuffer> = png,
  bodyOverride?: Uint8Array<ArrayBuffer>) {
  const special = patch['X-Raw-Mode'] === 'crop-edit' || patch['X-Raw-Sharpen-Preview'] !== undefined
    || patch['X-Raw-Point-Color-Range-Index'] !== undefined;
  const body = bodyOverride ?? (special ? bytes : joinBytes(bytes, histogramBytes({ [1024]: 1 }), waveformBytes(), vectorscopeBytes()));
  return new Response(body, { headers: { 'Content-Type': 'application/vnd.genzoroom.raw-preview-v3', 'Content-Length': String(body.byteLength),
    'X-Raw-Png-Bytes': String(bytes.length), 'X-Raw-Generation': '1',
    'X-Raw-Token': doc.documentToken, 'X-Raw-Revision': '2', 'X-Raw-Serial': '3',
    'X-Raw-Epoch': '1', 'X-Raw-Sequence': '1', 'X-Raw-Width': '16', 'X-Raw-Height': '12',
    ...patch } });
}
afterEach(() => vi.unstubAllGlobals());

describe('RAW edit settings copy transport', () => {
  it('sends the confirmed owner and selected IDs and validates the echoed identity and payload', async () => {
    const confirmed = rawSettings({ ...doc, recipeRevision: 4, recipeFingerprint: 'a'.repeat(64) });
    const settings = { light: { exposure: 1.23456789012345 }, crop: { flip_h: false } };
    const value = { workspaceId: doc.workspaceId, handle: doc.handle, assetId: doc.assetId, generation: doc.generation,
      documentToken: doc.documentToken, documentRevision: doc.revision, settingsFingerprint: confirmed.settingsFingerprint,
      recipeRevision: 4, sourceWbMode: doc.sourceWbMode, selectedIds: ['basic.exposure', 'crop'], settings };
    const fetch = vi.fn(async () => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await expect(readRawCopySettings(confirmed, ['basic.exposure', 'crop'])).resolves.toEqual(value);
    const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/raw/documents/${doc.handle}/copy-settings`);
    expect(JSON.parse(init.body as string)).toEqual({ workspaceId: doc.workspaceId, generation: doc.generation,
      documentToken: doc.documentToken, documentRevision: doc.revision, settingsFingerprint: confirmed.settingsFingerprint,
      recipeRevision: 4, selectedIds: ['basic.exposure', 'crop'] });
  });
  it.each([
    { assetId: 'other' }, { generation: 2 }, { documentToken: 'd'.repeat(32) }, { documentRevision: 3 },
    { settingsFingerprint: 'f'.repeat(64) }, { recipeRevision: 5 }, { sourceWbMode: 'relative' },
    { selectedIds: ['crop', 'basic.exposure'] },
  ])('rejects copy responses with mismatched owner or selection %j', async patch => {
    const confirmed = rawSettings({ ...doc, recipeRevision: 4, recipeFingerprint: 'a'.repeat(64) });
    const value = { workspaceId: doc.workspaceId, handle: doc.handle, assetId: doc.assetId, generation: doc.generation,
      documentToken: doc.documentToken, documentRevision: doc.revision, settingsFingerprint: confirmed.settingsFingerprint,
      recipeRevision: 4, sourceWbMode: doc.sourceWbMode, selectedIds: ['basic.exposure'], settings: { light: { exposure: .5 } }, ...patch };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawCopySettings(confirmed, ['basic.exposure'])).rejects.toThrow();
  });
  it('defines the 25 selectable IDs and excludes crop from the default copy set', () => {
    expect(RAW_COPY_SETTING_IDS).toHaveLength(25);
    expect(RAW_DEFAULT_COPY_SETTING_IDS).toHaveLength(24);
    expect(RAW_DEFAULT_COPY_SETTING_IDS).not.toContain('crop');
  });
});

it('closes a document with its complete confirmed owner identity', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  await closeRawDocument(doc);
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(`/api/raw/documents/${doc.handle}`);
  expect(init.method).toBe('DELETE');
  expect(init.body).toBeUndefined();
  expect(Object.fromEntries(new Headers(init.headers))).toEqual({
    'x-raw-workspace': doc.workspaceId, 'x-raw-generation': '1',
    'x-raw-token': doc.documentToken, 'x-raw-revision': '2',
  });
});

describe('RAW point curve readback contract', () => {
  it('accepts all four channels as finite object points', () => {
    expect(validRawCurve({ master: [{ x: 0, y: 0 }], red: [], green: [], blue: [{ x: 1, y: 1 }] })).toBe(true);
  });
  it.each([
    { master: [], red: [], green: [] },
    { master: [{ x: NaN, y: 0 }], red: [], green: [], blue: [] },
    { master: [{ x: 0, y: Infinity }], red: [], green: [], blue: [] },
    { master: [{ x: -0.1, y: 0 }], red: [], green: [], blue: [] },
    { master: [{ x: 0, y: 1.1 }], red: [], green: [], blue: [] },
    { master: [[0, 0]], red: [], green: [], blue: [] },
    { master: [], red: [], green: [], blue: [], extra: [] },
  ])('rejects malformed readback %#', curve => expect(validRawCurve(curve)).toBe(false));
});
it('splits a binary Whole Preview into PNG and independently decoded scopes', async () => {
  const testPng = new Uint8Array([...png, 42]);
  const histogram = histogramBytes({ 4: 17, 260: 23, 516: 31, 772: 41, 1024: 192 });
  const waveform = waveformBytes(), vectorscope = vectorscopeBytes();
  vi.stubGlobal('fetch', vi.fn(async () => response({}, testPng, joinBytes(testPng, histogram, waveform, vectorscope))));
  const frame = await rawPreview(doc, 3, new AbortController().signal);
  expect(frame.blob.type).toBe('image/png');
  const pngBytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(frame.blob);
  });
  expect(new Uint8Array(pngBytes)).toEqual(testPng);
  expect(frame.scopeData?.histogram).toMatchObject({ samples: 192 });
  expect(frame.scopeData?.histogram.r[4]).toBe(17);
  expect(frame.scopeData?.histogram.g[4]).toBe(23);
  expect(frame.scopeData?.histogram.b[4]).toBe(31);
  expect(frame.scopeData?.histogram.y[4]).toBe(41);
  expect(frame.scopeData?.waveform).toHaveLength(32768);
  expect(frame.scopeData?.waveform[0]).toBe(1);
  expect(frame.scopeData?.waveform[1]).toBe(256);
  expect(frame.scopeData?.waveform[8192]).toBe(513);
  expect(frame.scopeData?.waveform[8229]).toBe(1025);
  expect(frame.scopeData?.waveform[16384]).toBe(2049);
  expect(frame.scopeData?.waveform[24575]).toBe(32768);
  expect(frame.scopeData?.waveform[24576]).toBe(4097);
  expect(frame.scopeData?.waveform[30000]).toBe(12345);
  expect(frame.scopeData?.waveform[32767]).toBe(65535);
  expect(frame.scopeData?.waveform.buffer.byteLength).toBe(65536);
  expect(frame.scopeData?.vectorscope).toHaveLength(257 * 257);
  expect(frame.scopeData?.vectorscope[0]).toBe(0x89abcdef);
  expect(frame.scopeData?.vectorscope[1234]).toBe(0x10203040);
  expect(frame.scopeData?.vectorscope.at(-1)).toBe(0xfedcba98);
  expect(frame.scopeData?.vectorscope.buffer.byteLength).toBe(264196);
  const histogramChannels = [frame.scopeData!.histogram.r, frame.scopeData!.histogram.g,
    frame.scopeData!.histogram.b, frame.scopeData!.histogram.y];
  expect(histogramChannels.map(channel => channel.buffer.byteLength)).toEqual([1024, 1024, 1024, 1024]);
  expect(new Set(histogramChannels.map(channel => channel.buffer)).size).toBe(4);
});
it('rejects a PNG signature completed by the first Histogram byte', async () => {
  const shortPng = png.subarray(0, 7);
  const body = joinBytes(shortPng, histogramBytes({ 0: 10 }), waveformBytes(), vectorscopeBytes());
  const res = response({}, shortPng, body);
  expect(res.headers.get('content-type')).toBe('application/vnd.genzoroom.raw-preview-v3');
  expect(res.headers.get('x-raw-png-bytes')).toBe('7');
  expect(res.headers.get('x-raw-token')).toBe(doc.documentToken);
  expect(res.headers.get('x-raw-generation')).toBe(String(doc.generation));
  expect(res.headers.get('x-raw-revision')).toBe(String(doc.revision));
  expect(res.headers.get('x-raw-serial')).toBe('3');
  expect(body.length).toBe(7 + 333832);
  expect(body.subarray(0, 8)).toEqual(png);
  vi.stubGlobal('fetch', vi.fn(async () => res));
  await expect(rawPreview(doc, 3, new AbortController().signal)).rejects.toThrow();
});
it.each([
  { 'Content-Type': 'image/png' }, { 'Content-Type': 'application/vnd.genzoroom.raw-preview-v1' },
  { 'Content-Type': 'application/vnd.genzoroom.raw-preview-v2' },
  { 'X-Raw-Png-Bytes': '' }, { 'X-Raw-Png-Bytes': '0' },
  { 'X-Raw-Png-Bytes': '-1' }, { 'X-Raw-Png-Bytes': '1.5' }, { 'X-Raw-Png-Bytes': '1e2' },
  { 'X-Raw-Png-Bytes': '9007199254740992' }, { 'X-Raw-Png-Bytes': '17825793' }, { 'Content-Length': '1' },
] as Record<string, string>[])('rejects invalid Whole Preview MIME or PNG length %j', async headers => {
  vi.stubGlobal('fetch', vi.fn(async () => response(headers)));
  await expect(rawPreview(doc, 3, new AbortController().signal)).rejects.toThrow();
});
it('rejects a missing PNG length header', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => {
    const res = response(); res.headers.delete('x-raw-png-bytes'); return res;
  }));
  await expect(rawPreview(doc, 3, new AbortController().signal)).rejects.toThrow();
});
it('rejects old-size, truncated Scope data, missing Vectorscope, or extra Whole Preview scope bytes', async () => {
  const full = response();
  const allBytes = new Uint8Array(await full.arrayBuffer());
  const oldThreePlaneBody = new Uint8Array([...png, ...histogramBytes(), ...new Uint8Array(49152)]);
  const truncatedYBody = new Uint8Array([...png, ...histogramBytes(), ...waveformBytes().subarray(0, 49152 + 8192)]);
  const missingVectorscope = joinBytes(png, histogramBytes(), waveformBytes());
  for (const body of [oldThreePlaneBody, truncatedYBody, missingVectorscope, allBytes.slice(0, -1), joinBytes(allBytes, new Uint8Array([0]))]) {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, png, body)));
    await expect(rawPreview(doc, 3, new AbortController().signal)).rejects.toThrow();
  }
});
it('accepts a maximum-size ordinary Whole body while keeping the PNG boundary', async () => {
  const maximumPng = new Uint8Array(17 * 1024 * 1024);
  maximumPng.set(png);
  const body = joinBytes(maximumPng, histogramBytes(), waveformBytes(), vectorscopeBytes());
  vi.stubGlobal('fetch', vi.fn(async () => response({ 'Content-Length': String(18_159_624) }, maximumPng, body)));
  const frame = await rawPreview(doc, 3, new AbortController().signal);
  expect(body.byteLength).toBe(18_159_624);
  expect(frame.blob.size).toBe(maximumPng.byteLength);
  expect(frame.scopeData?.vectorscope.at(-1)).toBe(0xfedcba98);
});
it('returns targeted curve readback before requesting the matching interaction preview', async () => {
  const interactionId = 'd'.repeat(32), points = [{ x: .2, y: .4 }];
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ interactionId, interactionSequence: 7, curvePoints: points }),
      { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(response({ ...adaptiveHeaders(), 'X-Raw-Serial': '5',
      'X-Raw-Interaction-Id': interactionId, 'X-Raw-Interaction-Sequence': '7' }));
  vi.stubGlobal('fetch', fetch);
  const result = await updateRawTargetedCurve(doc, 4, new AbortController().signal, adaptiveTarget,
    { id: interactionId, target: { x: .3, y: .6 }, steps: [1, -1] });
  expect(result).toEqual({ sequence: 7, points });
  const firstBody = JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string);
  expect(fetch.mock.calls[0][0]).toBe(`/api/raw/documents/${doc.handle}/curve-interaction/update`);
  expect(firstBody).toMatchObject({ interactionId, target: { x: .3, y: .6 }, steps: [1, -1], serial: 4 });
  const frame = await rawPreview(doc, 5, new AbortController().signal, 'after', adaptiveTarget, undefined, { id: interactionId, sequence: 7 });
  expect(frame.interactionSequence).toBe(7);
  expect(fetch.mock.calls[1][0]).toBe(`/api/raw/documents/${doc.handle}/curve-interaction/preview`);
  expect(JSON.parse((fetch.mock.calls[1][1] as RequestInit).body as string)).toMatchObject({ interactionId, interactionSequence: 7, serial: 5 });
});
it('exposes Mixer targeted begin/update/preview/cancel and one History end API', async () => {
  const interactionId = 'e'.repeat(32), changes = { 'mixer.red.sat': 1.25, 'mixer.orange.sat': .625 };
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify(interactionBeginReply(interactionId)), { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ interactionId, interactionSequence: 1, changes }), { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(response({ ...adaptiveHeaders(), 'X-Raw-Serial': '3',
      'X-Raw-Interaction-Id': interactionId, 'X-Raw-Interaction-Sequence': '1' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(JSON.stringify(rawHistoryResult({ doc: rawSettings(doc), action: 'operate',
      expectedRecipeRevision: 4, saveId: '00000000-0000-4000-8000-000000000001' })),
      { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  expect(await beginRawMixerInteraction(rawSettings(doc), 'sat', .2, .7)).toBe(interactionId);
  const update = await updateRawMixerInteraction(doc, 2, new AbortController().signal, adaptiveTarget,
    { id: interactionId, sequence: 1, delta: 1.25, target: 'sat' });
  expect(update).toEqual({ sequence: 1, changes });
  const frame = await rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget,
    undefined, undefined, { id: interactionId, sequence: update.sequence });
  expect(frame.interactionSequence).toBe(1);
  expect(fetch.mock.calls[2]![0]).toBe(`/api/raw/documents/${doc.handle}/mixer-interaction/preview`);
  await cancelRawMixerInteraction(doc, interactionId);
  await endRawMixerInteraction({ doc: rawSettings(doc), expectedRecipeRevision: 4,
    saveId: '00000000-0000-4000-8000-000000000001', interactionId, target: 'sat' });
  expect(JSON.parse(String(fetch.mock.calls[4]![1]?.body))).toMatchObject({ kind: 'mixerTarget',
    metadata: { target: 'sat' }, mixerInteractionId: interactionId });
});
it.each([
  { 'color.saturation': 1 }, { 'mixer.red.hue': 1 }, { 'mixer.red.sat': NaN }, { 'mixer.red.sat': 101 },
])('rejects Mixer target readback outside the fixed H/S/L control map: %o', async changes => {
  const interactionId = 'f'.repeat(32);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    interactionId, interactionSequence: 1, changes }), { headers: { 'Content-Type': 'application/json' } })));
  await expect(updateRawMixerInteraction(doc, 2, new AbortController().signal, adaptiveTarget,
    { id: interactionId, sequence: 1, delta: 1, target: 'sat' })).rejects.toThrow('raw_invalid_response');
});
describe('RAW point curve Native input contract', () => {
  it('accepts pair arrays for each supported channel', () => {
    for (const channel of ['master', 'red', 'green', 'blue']) expect(validRawCurveInput(channel, [[0, 0], [1, 1]])).toBe(true);
  });
  it.each(['rgb', 'parametric', '', null])('rejects unsupported channel %s', channel => expect(validRawCurveInput(channel, [])).toBe(false));
  it.each([[NaN, 0], [0, Infinity], [-0.1, 0], [0, 1.1], [0], [0, 0, 1], { x: 0, y: 1 }])
    ('rejects invalid pair point %#', point => expect(validRawCurveInput('master', [point])).toBe(false));
  it('enforces point count and serialized request bounds', () => {
    expect(validRawCurveInput('master', Array.from({ length: 4097 }, () => [0, 0]))).toBe(false);
    expect(validRawCurveInput('master', Array.from({ length: 4096 }, () => [0.1234567890123456, 0.8765432109876543]))).toBe(false);
  });
});

describe('Lensfun database API', () => {
  it('reads sanitized progress and starts an explicit download through the RAW API', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ available: false, lensCount: 0, userDirectoryConfigured: false,
        download: { state: 'running', bytes: 10, total: 20 } }), { headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ available: true, lensCount: 120, userDirectoryConfigured: false,
        download: { state: 'done', files: 2 } }), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    expect(await readRawLensDatabaseStatus()).toMatchObject({ download: { state: 'running', bytes: 10, total: 20 } });
    expect(await downloadRawLensDatabase()).toMatchObject({ available: true, lensCount: 120, download: { state: 'done', files: 2 } });
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/raw/lens-database', '/api/raw/lens-database']);
    expect((fetch.mock.calls[1]![1] as RequestInit).method).toBe('POST');
  });

  it.each([
    { available: 1, lensCount: 0, userDirectoryConfigured: false, download: { state: 'idle' } },
    { available: false, lensCount: -1, userDirectoryConfigured: false, download: { state: 'idle' } },
    { available: false, lensCount: 0, userDirectoryConfigured: false, download: { state: 'running', bytes: 21, total: 20 } },
    { available: false, lensCount: 0, userDirectoryConfigured: false, download: { state: 'done', files: 0 } },
  ])('rejects malformed status %#', async value => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawLensDatabaseStatus()).rejects.toThrow('raw_invalid_response');
  });
});

it.each([undefined, 1, 2])('keeps Whole availability independent of optional Region capability %s', async regionContract => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ available: true, version: LIGHTCRAFT_ENGINE.version,
    ...(regionContract === undefined ? {} : { regionContract }) }), { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  expect(await rawCapability()).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/raw/capabilities');
});

const adaptiveTarget = { quality: 'draft' as const, mode: 'whole' as const, maxSide: 1024, viewGeneration: 4, geometryId: null };
it('accepts an actual larger bitmap and rejects responses larger than their requested target', async () => {
  const frame = { ...geometry, fullWidth: 1600, fullHeight: 1200 };
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...adaptiveHeaders(), 'X-Raw-Width': '1600', 'X-Raw-Height': '1200', 'X-Raw-Frame': JSON.stringify(frame) })));
  expect((await rawPreview(doc, 3, new AbortController().signal, 'after', { ...adaptiveTarget, maxSide: 1600 })).width).toBe(1600);
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget)).rejects.toThrow();
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', { ...adaptiveTarget, maxSide: 2049 })).rejects.toThrow();
});
const geometry = { geometryId: 'a'.repeat(64), nativeWidth: 6000, nativeHeight: 4500, aspect: 4 / 3,
  fullWidth: 16, fullHeight: 12, window: null };
const adaptiveHeaders = () => ({ 'X-Raw-Preview-Contract': '1', 'X-Raw-Quality': 'draft', 'X-Raw-Mode': 'whole',
  'X-Raw-View-Generation': '4', 'X-Raw-Frame': JSON.stringify(geometry) });
it('keeps logical geometry separate from bitmap dimensions and sends display identity', async () => {
  const fetch = vi.fn(async () => response(adaptiveHeaders())); vi.stubGlobal('fetch', fetch);
  const frame = await rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget);
  expect(frame.frame?.nativeWidth).toBe(6000); expect(frame.width).toBe(16); expect(frame.quality).toBe('draft');
  const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
  expect(JSON.parse(init.body as string)).toMatchObject(adaptiveTarget);
});
it('sends the optional Whole Point Color range index and requires its exact echoed metadata', async () => {
  const target = { ...adaptiveTarget, pointColorRangeIndex: 0 };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response({ ...adaptiveHeaders(), 'X-Raw-Point-Color-Range-Index': '0' }));
  vi.stubGlobal('fetch', fetch);
  const frame = await rawPreview(doc, 3, new AbortController().signal, 'after', target);
  expect(frame.pointColorRangeIndex).toBe(0);
  expect(frame.scopeData).toBeNull();
  expect(JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({ pointColorRangeIndex: 0 });
  vi.stubGlobal('fetch', vi.fn(async () => response(adaptiveHeaders())));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', target)).rejects.toThrow();
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', { ...target, pointColorRangeIndex: 8 })).rejects.toThrow();
  await expect(rawPreview({ ...doc, beforeKey: 'b'.repeat(64) }, 3, new AbortController().signal, 'before', target)).rejects.toThrow();
});
it.each(['grayscale', 'detail', 'mask'] as const)('sends and verifies the sharpen %s overlay contract', async sharpenPreview => {
  const target = { ...adaptiveTarget, sharpenPreview };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response({ ...adaptiveHeaders(), 'X-Raw-Sharpen-Preview': sharpenPreview }));
  vi.stubGlobal('fetch', fetch);
  const frame = await rawPreview(doc, 3, new AbortController().signal, 'after', target);
  expect(frame.scopeData).toBeNull();
  expect(JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({ sharpenPreview });
  vi.stubGlobal('fetch', vi.fn(async () => response(adaptiveHeaders())));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', target)).rejects.toThrow();
  await expect(rawPreview(doc, 3, new AbortController().signal, 'before', target)).rejects.toThrow();
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', { ...target, mode: 'crop-edit' })).rejects.toThrow();
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', { ...target, pointColorRangeIndex: 0 })).rejects.toThrow();
});
it('rejects scope bytes on a special Whole Point Color preview', async () => {
  const target = { ...adaptiveTarget, pointColorRangeIndex: 0 };
  const headers = { ...adaptiveHeaders(), 'X-Raw-Point-Color-Range-Index': '0' };
  vi.stubGlobal('fetch', vi.fn(async () => response(headers, png, new Uint8Array([...png, ...new Uint8Array(69636)]))));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', target)).rejects.toThrow();
});
it('routes temporary curve updates through the existing adaptive Draft Preview contract', async () => {
  const settings = rawSettings(doc), interactionId = 'd'.repeat(32);
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify(interactionBeginReply(interactionId)),
      { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(response({ ...adaptiveHeaders(), 'X-Raw-Serial': '1', 'X-Raw-Interaction-Id': interactionId,
      'X-Raw-Interaction-Sequence': '1' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  expect(await beginRawCurveInteraction(settings, 'green')).toBe(interactionId);
  const points: [number, number][] = [[0, 0], [.5, .8], [1, 1]];
  const frame = await rawPreview(settings, 1, new AbortController().signal, 'after', adaptiveTarget, { id: interactionId, points });
  expect(frame.interactionId).toBe(interactionId); expect(frame.interactionSequence).toBe(1);
  const [path, init] = fetch.mock.calls[1] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/raw/documents/${doc.handle}/curve-interaction/update`);
  expect(JSON.parse(init.body as string)).toMatchObject({ documentRevision: doc.revision, interactionId, points,
    serial: 1, maxSide: adaptiveTarget.maxSide, viewGeneration: adaptiveTarget.viewGeneration });
  await cancelRawCurveInteraction(settings, interactionId);
  expect(fetch.mock.calls[2]?.[0]).toBe(`/api/raw/documents/${doc.handle}/curve-interaction/cancel`);
});
it('accepts the Backend Point Color Begin response shape', async () => {
  const interactionId = 'f'.repeat(32);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(interactionBeginReply(interactionId)),
    { headers: { 'Content-Type': 'application/json' } })));
  expect(await beginRawPointColorInteraction(rawSettings(doc), 'pointColor.0.hueShift')).toBe(interactionId);
});
it.each<Record<string, string>>([
  { 'X-Raw-View-Generation': '3' }, { 'X-Raw-Mode': 'region' },
  { 'X-Raw-Frame': JSON.stringify({ ...geometry, fullWidth: 17 }) },
  { 'X-Raw-Frame': JSON.stringify({ ...geometry, window: {} }) },
  { 'X-Raw-Frame': JSON.stringify({ ...geometry, nativeHeight: 0 }) },
])('rejects malformed adaptive response: %j', async patch => {
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...adaptiveHeaders(), ...patch })));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget)).rejects.toThrow();
});
it('accepts Whole Full with geometry when Draft is unavailable', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...adaptiveHeaders(), 'X-Raw-Quality': 'full' })));
  const frame = await rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget);
  expect(frame.quality).toBe('full'); expect(frame.frame).toEqual(geometry);
});
it('rejects Draft for a Full request', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(adaptiveHeaders())));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', { ...adaptiveTarget, quality: 'full' })).rejects.toThrow();
});
it('accepts explicit legacy Full fallback without fabricating native geometry', async () => {
  const headers = adaptiveHeaders(); delete (headers as Partial<typeof headers>)['X-Raw-Frame'];
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...headers, 'X-Raw-Preview-Contract': '0', 'X-Raw-Quality': 'full' })));
  const frame = await rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget);
  expect(frame.quality).toBe('full'); expect(frame.frame).toBeUndefined();
});
it.each(['revision', 'replaced', 'cancelled'])('treats normal %s as superseded, separate from image errors', async reason => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204, headers: { 'X-Raw-Superseded-Reason': reason } })));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', adaptiveTarget)).rejects.toBeInstanceOf(RawSuperseded);
});
it.each<Record<string, string>>([
  { 'X-Raw-Kind': 'after', 'X-Raw-Before-Key': 'b'.repeat(64) },
  { 'X-Raw-Kind': 'before', 'X-Raw-Before-Key': 'c'.repeat(64) },
  { 'X-Raw-Before-Key': 'b'.repeat(64) },
])('rejects Before responses with a wrong kind or cache key: %j', async headers => {
  vi.stubGlobal('fetch', vi.fn(async () => response(headers)));
  await expect(rawPreview({ ...doc, beforeKey: 'b'.repeat(64) }, 3, new AbortController().signal, 'before')).rejects.toThrow();
});
it('sends Before kind and validates its opaque key separately from After', async () => {
  const fetch = vi.fn(async () => response({ 'X-Raw-Kind': 'before', 'X-Raw-Before-Key': 'b'.repeat(64) }));
  vi.stubGlobal('fetch', fetch);
  const frame = await rawPreview({ ...doc, beforeKey: 'b'.repeat(64) }, 3, new AbortController().signal, 'before');
  expect(frame.kind).toBe('before'); expect(frame.key).toBe('b'.repeat(64));
  const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
  expect(JSON.parse(init.body as string).kind).toBe('before');
});
describe('RAW History transport', () => {
  it('registers all 24 Native Mixer controls as numeric History controls', () => {
    const expected = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta']
      .flatMap(color => ['hue', 'sat', 'lum'].map(field => `mixer.${color}.${field}`));
    expect(RAW_CONTROL_IDS.filter(control => control.startsWith('mixer.'))).toEqual(expected);
    expect(RAW_HISTORY_CONTROL_IDS.filter(control => control.startsWith('mixer.'))).toEqual(expected);
  });
  it('reads all 200 steps with full precision deltas even above the former 1 MiB limit', async () => {
    const data = rawHistoryData(rawSettings(doc));
    data.steps = Array.from({ length: 200 }, (_, i) => ({ stepId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      kind: 'allReset', metadata: {}, createdAt: '2026-10-27T00:00:00Z',
      changes: RAW_HISTORY_CONTROL_IDS.map(control => ({ control, before: -9.876543210987654e100, after: 1.234567890123456e200 })) }));
    data.history = { initialized: true, cursor: 200, length: 200, selectedStepId: data.steps[199].stepId };
    const encoded = JSON.stringify(data);
    expect(new TextEncoder().encode(encoded).length).toBeGreaterThan(1024 * 1024);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(encoded, { headers: { 'Content-Type': 'application/json' } })));
    expect((await readRawHistory(doc)).steps).toHaveLength(200);
  });
  it.each<RawHistoryOperation>([
    { kind: 'settingsPaste', metadata: { sourceAssetId: '00000000-0000-4000-8000-000000000001', sourceFilename: 'source.jpg',
      selectedIds: ['basic.exposure'], sourceWbMode: 'absolute' }, copySettings: { light: { exposure: 1.23456789012345 } } },
    { kind: 'controlReset', metadata: { control: 'wb.tint' } },
    { kind: 'sectionToggle', metadata: { section: 'color', enabled: false } },
    { kind: 'sectionReset', metadata: { section: 'light' } },
    { kind: 'controlReset', metadata: { control: 'detail.sharpenAmount' } },
    { kind: 'controlReset', metadata: { control: 'detail.sharpenMasking' } },
    { kind: 'sectionToggle', metadata: { section: 'detail', enabled: false } },
    { kind: 'sectionReset', metadata: { section: 'detail' } },
    { kind: 'controlReset', metadata: { control: 'effects.texture' } },
    { kind: 'controlReset', metadata: { control: 'effects.clarity' } },
    { kind: 'controlReset', metadata: { control: 'effects.dehaze' } },
    { kind: 'sectionToggle', metadata: { section: 'effects', enabled: false } },
    { kind: 'sectionReset', metadata: { section: 'effects' } },
    { kind: 'controlReset', metadata: { control: 'optics.caRed' } },
    { kind: 'opticsFlag', metadata: { control: 'optics.remove_ca', enabled: true } },
    { kind: 'opticsFlagReset', metadata: { control: 'optics.lens_profile' } },
    { kind: 'sectionToggle', metadata: { section: 'optics', enabled: false } },
    { kind: 'sectionReset', metadata: { section: 'optics' } },
    { kind: 'sectionReset', metadata: { section: 'vignette' } },
    { kind: 'vignetteStyle', metadata: { style: 'highlightPriority' } },
    { kind: 'vignetteStyle', metadata: { style: 'colorPriority' } },
    { kind: 'vignetteStyle', metadata: { style: 'paintOverlay' } },
    { kind: 'curveReset', metadata: { channel: 'master' } },
    { kind: 'curveReset', metadata: { channel: 'point' } },
    { kind: 'allReset', metadata: {} },
    { kind: 'pointColorPick', metadata: { x: .2375, y: .78125 } },
    { kind: 'pointColorDelete', metadata: { index: 1 } },
    { kind: 'pointColorReset', metadata: {} },
    { kind: 'pointColorControl', metadata: { control: 'pointColor.7.hueRange', value: 82.375 } },
    { kind: 'pointColorControlReset', metadata: { control: 'pointColor.1.hueShift' } },
  ])('sends allowlisted operation metadata for $kind without native settings', async operation => {
    const request: RawHistoryRequest = { doc: rawSettings(doc), action: 'operate', operation,
      expectedRecipeRevision: 4, saveId: '00000000-0000-4000-8000-000000000001' };
    const fetch = vi.fn(async () => new Response(JSON.stringify(rawHistoryResult(request)), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await saveRawHistory(request);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/history/operate');
    expect(JSON.parse(init.body as string)).toEqual({ workspaceId: doc.workspaceId, generation: doc.generation,
      documentToken: doc.documentToken, documentRevision: doc.revision, settingsFingerprint: request.doc.settingsFingerprint,
      expectedRecipeRevision: 4, saveId: request.saveId, ...operation });
  });
  it.each([undefined, 'd'.repeat(32)])('sends curve points and only the supplied interaction identity (%s)', async curveInteractionId => {
    const points: [number, number][] = [[0, 0], [.5, .6], [1, 1]];
    const request: RawHistoryRequest = { doc: rawSettings(doc), action: 'operate', expectedRecipeRevision: 4,
      saveId: '00000000-0000-4000-8000-000000000001', curveInteractionId,
      operation: { kind: 'curve', metadata: { channel: 'master' }, points } };
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify(rawHistoryResult(request)),
      { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await saveRawHistory(request);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ workspaceId: doc.workspaceId,
      generation: doc.generation, documentToken: doc.documentToken, documentRevision: doc.revision,
      settingsFingerprint: request.doc.settingsFingerprint, expectedRecipeRevision: 4, saveId: request.saveId,
      kind: 'curve', metadata: { channel: 'master' }, curvePoints: points,
      ...(curveInteractionId ? { curveInteractionId } : {}) });
  });
  it.each(['before', 'after'] as const)('sends the complete WB pick frame at the top level for %s', async kind => {
    const frame = { kind, geometryId: 'a'.repeat(64), maxSide: 1024, quality: 'full' as const, x: .23, y: .81 };
    const operation: RawHistoryOperation = { kind: 'wbPick', metadata: {}, frame };
    const request: RawHistoryRequest = { doc: rawSettings(doc), action: 'operate', operation,
      expectedRecipeRevision: 4, saveId: '00000000-0000-4000-8000-000000000001' };
    const fetch = vi.fn(async () => new Response(JSON.stringify(rawHistoryResult(request)), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await saveRawHistory(request);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ kind: 'wbPick', metadata: {}, frame });
    expect(JSON.parse(init.body as string).frame).toEqual(frame);
  });
  it('does not add a frame to WB Auto History requests', async () => {
    const operation: RawHistoryOperation = { kind: 'wbAuto', metadata: {} };
    const request: RawHistoryRequest = { doc: rawSettings(doc), action: 'operate', operation,
      expectedRecipeRevision: 4, saveId: '00000000-0000-4000-8000-000000000001' };
    const fetch = vi.fn(async () => new Response(JSON.stringify(rawHistoryResult(request)), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await saveRawHistory(request);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ kind: 'wbAuto', metadata: {} });
    expect(JSON.parse(init.body as string)).not.toHaveProperty('frame');
  });
  const historyRequest = (action: 'initialize' | 'commit'): RawHistoryRequest => ({ doc: rawSettings(doc),
    action, control: action === 'commit' ? 'light.exposure' : undefined,
    expectedRecipeRevision: 4, saveId: '00000000-0000-4000-8000-000000000001' });
  it.each(['highlightPriority', 'colorPriority', 'paintOverlay', 'invalid', null])('validates mode History metadata %s', async style => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request);
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'vignetteStyle', metadata: { style: style as never }, changes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    if (style === 'invalid' || style === null) await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
    else await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ metadata: { style } }] });
  });
  it.each(['initialize', 'commit'] as const)('sends bounded %s metadata without settings bodies', async action => {
    const request = historyRequest(action), result = rawHistoryResult(request);
    const fetch = vi.fn(async () => new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    expect(await saveRawHistory(request)).toEqual(result);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/raw/documents/${doc.handle}/history/${action}`);
    expect(init.method).toBe('POST'); expect(JSON.parse(init.body as string)).toEqual({ workspaceId: doc.workspaceId,
      generation: doc.generation, documentToken: doc.documentToken, documentRevision: doc.revision,
      settingsFingerprint: request.doc.settingsFingerprint, expectedRecipeRevision: 4, saveId: request.saveId,
      ...(action === 'commit' ? { kind: 'control', metadata: { control: 'light.exposure' } } : {}) });
  });
  it.each([{ generation: 2 }, { documentToken: 'd'.repeat(32) }, { handle: 'd'.repeat(32) },
    { ack: null }, { history: { initialized: true, cursor: 3, length: 2, selectedStepId: null } }])(
    'treats malformed or stale successful responses as unknown: %j', async patch => {
      const request = historyRequest('commit');
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rawHistoryResult(request), ...patch }),
        { headers: { 'Content-Type': 'application/json' } })));
      await expect(saveRawHistory(request)).rejects.toMatchObject({ outcome: 'unknown', code: 'raw_invalid_response' });
    });
  it('keeps replay ack separate from current state and exposes pending/desync to the coordinator', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { recipeRevision: 9, historyPending: true, nativeMatchesRecipe: false,
      nativeState: 'desynchronized', replayed: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } })));
    const response = await saveRawHistory(request);
    expect(response.recipeRevision).toBe(9); expect(response.ack!.revision).toBe(5); expect(response.historyPending).toBe(true);
  });
  it('accepts an unpersisted no-op only while the incompatible Recipe recovery is pending', async () => {
    const request = historyRequest('commit');
    request.expectedRecipeRevision = 0;
    request.doc.recipeRevision = 0;
    request.doc.recipeFingerprint = null;
    request.doc.recipeRecoveryPending = true;
    const result = { ...request.doc, history: { initialized: false, cursor: 0, length: 0, selectedStepId: null },
      recipeRevision: 0, recipeFingerprint: null, historyPending: false, nativeState: 'synced',
      nativeMatchesRecipe: true, replayed: false, ack: null };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } })));
    expect(await saveRawHistory(request)).toMatchObject({ recipeRecoveryPending: true, ack: null, recipeRevision: 0 });
  });
  it.each([409, 503])('classifies HTTP %i without silently rebasing the request', async status => {
    const request = historyRequest('commit');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'raw_history_save_failed' }), { status })));
    await expect(saveRawHistory(request)).rejects.toMatchObject({ outcome: status === 409 ? 'rejected' : 'unknown' });
    expect(request.expectedRecipeRevision).toBe(4);
  });
  it('classifies a definite pre-Native Point Color end conflict from the real HTTP response', async () => {
    const request: RawHistoryRequest = { doc: rawSettings(doc), action: 'operate',
      operation: { kind: 'pointColorControl', metadata: { control: 'pointColor.0.hueShift', value: 25 } },
      pointColorInteractionId: 'd'.repeat(32), expectedRecipeRevision: 4,
      saveId: '00000000-0000-4000-8000-000000000001' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'raw_point_color_interaction_conflict' }),
      { status: 409, headers: { 'Content-Type': 'application/json' } })));
    await expect(saveRawHistory(request)).rejects.toMatchObject({ code: 'raw_point_color_interaction_conflict',
      outcome: 'rejected', status: 409 });
  });
  it.each(['undo', 'redo', 'jump'] as const)('sends a %s operation without controls or snapshots', async action => {
    const request: RawHistoryRequest = { ...historyRequest('commit'), action, targetStepId: null };
    const result = rawHistoryResult(request, { revision: doc.revision + 1 });
    const fetch = vi.fn(async () => new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch); expect(await saveRawHistory(request)).toEqual(result);
    const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toContain(`/history/${action}`);
    expect(JSON.parse(init.body as string)).toEqual({ workspaceId: doc.workspaceId, generation: doc.generation,
      documentToken: doc.documentToken, documentRevision: doc.revision, settingsFingerprint: request.doc.settingsFingerprint,
      expectedRecipeRevision: 4, saveId: request.saveId, ...(action === 'jump' ? { targetStepId: null } : {}) });
  });
  it.each([0, 1, 20, 21, 38, 200])('reads all %i ordered display-diff rows without exposing snapshots', async count => {
    const result = rawHistoryResult(historyRequest('commit'), { history: { initialized: true, cursor: count, length: count,
      selectedStepId: count ? `00000000-0000-4000-8000-${String(count).padStart(12, '0')}` : null } });
    const data = rawHistoryData(result);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...data, internal: 'excluded', settings: { private: true } }),
      { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const value = await readRawHistory(result); expect(value.steps).toHaveLength(count);
    expect(value.steps.map(step => step.stepId)).toEqual(Array.from({ length: count }, (_, i) =>
      `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`));
    if (count) expect(value.steps[0].changes).toEqual([{ control: 'light.exposure', before: 0, after: 1 }]);
    expect(value).not.toHaveProperty('settings');
    expect(value).not.toHaveProperty('internal');
    const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/raw/documents/${doc.handle}/history`);
    expect(init.headers).toEqual({ 'X-Raw-Workspace': doc.workspaceId, 'X-Raw-Generation': '1', 'X-Raw-Token': doc.documentToken });
  });
  it.each([['wbAuto', false], ['wbAuto', true], ['wbPick', false], ['wbPick', true]] as const)('accepts only empty %s metadata (%s)', (kind, invalid) => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0].kind = kind; data.steps[0].metadata = invalid ? { control: 'wb.temp' } : {};
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    if (invalid) return expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
    return expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind, metadata: {} }] });
  });
  it('reads settings paste display metadata without a settings body', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'settingsPaste', metadata: {
      sourceAssetId: '00000000-0000-4000-8000-000000000002', sourceFilename: 'source.jpg', selectedIds: ['basic.exposure', 'chromaticAberration'],
    }, changes: [{ control: 'light.exposure', before: 0, after: 1 }],
    flagChanges: [{ control: 'optics.remove_ca', before: false, after: true }] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind: 'settingsPaste', metadata: {
      sourceAssetId: '00000000-0000-4000-8000-000000000002', sourceFilename: 'source.jpg', selectedIds: ['basic.exposure', 'chromaticAberration'],
    }, flagChanges: [{ control: 'optics.remove_ca', before: false, after: true }] }] });
  });
  it.each([
    { sourceAssetId: 'bad', sourceFilename: 'source.jpg', selectedIds: ['basic.exposure'] },
    { sourceAssetId: '00000000-0000-4000-8000-000000000002', sourceFilename: '../source.jpg', selectedIds: ['basic.exposure'] },
    { sourceAssetId: '00000000-0000-4000-8000-000000000002', sourceFilename: 'source.jpg', selectedIds: [] },
    { sourceAssetId: '00000000-0000-4000-8000-000000000002', sourceFilename: 'source.jpg', selectedIds: ['basic.exposure', 'basic.exposure'] },
    { sourceAssetId: '00000000-0000-4000-8000-000000000002', sourceFilename: 'source.jpg', selectedIds: ['basic.exposure'], sourceWbMode: 'kelvin' },
  ])('rejects invalid settings paste display metadata %j', async metadata => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'settingsPaste', metadata, changes: [] } as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it('reads Point Color pick metadata as exact normalized coordinates without rounding', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorPick', metadata: { x: .123456789, y: .987654321 }, changes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind: 'pointColorPick', metadata: { x: .123456789, y: .987654321 } }] });
  });
  it.each([
    {}, { x: .5 }, { x: .5, y: .5, extra: 1 }, { x: -0.01, y: .5 }, { x: .5, y: 1.01 }, { x: Number.NaN, y: .5 },
  ])('rejects malformed Point Color pick metadata %j', async metadata => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorPick', metadata } as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it('reads an indexed Point Color control step with its exact control and decimal value', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorControl',
      metadata: { control: 'pointColor.3.hueShift', value: -12.375 }, changes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind: 'pointColorControl',
      metadata: { control: 'pointColor.3.hueShift', value: -12.375 } }] });
  });
  it('reads indexed Point Color Reset metadata', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorControlReset',
      metadata: { control: 'pointColor.7.lumRange' }, changes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind: 'pointColorControlReset',
      metadata: { control: 'pointColor.7.lumRange' } }] });
  });
  it('reads a Point Color deletion index', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorDelete', metadata: { index: 1 }, changes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind: 'pointColorDelete', metadata: { index: 1 } }] });
  });
  it('reads Point Color full reset with empty metadata only', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorReset', metadata: {}, changes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).resolves.toMatchObject({ steps: [{ kind: 'pointColorReset', metadata: {} }] });
  });
  it.each([{ extra: true }, { index: 0 }])('rejects nonempty Point Color full reset metadata %j', async metadata => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorReset', metadata } as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it.each([{}, { index: 1, extra: true }, { index: -1 }, { index: 8 }, { index: 1.5 }, { index: true }])
    ('rejects malformed Point Color deletion metadata %j', async metadata => {
      const request = historyRequest('commit');
      const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
      const data = rawHistoryData(result);
      data.steps[0] = { ...data.steps[0], kind: 'pointColorDelete', metadata } as typeof data.steps[number];
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
      await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
    });
  it.each([{}, { control: 'pointColor.0.hueShift', extra: true }, { control: 'pointColor.8.range' },
    { control: 'pointColor.0.hue_shift' }, { control: 42 }])('rejects malformed Point Color Reset metadata %j', async metadata => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorControlReset', metadata } as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it.each([
    {}, { control: 'pointColor.0.hueShift' }, { control: 'pointColor.0.hueShift', value: 0, extra: true },
    { control: 'pointColor.8.range', value: 50 }, { control: 'pointColor.0.hue_shift', value: 0 },
    { control: 'pointColor.0.range', value: -1 }, { control: 'pointColor.0.satShift', value: 100.1 },
    { control: 'pointColor.0.lumRange', value: Number.NaN },
  ])('rejects malformed Point Color control metadata %j', async metadata => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'pointColorControl', metadata } as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it.each(['hue', 'sat', 'lum'] as const)('reads a %s Mixer target step with multi-band full-precision changes', async target => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'mixerTarget', metadata: { target }, changes: [
      { control: `mixer.red.${target === 'hue' ? 'hue' : target === 'sat' ? 'sat' : 'lum'}`, before: 0.125, after: 1.23456789012345 },
      { control: `mixer.orange.${target === 'hue' ? 'hue' : target === 'sat' ? 'sat' : 'lum'}`, before: -0.625, after: 0.987654321098765 },
      { control: `mixer.magenta.${target === 'hue' ? 'hue' : target === 'sat' ? 'sat' : 'lum'}`, before: 0, after: -2.3456789012345 },
    ] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    const history = await readRawHistory(result);
    expect(history.steps[0]).toMatchObject({ kind: 'mixerTarget', metadata: { target }, changes: data.steps[0].changes });
    expect(history.steps[0].changes?.map(change => change.after)).toEqual([1.23456789012345, 0.987654321098765, -2.3456789012345]);
  });
  it.each([
    {},
    { target: 'value' },
    { target: 'hue', extra: true },
  ])('rejects malformed Mixer target metadata %j', async metadata => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'mixerTarget', metadata } as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it('continues to reject an unknown History operation kind', async () => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'mixerTargetTypo' } as unknown as typeof data.steps[number];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it.each([true, 1, 'true', null])('keeps Optics History flags boolean (%s)', async enabled => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    data.steps[0] = { ...data.steps[0], kind: 'opticsFlag', metadata: { control: 'optics.remove_ca', enabled: true },
      changes: [], flagChanges: [{ control: 'optics.remove_ca', before: false, after: enabled as boolean }] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    if (enabled === true) await expect(readRawHistory(result)).resolves.toMatchObject({
      steps: [{ kind: 'opticsFlag', flagChanges: [{ control: 'optics.remove_ca', before: false, after: true }] }] });
    else await expect(readRawHistory(result)).rejects.toMatchObject({ code: 'raw_invalid_response' });
  });
  it.each(['generation', 'rows', 'cursor', 'metadata', 'changes'])('rejects invalid History %s', async invalid => {
    const request = historyRequest('commit');
    const result = rawHistoryResult(request, { history: { initialized: true, cursor: 1, length: 1, selectedStepId: request.saveId } });
    const data = rawHistoryData(result);
    if (invalid === 'generation') data.generation++;
    if (invalid === 'rows') data.steps.push(data.steps[0]);
    if (invalid === 'cursor') data.history = { ...data.history, selectedStepId: '00000000-0000-4000-8000-000000000009' };
    if (invalid === 'metadata') data.steps[0].metadata.control = 'native.unknown' as never;
    if (invalid === 'changes') data.steps[0].changes = [{ control: 'light.exposure', before: Number.NaN, after: 1 }];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })));
    await expect(readRawHistory(result)).rejects.toThrow('raw_invalid_response');
  });
});
describe('bounded RAW binary contract', () => {
  it.each(['light.exposure', 'detail.sharpenAmount', 'detail.sharpenMasking', 'detail.nrLuminance', 'detail.nrDetail',
    'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness', 'effects.texture', 'effects.clarity', 'effects.dehaze',
    'vignette.amount', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights'] as const)('resynchronizes settings and sends %s with the confirmed expectedRevision', async control => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ...rawSettings(doc), revision: doc.revision + 1 }),
      { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const result = await setRawControls(doc, { [control]: 1 });
    expect(result.revision).toBe(doc.revision + 1);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ workspaceId: doc.workspaceId, generation: doc.generation,
      documentToken: doc.documentToken, expectedRevision: doc.revision, values: { [control]: 1 } });
    expect((await readRawSettings(doc)).revision).toBe(result.revision);
    expect(fetch.mock.calls[1][0]).toBe(`/api/raw/documents/${doc.handle}/settings`);
  });
  it('preserves Point Color settings order, duplicates and fractional values from the settings response', async () => {
    const point = { lum: 0.4125, chroma: 0.15625, hue: 42.125, hue_shift: -12.375, sat_shift: 1.25,
      lum_shift: 2.5, variance: 0.125, range: 38.625, hue_range: 50.5, sat_range: 40.25, lum_range: 60.75 };
    const colors = [point, { ...point }, { ...point, hue: 199.875 }];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rawSettings(doc), point_colors: colors }),
      { headers: { 'Content-Type': 'application/json' } })));
    const result = await readRawSettings(doc);
    expect(result.point_colors).toEqual(colors);
    expect(result.point_colors[0]).toEqual(result.point_colors[1]);
    expect(result.point_colors[0].hue_shift).toBe(-12.375);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rawSettings(doc), point_colors: [] }),
      { headers: { 'Content-Type': 'application/json' } })));
    expect((await readRawSettings(doc)).point_colors).toEqual([]);

    const maximum = Array.from({ length: 8 }, (_, index) => ({ ...point, hue: index * 30 }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rawSettings(doc), point_colors: maximum }),
      { headers: { 'Content-Type': 'application/json' } })));
    expect((await readRawSettings(doc)).point_colors).toEqual(maximum);
  });
  it('rejects malformed Point Color settings in the settings response', async () => {
    const point = { lum: 0.5, chroma: 0.1, hue: 30, hue_shift: 0, sat_shift: 0, lum_shift: 0, variance: 0,
      range: 50, hue_range: 50, sat_range: 50, lum_range: 50 };
    for (const point_colors of [undefined, null, [point, { ...point, extra: 1 }], [{ ...point, lum: Number.NaN }],
      [{ ...point, hue: 360 }], Array.from({ length: 9 }, () => point)]) {
      const payload = { ...rawSettings(doc), point_colors };
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload),
        { headers: { 'Content-Type': 'application/json' } })));
      await expect(readRawSettings(doc)).rejects.toThrow('raw_invalid_response');
    }
  });
  it('accepts Optics boolean settings in the existing controls request and validates flag readback', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      ...rawSettings(doc), revision: doc.revision + 1, opticsFlags: { remove_ca: true, lens_profile: false },
    }), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const values = { 'optics.profileDistortion': 125, 'optics.remove_ca': true, 'optics.lens_profile': false } as const;
    const result = await setRawControls(doc, values);
    expect(result.opticsFlags).toEqual({ remove_ca: true, lens_profile: false });
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({ values });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rawSettings(doc), revision: doc.revision + 1,
      opticsFlags: { remove_ca: 1, lens_profile: false } }), { headers: { 'Content-Type': 'application/json' } })));
    await expect(setRawControls(doc, values)).rejects.toThrow('raw_invalid_response');
  });
  it('rejects stale identity and malformed control metadata in settings responses', async () => {
    for (const patch of [{ generation: doc.generation + 1 }, { documentToken: 'other' }, { controls: [] }, { values: {} },
      { sections: { light: true, color: true } }, { sections: { light: true, color: true, detail: 1 } },
      { vignetteStyle: 'invalid' }, { vignetteStyle: undefined }, { vignetteStyle: 1 },
      { mutationAttempts: -1 }, { mutationAttempts: 257 }, { mutationLimit: 999 }, { regenerationThreshold: 256 }, { wb: { available: 'yes' } },
      { lensProfileInfo: { ...rawSettings(doc).lensProfileInfo, profileSource: 'guess' } },
      { lensProfileInfo: { ...rawSettings(doc).lensProfileInfo, cameraMake: 'x'.repeat(513) } },
      { lensProfileInfo: { ...rawSettings(doc).lensProfileInfo, profileSource: 'database', profileAvailable: null } },
      { opticsFlags: { remove_ca: false, lens_profile: true },
        lensProfileInfo: { ...rawSettings(doc).lensProfileInfo, profileApplied: false } },
      { lensProfileInfo: { ...rawSettings(doc).lensProfileInfo, profileSource: 'file', profileAvailable: true, profileApplied: true } }]) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rawSettings(doc), ...patch }),
        { headers: { 'Content-Type': 'application/json' } })));
      await expect(readRawSettings(doc)).rejects.toThrow('raw_invalid_response');
    }
  });
  it('accepts an engine-identified PNG without exposing paths or JPEG requests', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response()); vi.stubGlobal('fetch', fetch);
    const frame = await rawPreview(doc, 3, new AbortController().signal);
    expect(frame.blob.type).toBe('image/png'); expect(frame.width).toBe(16);
    expect(fetch.mock.calls[0][0]).toBe(`/api/raw/documents/${doc.handle}/preview`);
  });
  it.each(['generation', 'token', 'revision', 'serial', 'epoch', 'sequence', 'width', 'height'])('rejects invalid %s', async key => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ [`X-Raw-${key}`]: 'invalid' })));
    await expect(rawPreview(doc, 3, new AbortController().signal)).rejects.toThrow();
  });
  it('rejects HTML, invalid PNG bytes and oversized binary responses', async () => {
    for (const res of [response({ 'Content-Type': 'text/html' }), response({}, new Uint8Array([1])),
      response({}, new Uint8Array(17 * 1024 * 1024 + 1))]) {
      vi.stubGlobal('fetch', vi.fn(async () => res));
      await expect(rawPreview(doc, 3, new AbortController().signal)).rejects.toThrow();
    }
  });
  it('treats a missing Docker API as unsupported', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));
    await expect(rawCapability()).rejects.toThrow('raw_unsupported');
  });
});


it('permits release-ack recovery only for an observed empty workspace with no cleanup pending', async () => {
  for (const state of [
    { workspaceState: 'active', cleanupPending: false }, { workspaceState: 'cleanup_failed', cleanupPending: false },
    { workspaceState: 'empty', cleanupPending: true }, {}, { workspaceState: 'empty', cleanupPending: false },
  ]) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } })));
    expect(await rawWorkspaceEmpty()).toBe(state.workspaceState === 'empty' && state.cleanupPending === false);
  }
});

it('removes the released workspace transport after a positive empty-state confirmation', async () => {
  const workspaceId = 'e'.repeat(32), ownedDocument = { ...doc, workspaceId };
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ workspaceId }), { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ workspaceState: 'empty', cleanupPending: false }),
      { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify(ownedDocument), { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  expect(await createRawWorkspace()).toBe(workspaceId);
  expect(await rawWorkspaceEmpty(workspaceId)).toBe(true);
  abortRawWorkspaceRequests(workspaceId);
  await readRawDocument(ownedDocument);
  expect((fetch.mock.calls[2]![1] as RequestInit).signal?.aborted).toBe(false);
});

it.each(['valid','fullFallback','normalContract','wrongFingerprint','wrongGeometry','missingCrop'])('validates crop-edit transport independently: %s',async(mode)=>{
  const editingDoc={...doc,settingsFingerprint:'f'.repeat(64)};
  const headers:Record<string,string>=adaptiveHeaders();delete headers['X-Raw-Preview-Contract'];
  const crop={geometry:{rect:{x0:.1,y0:.2,x1:.9,y1:.8},angle:12},aspect:null,flip_h:false,flip_v:true};
  Object.assign(headers,{'X-Raw-Crop-Edit-Contract':'1','X-Raw-Mode':'crop-edit','X-Raw-Crop':JSON.stringify({canonicalGeometry:mode==='missingCrop'?{}:{crop,orientation:'Rotate90'},bitmapSpace:'oriented-warped-unstraightened-flipped',settingsFingerprint:mode==='wrongFingerprint'?'e'.repeat(64):editingDoc.settingsFingerprint})});
  if(mode==='fullFallback') headers['X-Raw-Quality']='full';
  if(mode==='normalContract')headers['X-Raw-Preview-Contract']='1';
  if(mode==='wrongGeometry')headers['X-Raw-Frame']=JSON.stringify({...geometry,geometryId:'e'.repeat(64)});
  vi.stubGlobal('fetch',vi.fn(async()=>response(headers)));
  const result=rawPreview(editingDoc,3,new AbortController().signal,'after',{...adaptiveTarget,mode:'crop-edit',geometryId:geometry.geometryId});
  if(mode==='valid'||mode==='fullFallback')expect(await result).toMatchObject({ cropDisplay: { canonicalGeometry: { crop } }, scopeData: null });
  else await expect(result).rejects.toThrow();
});

it.each([['drag','move',true],['drag','resize',true],['aspect','lock',true],['aspect','unlock',true],['reset','move',false],['drag','lock',false]] as const)('validates geometry History action %s/%s',async(operation,action,valid)=>{
 const request:RawHistoryRequest={doc:rawSettings(doc),action:'commit',control:'light.exposure',expectedRecipeRevision:4,saveId:'00000000-0000-4000-8000-000000000001'};const result=rawHistoryResult(request,{history:{initialized:true,cursor:1,length:1,selectedStepId:request.saveId}}),data=rawHistoryData(result);
 data.steps[0].kind='geometry';data.steps[0].metadata={operation,action};
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}})));
 if(valid)await expect(readRawHistory(result)).resolves.toMatchObject({steps:[{metadata:{operation,action}}]});else await expect(readRawHistory(result)).rejects.toThrow('raw_invalid_response');
});

it('detaches lost workspace HTTP replies while leaving the discard fence on an independent transport',async()=>{
 const workspaceId='d'.repeat(32);let pendingSignal:AbortSignal|undefined;
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{
  if(String(_url).endsWith('/workspaces'))return new Response(JSON.stringify({workspaceId}),{headers:{'Content-Type':'application/json'}});
  if(String(_url).endsWith('/discard')){expect(init!.signal!.aborted).toBe(false);return new Response(null,{status:204});}
  pendingSignal=init!.signal as AbortSignal;return new Promise<Response>((_resolve,reject)=>pendingSignal!.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
 }));
 await createRawWorkspace();const pending=readRawSettings({...doc,workspaceId});const caught=pending.catch(()=>{});
 abortRawWorkspaceRequests(workspaceId);expect(pendingSignal!.aborted).toBe(true);await caught;
 await expect(discardRawWorkspace({workspaceId})).resolves.toBeUndefined();
});


it('accepts Full Whole Frame without execution or cache diagnostics', async () => {
  const target = { ...adaptiveTarget, quality: 'full' as const };
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...adaptiveHeaders(), 'X-Raw-Quality': 'full' })));
  const result = await rawPreview(doc, 3, new AbortController().signal, 'after', target);
  expect(result).toMatchObject({ width: 16, height: 12, kind: 'after', quality: 'full', frame: geometry });
  expect(result.blob.type).toBe('image/png');
});

it.each<Record<string, string>>([
  { 'X-Raw-Frame': JSON.stringify({ ...geometry, fullWidth: 17 }) },
  { 'X-Raw-Frame': JSON.stringify({ ...geometry, geometryId: 'bad' }) },
  { 'X-Raw-Revision': '1' }, { 'X-Raw-Serial': '2' },
])('rejects invalid Full Whole metadata or stale receipt: %j', async patch => {
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...adaptiveHeaders(), 'X-Raw-Quality': 'full', ...patch })));
  await expect(rawPreview(doc, 3, new AbortController().signal, 'after', { ...adaptiveTarget, quality: 'full' })).rejects.toThrow();
});
