// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Histogram } from './histogram';
import { HistogramGraph } from './HistogramGraph';
import i18n from './i18n';

let host: HTMLDivElement;
let root: Root;

function render(histogram: Histogram | null) {
  act(() => root.render(<HistogramGraph histogram={histogram} channels={{ r: true, g: true, b: true }} yOnly={false} expanded={false} />));
}

function background() {
  return host.querySelector<SVGRectElement>('.histogram-background');
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  await i18n.changeLanguage('en');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  await i18n.changeLanguage('en');
});

describe('HistogramGraph background', () => {
  it('places the black plot-only background behind grid, baseline and series with or without data', () => {
    render(null);
    expect(background()).toMatchObject({ tagName: 'rect' });
    expect(background()?.getAttribute('fill')).toBe('#000000');
    expect(background()?.getAttribute('x')).toBe('0');
    expect(background()?.getAttribute('y')).toBe('14');
    expect(background()?.getAttribute('width')).toBe('256');
    expect(background()?.getAttribute('height')).toBe('91');
    expect(host.querySelector('.histogram-graph')?.firstElementChild).toBe(background());
    expect(host.querySelector('.histogram-y-axis')).not.toBeNull();
    expect(host.querySelector('.histogram-x-axis')).not.toBeNull();

    const channel = new Uint32Array(256);
    channel[32] = 1;
    render({ r: channel, g: channel, b: channel, y: channel });
    const svg = host.querySelector('.histogram-graph')!;
    expect(svg.firstElementChild).toBe(background());
    expect([...svg.children].map(element => element.getAttribute('class'))).toEqual([
      'histogram-background', 'histogram-gridline', 'histogram-baseline',
      'histogram-series histogram-series-r', 'histogram-series histogram-series-g', 'histogram-series histogram-series-b',
    ]);
  });
});
