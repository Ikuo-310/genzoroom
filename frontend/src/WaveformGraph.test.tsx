// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWaveformImageData, waveformPlaneGlow } from './WaveformGraph';
import { WaveformGraph } from './WaveformGraph';

const SIZE = 128 * 64 * 4;
const emptyChannels = { r: true, g: true, b: true };
const offset = (plane: number, column: number, level: number) => (plane * 128 + column) * 64 + level;
const pixel = (image: Uint8ClampedArray, column: number, level: number) => {
  const index = ((63 - level) * 128 + column) * 4;
  return [...image.slice(index, index + 4)];
};

describe('WaveformGraph drawing data', () => {
  it('maps RGBY planes to left/right columns and bottom/top levels without changing input', () => {
    const waveform = new Uint16Array(SIZE);
    waveform[offset(0, 0, 0)] = 1;
    waveform[offset(1, 1, 20)] = 1;
    waveform[offset(2, 127, 63)] = 1;
    waveform[offset(3, 3, 12)] = 1;
    const original = waveform.slice();
    const image = buildWaveformImageData(waveform, emptyChannels, false);
    expect(pixel(image, 0, 0)[0]).toBeGreaterThan(0);
    expect(pixel(image, 0, 0)[0]).toBeGreaterThan(pixel(image, 0, 0)[1]);
    expect(pixel(image, 1, 20)[1]).toBeGreaterThan(pixel(image, 1, 20)[0]);
    expect(pixel(image, 127, 63)[2]).toBeGreaterThan(pixel(image, 127, 63)[0]);
    expect(pixel(image, 3, 12)).toEqual([0, 0, 0, 0]);
    expect([...waveform]).toEqual([...original]);

    const y = buildWaveformImageData(waveform, emptyChannels, true);
    expect(pixel(y, 3, 12).slice(0, 3)).toEqual([229, 229, 229]);
    expect(pixel(y, 0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('combines enabled RGB components with saturation and leaves empty cells transparent', () => {
    const waveform = new Uint16Array(SIZE);
    for (const plane of [0, 1, 2]) waveform[offset(plane, 64, 32)] = 1;
    const image = buildWaveformImageData(waveform, emptyChannels, false);
    expect(pixel(image, 64, 32)).toEqual([255, 255, 255, 255]);
    expect(pixel(image, 65, 32)).toEqual([0, 0, 0, 0]);
    expect(buildWaveformImageData(waveform, { ...emptyChannels, g: false, b: false }, false))
      .toEqual(buildWaveformImageData(waveform, { r: true, g: false, b: false }, false));
    expect(buildWaveformImageData(waveform, { r: false, g: false, b: false }, false).every(value => value === 0)).toBe(true);
    expect(buildWaveformImageData(new Uint16Array(SIZE), emptyChannels, false).every(value => value === 0)).toBe(true);
    expect(waveformPlaneGlow(new Uint16Array(SIZE), 0).every(value => value === 0)).toBe(true);
  });

  it('balances columns and uses the rounded 98th percentile with the low-density glow curve', () => {
    const waveform = new Uint16Array(SIZE);
    waveform[offset(0, 0, 4)] = 2;
    waveform[offset(0, 1, 4)] = 4;
    const balanced = waveformPlaneGlow(waveform, 0);
    expect(balanced[4]).toBeCloseTo(0.9, 5);
    expect(balanced[64 + 4]).toBeCloseTo(0.9, 5);

    const distribution = new Uint16Array(SIZE);
    for (let level = 0; level < 49; level += 1) distribution[offset(0, 8, level)] = 1;
    distribution[offset(0, 8, 49)] = 2;
    distribution[offset(0, 8, 50)] = 2;
    const glow = waveformPlaneGlow(distribution, 0);
    expect(glow[8 * 64]).toBeCloseTo(0.05 + 0.85 * 0.5 ** 0.8, 5);
    expect(glow[8 * 64 + 49]).toBeCloseTo(0.9, 5);
  });
});

describe('WaveformGraph canvas', () => {
  let host: HTMLDivElement;
  let root: Root;
  let resizeCallback: ResizeObserverCallback | null;
  let observedCanvas: HTMLCanvasElement | null;
  let observerCreates: number;
  let observerDisconnects: number;
  let bounds: { width: number; height: number };
  let imageWrites: Array<{ data: Uint8ClampedArray }>;
  let drawImage: ReturnType<typeof vi.fn>;
  let fillRectStyles: string[];
  let drawComposites: string[];
  let strokeComposites: string[];
  let drawEvents: string[];
  let clipRects: Array<[number, number, number, number]>;
  let labels: Array<{ text: string; color: string }>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    resizeCallback = null;
    observedCanvas = null;
    observerCreates = 0;
    observerDisconnects = 0;
    bounds = { width: 240, height: 120 };
    imageWrites = [];
    fillRectStyles = [];
    drawComposites = [];
    strokeComposites = [];
    drawEvents = [];
    clipRects = [];
    labels = [];
    let fillStyle = '';
    let composite = 'source-over';
    const savedState: Array<{ fillStyle: string; composite: string }> = [];
    drawImage = vi.fn(() => { drawComposites.push(composite); drawEvents.push('drawImage'); });
    const context = {
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image: { data: Uint8ClampedArray }) => { imageWrites.push(image); },
      setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(() => fillRectStyles.push(fillStyle)), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
      stroke: vi.fn(() => strokeComposites.push(composite)),
      fillText: vi.fn((text: string) => labels.push({ text, color: fillStyle })),
      save: vi.fn(() => { savedState.push({ fillStyle, composite }); drawEvents.push('save'); }),
      rect: vi.fn((x: number, y: number, width: number, height: number) => clipRects.push([x, y, width, height])),
      clip: vi.fn(), restore: vi.fn(() => {
        const state = savedState.pop()!; fillStyle = state.fillStyle; composite = state.composite; drawEvents.push('restore');
      }), drawImage,
      imageSmoothingEnabled: false,
      get fillStyle() { return fillStyle; }, set fillStyle(value: string) { fillStyle = value; },
      get globalCompositeOperation() { return composite; }, set globalCompositeOperation(value: string) { composite = value; drawEvents.push(value); },
      strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    } as unknown as CanvasRenderingContext2D;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: vi.fn(() => context) });
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => bounds as DOMRect);
    class Observer {
      constructor(callback: ResizeObserverCallback) { observerCreates += 1; resizeCallback = callback; }
      observe(target: Element) { observedCanvas = target as HTMLCanvasElement; }
      disconnect() { observerDisconnects += 1; }
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', Observer);
    vi.stubGlobal('devicePixelRatio', 2);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('draws a DPR-sized canvas and crops the source at the 20% MAG boundary', () => {
    const resizeListenerAdds = vi.spyOn(window, 'addEventListener');
    const resizeListenerRemoves = vi.spyOn(window, 'removeEventListener');
    act(() => root.render(<WaveformGraph waveform={null} channels={emptyChannels} yOnly={false} magnified={false} label="Waveform" />));
    expect(drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 34, 5, 201, 100);
    expect(imageWrites).toHaveLength(1);
    const sourceCanvas = drawImage.mock.calls[0][0];
    act(() => root.render(<WaveformGraph waveform={null} channels={emptyChannels} yOnly={false} magnified label="Waveform" />));
    expect(observedCanvas?.width).toBe(480);
    expect(observedCanvas?.height).toBe(240);
    expect(drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 51.2, 128, 12.8, 34, 5, 201, 100);
    expect(drawImage.mock.calls.at(-1)?.[0]).toBe(sourceCanvas);
    expect(imageWrites).toHaveLength(1);
    expect(imageWrites[0].data.every(value => value === 0)).toBe(true);
    expect(fillRectStyles.slice(0, 2)).toEqual(['#1c1c1e', '#000000']);
    expect(drawComposites).toEqual(['lighter', 'lighter']);
    expect(drawEvents).toEqual(['save', 'lighter', 'drawImage', 'restore', 'save', 'lighter', 'drawImage', 'restore']);
    expect(strokeComposites.every(value => value === 'source-over')).toBe(true);
    expect(resizeCallback).not.toBeNull();
    expect(observerCreates).toBe(1);
    expect(resizeListenerAdds.mock.calls.filter(([type]) => String(type) === 'resize')).toHaveLength(1);
    expect(resizeListenerRemoves.mock.calls.filter(([type]) => String(type) === 'resize')).toHaveLength(0);
    bounds = { width: 300, height: 160 };
    act(() => resizeCallback!([], {} as ResizeObserver));
    expect(observedCanvas?.width).toBe(600);
    expect(observedCanvas?.height).toBe(320);
    expect(drawImage).toHaveBeenLastCalledWith(expect.any(HTMLCanvasElement), 0, 51.2, 128, 12.8, 34, 5, 261, 140);
    act(() => root.unmount());
    expect(observerDisconnects).toBe(1);
    expect(resizeListenerRemoves.mock.calls.filter(([type]) => String(type) === 'resize')).toHaveLength(1);
    root = createRoot(host);
  });

  it('rebuilds and clears the base image when scope data changes', () => {
    const waveform = new Uint16Array(SIZE);
    waveform[offset(0, 20, 10)] = 1;
    act(() => root.render(<WaveformGraph waveform={waveform} channels={emptyChannels} yOnly={false} magnified={false} label="Waveform" />));
    expect(imageWrites[0].data.some(value => value !== 0)).toBe(true);
    act(() => root.render(<WaveformGraph waveform={null} channels={emptyChannels} yOnly={false} magnified={false} label="Waveform" />));
    expect(imageWrites.at(-1)?.data.every(value => value === 0)).toBe(true);
    expect(drawImage).toHaveBeenCalledTimes(2);
  });

  it('draws all RGB planes across the full horizontal range in three clipped Parade regions', () => {
    const waveform = new Uint16Array(SIZE);
    waveform[(0 * 128 + 0) * 64] = 1;
    waveform[(1 * 128 + 64) * 64 + 32] = 1;
    waveform[(2 * 128 + 127) * 64 + 63] = 1;
    act(() => root.render(<WaveformGraph waveform={waveform} channels={{ r: false, g: false, b: false }}
      yOnly={true} magnified={false} label="RGB Parade" mode="parade" />));

    expect(imageWrites).toHaveLength(3);
    expect(imageWrites[0].data).toEqual(buildWaveformImageData(waveform, { r: true, g: false, b: false }, false));
    expect(imageWrites[1].data).toEqual(buildWaveformImageData(waveform, { r: false, g: true, b: false }, false));
    expect(imageWrites[2].data).toEqual(buildWaveformImageData(waveform, { r: false, g: false, b: true }, false));
    expect(drawImage).toHaveBeenNthCalledWith(1, expect.any(HTMLCanvasElement), 34, 5, 67, 100);
    expect(drawImage).toHaveBeenNthCalledWith(2, expect.any(HTMLCanvasElement), 101, 5, 67, 100);
    expect(drawImage).toHaveBeenNthCalledWith(3, expect.any(HTMLCanvasElement), 168, 5, 67, 100);
    expect(clipRects).toEqual([[34, 5, 67, 100], [101, 5, 67, 100], [168, 5, 67, 100]]);
    expect(labels.slice(-3)).toEqual([
      { text: 'R', color: '#ff3d3d' }, { text: 'G', color: '#42ff4d' }, { text: 'B', color: '#4d66ff' },
    ]);
    expect(drawComposites).toEqual(['lighter', 'lighter', 'lighter']);
  });

  it('rebuilds only for effective channels and ignores unused Parade channel controls', () => {
    const waveform = new Uint16Array(SIZE);
    waveform[offset(0, 10, 10)] = 1;
    act(() => root.render(<WaveformGraph waveform={waveform} channels={emptyChannels} yOnly={false}
      magnified={false} label="Waveform" />));
    expect(imageWrites).toHaveLength(1);
    act(() => root.render(<WaveformGraph waveform={waveform} channels={{ r: false, g: true, b: false }} yOnly={false}
      magnified={false} label="Waveform" />));
    expect(imageWrites).toHaveLength(2);
    act(() => root.render(<WaveformGraph waveform={waveform} channels={{ r: false, g: true, b: false }} yOnly
      magnified={false} label="Waveform" />));
    expect(imageWrites).toHaveLength(3);
    act(() => root.render(<WaveformGraph waveform={waveform} channels={emptyChannels} yOnly={false}
      magnified={false} label="RGB Parade" mode="parade" />));
    expect(imageWrites).toHaveLength(6);
    act(() => root.render(<WaveformGraph waveform={waveform} channels={{ r: false, g: false, b: false }} yOnly
      magnified={false} label="RGB Parade" mode="parade" />));
    expect(imageWrites).toHaveLength(6);
    expect(observerCreates).toBe(1);
  });

  it('applies the same 0–20% MAG crop to all Parade regions', () => {
    act(() => root.render(<WaveformGraph waveform={null} channels={emptyChannels} yOnly={false}
      magnified label="RGB Parade" mode="parade" />));
    for (let index = 0; index < 3; index += 1) {
      expect(drawImage).toHaveBeenNthCalledWith(index + 1, expect.any(HTMLCanvasElement), 0, 51.2, 128, 12.8,
        34 + index * 67, 5, 67, 100);
    }
  });
});
