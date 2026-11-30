// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildVectorscopeImageData, VectorscopeGraph, vectorscopeTargetCoordinates, vectorscopeTargetPoint } from './VectorscopeGraph';

const SIZE = 257;
const CELLS = SIZE * SIZE;
let host: HTMLDivElement;
let root: Root;
let calls: Record<string, ReturnType<typeof vi.fn>>;
let context: CanvasRenderingContext2D;
let resizeCallback: (() => void) | undefined;
let compositeAtText: string[];
let compositeAtDensity: string[];
let compositeAtStroke: string[];
let originalDpr: PropertyDescriptor | undefined;
let clipArcs: unknown[][];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls = Object.fromEntries(['arc', 'beginPath', 'clearRect', 'clip', 'drawImage', 'fillRect', 'fillText', 'lineTo', 'moveTo', 'putImageData', 'restore', 'save', 'setTransform', 'stroke'].map(name => [name, vi.fn()]));
  compositeAtText = [];
  compositeAtDensity = [];
  compositeAtStroke = [];
  clipArcs = [];
  const raw: Record<string, unknown> = {
    ...calls,
    createImageData: vi.fn((width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) })),
    imageSmoothingEnabled: false,
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic',
  };
  let composite = 'source-over';
  Object.defineProperty(raw, 'globalCompositeOperation', { get: () => composite, set: value => { composite = String(value); }, configurable: true });
  calls.fillText = vi.fn(() => { compositeAtText.push(composite); });
  raw.fillText = calls.fillText;
  calls.drawImage = vi.fn(() => { compositeAtDensity.push(composite); });
  raw.drawImage = calls.drawImage;
  calls.stroke = vi.fn(() => { compositeAtStroke.push(composite); });
  raw.stroke = calls.stroke;
  let activeArc: unknown[] = [];
  calls.arc.mockImplementation((...args: unknown[]) => { activeArc = args; });
  calls.clip.mockImplementation(() => { clipArcs.push(activeArc); });
  context = raw as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: 240, bottom: 200, width: 240, height: 200, toJSON: () => ({}),
  });
  class Observer {
    observe() {}
    disconnect() {}
    unobserve() {}
    constructor(callback: ResizeObserverCallback) { resizeCallback = () => callback([], this as unknown as ResizeObserver); }
  }
  vi.stubGlobal('ResizeObserver', Observer);
  originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'devicePixelRatio', originalDpr ?? { configurable: true, value: 1 });
});

describe('VectorscopeGraph', () => {
  it('uses only nonzero bins for P98, log intensity and a transparent green image', () => {
    const data = new Uint32Array(CELLS);
    for (let index = 0; index < 100; index += 1) data[index] = index + 1;
    const rgba = buildVectorscopeImageData(data);
    expect(rgba).toHaveLength(CELLS * 4);
    expect([...rgba.slice(0, 4)]).toEqual([0, 255, 0, 60]);
    expect([...rgba.slice(97 * 4, 97 * 4 + 4)]).toEqual([0, 255, 0, 230]);
    expect([...rgba.slice(100 * 4, 100 * 4 + 4)]).toEqual([0, 0, 0, 0]);
    expect(buildVectorscopeImageData(null).every(value => value === 0)).toBe(true);
  });

  it('keeps u32 density and places the odd-grid center and asymmetric bins without overflow', () => {
    const data = new Uint32Array(CELLS);
    data[128 * SIZE + 128] = 1_000_000;
    data[128 * SIZE + 192] = 65_536;
    const rgba = buildVectorscopeImageData(data);
    expect(rgba[(128 * SIZE + 128) * 4 + 3]).toBe(230);
    expect(rgba[(128 * SIZE + 192) * 4 + 3]).toBeGreaterThan(0);
    expect(vectorscopeTargetPoint(0, 0, 100, 80, 50, 1)).toEqual({ x: 100, y: 80 });
    expect(vectorscopeTargetPoint(1, 1, 100, 80, 50, 1)).toEqual({ x: 150, y: 30 });
    expect(vectorscopeTargetCoordinates.map(({ label, u, v }) => [label, Number(u.toFixed(4)), Number(v.toFixed(4))])).toEqual([
      ['R', -0.1375, 0.6], ['G', -0.4625, -0.545], ['B', 0.6, -0.055],
      ['C', 0.1375, -0.6], ['M', 0.4625, 0.545], ['Y', -0.6, 0.055],
    ]);
  });

  it('draws square circles and Cb/Cr guides with additive scopes and normal-composited labels', () => {
    const data = new Uint32Array(CELLS);
    data[128 * SIZE + 128] = 1;
    act(() => root.render(<VectorscopeGraph vectorscope={data} magnified={false} label="Vectorscope" />));
    expect(host.querySelector('canvas')?.getAttribute('aria-label')).toBe('Vectorscope');
    expect(calls.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
    expect(calls.arc).toHaveBeenCalledWith(120, 100, 90, 0, Math.PI * 2);
    expect(calls.arc).toHaveBeenCalledWith(120, 100, 22.5, 0, Math.PI * 2);
    expect(calls.lineTo.mock.calls.some(([x, y]) => Math.abs((x as number) - (120 + Math.cos(123 * Math.PI / 180) * 90)) < 0.001
      && Math.abs((y as number) - (100 - Math.sin(123 * Math.PI / 180) * 90)) < 0.001)).toBe(true);
    expect(calls.drawImage.mock.calls[0]?.[1]).toBeCloseTo(29.6484375);
    expect(calls.drawImage.mock.calls[0]?.[3]).toBeCloseTo(180.703125);
    expect(compositeAtDensity[0]).toBe('lighter');
    expect(compositeAtStroke).toContain('lighter');
    expect(compositeAtText).toEqual(Array(6).fill('source-over'));
    expect(calls.putImageData).toHaveBeenCalledOnce();
  });

  it('replaces density on adopted data changes and clears the old photo when data expires', () => {
    const first = new Uint32Array(CELLS); first[10] = 1;
    const second = new Uint32Array(CELLS); second[20] = 2;
    act(() => root.render(<VectorscopeGraph vectorscope={first} magnified={false} label="Vectorscope" />));
    act(() => root.render(<VectorscopeGraph vectorscope={second} magnified={false} label="Vectorscope" />));
    expect(calls.putImageData).toHaveBeenCalledTimes(2);
    expect(calls.drawImage).toHaveBeenCalledTimes(2);
    act(() => root.render(<VectorscopeGraph vectorscope={null} magnified={false} label="Vectorscope" />));
    expect(calls.putImageData).toHaveBeenCalledTimes(3);
    expect(calls.drawImage).toHaveBeenCalledTimes(2);
  });

  it('reuses the density image during MAG, resize and DPR redraws while clipping the plot', () => {
    const data = new Uint32Array(CELLS);
    data[128 * SIZE + 128] = 10;
    act(() => root.render(<VectorscopeGraph vectorscope={data} magnified={false} label="Vectorscope" />));
    const firstImageDraw = calls.drawImage.mock.calls[0];
    act(() => root.render(<VectorscopeGraph vectorscope={data} magnified label="Vectorscope" />));
    expect(calls.putImageData).toHaveBeenCalledOnce();
    const magnifiedImageDraw = calls.drawImage.mock.calls.at(-1);
    const imageCenter = (draw: unknown[]) => ({
      x: (draw[1] as number) + (draw[3] as number) / 2,
      y: (draw[2] as number) + (draw[4] as number) / 2,
    });
    expect(imageCenter(firstImageDraw!)).toEqual({ x: 120, y: 100 });
    expect(imageCenter(magnifiedImageDraw!)).toEqual({ x: 120, y: 100 });
    expect(magnifiedImageDraw?.[3]).toBeCloseTo((firstImageDraw?.[3] as number) * 5);
    expect(magnifiedImageDraw?.[4]).toBeCloseTo((firstImageDraw?.[4] as number) * 5);
    expect(clipArcs).toHaveLength(2);
    expect(clipArcs[0]).toEqual(clipArcs[1]);
    expect(calls.clip).toHaveBeenCalledTimes(2);
    const outerRings = calls.arc.mock.calls.filter(([x, y, radius]) => x === 120 && y === 100 && radius === 90);
    expect(outerRings).toHaveLength(4);
    expect(outerRings.slice(0, 2).map(([x, y, radius]) => [x, y, radius])).toEqual([[120, 100, 90], [120, 100, 90]]);
    expect(outerRings.slice(2).map(([x, y, radius]) => [x, y, radius])).toEqual([[120, 100, 90], [120, 100, 90]]);

    const targetLabels = calls.fillText.mock.calls.filter(([label]) => label === 'R');
    expect(targetLabels).toHaveLength(2);
    const [normalTarget, magnifiedTarget] = targetLabels;
    const targetOffset = (call: unknown[]) => ({ x: (call[1] as number) - 120, y: (call[2] as number) + 8 - 100 });
    expect(targetOffset(magnifiedTarget!)).toEqual({
      x: expect.closeTo((targetOffset(normalTarget!).x) * 5, 5),
      y: expect.closeTo((targetOffset(normalTarget!).y) * 5, 5),
    });
    act(() => resizeCallback?.());
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
    act(() => window.dispatchEvent(new Event('resize')));
    expect(calls.putImageData).toHaveBeenCalledOnce();
    expect(calls.setTransform).toHaveBeenLastCalledWith(2, 0, 0, 2, 0, 0);
  });
});
