// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Histogram } from './histogram';
import i18n from './i18n';
import { histogramDisplayMaximum } from './HistogramGraph';
import { ScopePanel } from './ScopePanel';
import { AdjustmentSlider } from './AdjustmentSlider';

function histogram(r: number, g: number, b: number, y: number): Histogram {
  const make = (value: number) => {
    const bins = new Uint32Array(256);
    bins[value] = value + 1;
    return bins;
  };
  return { r: make(r), g: make(g), b: make(b), y: make(y) };
}

function denseHistogram(value = 10): Histogram {
  const channel = () => {
    const bins = new Uint32Array(256);
    bins.fill(value);
    return bins;
  };
  return { r: channel(), g: channel(), b: channel(), y: channel() };
}

let host: HTMLDivElement;
let root: Root;

function render(data: Histogram | null, keyboardBlocked = false, view: 'histogram' | 'waveform' | 'parade' | 'vectorscope' = 'histogram', waveform: Uint16Array | null = null, vectorscope: Uint32Array | null = null) {
  act(() => root.render(<ScopePanel histogram={data} waveform={waveform} vectorscope={vectorscope} view={view} keyboardBlocked={keyboardBlocked} />));
}

function renderWithAdjustmentSlider(scopeFirst: boolean, onChange: (value: number) => void) {
  const scope = <ScopePanel histogram={null} />;
  const slider = <AdjustmentSlider adjustmentId="contrast" label="Contrast" value={0} min={-100} max={100} step={1}
    valueText="0" valueLabel="Contrast value" precision={0} defaultValue={0} resetLabel="Reset"
    enabled onToggle={() => {}} onBegin={() => {}} onChange={onChange} onCommit={() => {}} onReset={() => {}} />;
  act(() => root.render(<>{scopeFirst ? scope : slider}{scopeFirst ? slider : scope}</>));
}

function button(label: string) {
  return [...host.querySelectorAll('button')].find((item) => item.textContent === label)!;
}

function scaleToggle() {
  return host.querySelector<HTMLButtonElement>('.histogram-scale-toggle')!;
}

function numpad(code: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', { key: 'Unidentified', code, bubbles: true, cancelable: true, ...init });
  act(() => target.dispatchEvent(event));
  return event;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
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

describe('ScopePanel', () => {
  it('starts with all RGB channels enabled and plots the adjusted histogram', () => {
    render(histogram(40, 90, 180, 100));
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('true');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('false');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    expect(scaleToggle().getAttribute('aria-label')).toBe('Vertical scale');
    expect(scaleToggle().textContent).toBe('NormalExpanded');
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(3);
    expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toContain('40,');
    expect(host.querySelector('select')).toBeNull();
  });

  it('keeps normal mode on the previous maximum-bin scale', () => {
    const data = histogram(40, 90, 180, 100);
    expect(histogramDisplayMaximum(data, false, false)).toBe(181);
    expect(histogramDisplayMaximum(data, true, false)).toBe(101);
    render(data);
    expect(host.querySelector('.histogram-y-axis')?.firstElementChild?.textContent).toBe('181');
  });

  it('uses nearest-rank P99 across all RGB bins, including zero bins', () => {
    const data = denseHistogram();
    data.r.fill(100, 0, 7);
    expect(histogramDisplayMaximum(data, false, true)).toBe(10);
    data.r[7] = 100;
    expect(histogramDisplayMaximum(data, false, true)).toBe(100);
  });

  it('clips extreme black and white peaks at the expanded plot ceiling without mutating data', () => {
    const data = denseHistogram();
    data.r[0] = 10000;
    data.b[255] = 20000;
    const original = Object.fromEntries(Object.entries(data).map(([key, bins]) => [key, bins.slice()]));
    expect(histogramDisplayMaximum(data, false, true)).toBe(10);
    render(data);
    act(() => scaleToggle().click());
    expect(host.querySelector('.histogram-y-axis')?.firstElementChild?.textContent).toBe('P99 10');
    const path = host.querySelector('[data-channel="r"]')?.getAttribute('d') ?? '';
    const bluePath = host.querySelector('[data-channel="b"]')?.getAttribute('d') ?? '';
    expect(path).toContain('0,14');
    expect(bluePath).toContain('255,14');
    for (const [key, bins] of Object.entries(data)) expect(bins).toEqual(original[key as keyof Histogram]);
  });

  it('uses the Y-only bins for its own expanded scale and floors an empty distribution at one', () => {
    const data = denseHistogram(900);
    data.y.fill(10);
    data.y[0] = 10000;
    data.y[255] = 20000;
    expect(histogramDisplayMaximum(data, true, true)).toBe(10);
    const empty = denseHistogram(0);
    expect(histogramDisplayMaximum(empty, false, true)).toBe(1);
    expect(histogramDisplayMaximum(empty, true, true)).toBe(1);
  });

  it('keeps the expanded scale independent from RGB channel visibility and preserves the mode across photos', () => {
    const first = denseHistogram();
    first.r[0] = 20000;
    const second = denseHistogram(20);
    render(first);
    act(() => scaleToggle().click());
    const initialMaximum = host.querySelector('.histogram-y-axis')?.firstElementChild?.textContent;
    act(() => button('R').click());
    expect(host.querySelector('.histogram-y-axis')?.firstElementChild?.textContent).toBe(initialMaximum);
    render(second);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.histogram-y-axis')?.firstElementChild?.textContent).toBe('P99 20');
  });

  it('keeps RGB channel toggles out of the Y-only scale calculation', () => {
    const data = histogram(40, 90, 180, 100);
    render(data);
    act(() => button('Y Only').click());
    expect(host.querySelector('.histogram-y-axis')?.firstElementChild?.textContent).toBe('101');
    expect(histogramDisplayMaximum(data, true, false)).toBe(101);
  });

  it('toggles scale from anywhere on the single accessible control and keeps its state synchronized', () => {
    render(denseHistogram());
    const toggle = scaleToggle();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.querySelector('span.active')?.textContent).toBe('Normal');
    act(() => toggle.querySelector('span:last-child')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.querySelector('span.active')?.textContent).toBe('Expanded');
    act(() => toggle.querySelector('span:first-child')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.querySelector('span.active')?.textContent).toBe('Normal');
  });

  it('toggles scale with NumpadDecimal but ignores the top-row period key', () => {
    render(denseHistogram());
    expect(numpad('NumpadDecimal', { key: '.' }).defaultPrevented).toBe(true);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    numpad('NumpadDecimal', { key: ',' });
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    const topRowPeriod = numpad('Period', { key: '.' });
    expect(topRowPeriod.defaultPrevented).toBe(false);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
  });

  it.each([
    ['Numpad1', 'R'],
    ['Numpad2', 'G'],
    ['Numpad3', 'B'],
  ])('%s leaves Y Only and %s unchanged until Y Only is switched off', (code, label) => {
    render(histogram(40, 90, 180, 100));
    numpad('Numpad0');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    expect(numpad(code).defaultPrevented).toBe(false);
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    numpad('Numpad0');
    expect(button(label).getAttribute('aria-pressed')).toBe('true');
    numpad(code);
    expect(button(label).getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps Y Only RGB choices and restores them when Numpad0 toggles it off', () => {
    render(histogram(40, 90, 180, 100));
    act(() => button('G').click());
    numpad('Numpad0');
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    numpad('Numpad0');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('false');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
  });

  it('ignores top-row numbers, modifiers, repeats, prevented and composing events', () => {
    render(histogram(40, 90, 180, 100));
    numpad('Digit1', { key: '1' });
    numpad('Numpad1', { ctrlKey: true });
    numpad('Numpad1', { altKey: true });
    numpad('Numpad1', { metaKey: true });
    numpad('Numpad2', { shiftKey: true });
    numpad('Numpad3', { repeat: true });
    numpad('Numpad0', { isComposing: true });
    numpad('NumpadDecimal', { ctrlKey: true });
    numpad('NumpadDecimal', { repeat: true });
    numpad('NumpadDecimal', { isComposing: true });
    const prevented = new KeyboardEvent('keydown', { code: 'Numpad1', cancelable: true });
    prevented.preventDefault();
    act(() => window.dispatchEvent(prevented));
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('true');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('false');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
  });

  it('preserves Numpad entry in native fields and ignores keys while menus or blocked operations are active', () => {
    render(histogram(40, 90, 180, 100));
    const number = document.createElement('input');
    number.type = 'number';
    host.append(number);
    const numberEvent = new KeyboardEvent('keydown', { code: 'Numpad1', key: '1', bubbles: true, cancelable: true });
    act(() => number.dispatchEvent(numberEvent));
    expect(numberEvent.defaultPrevented).toBe(false);
    const decimalEvent = new KeyboardEvent('keydown', { code: 'NumpadDecimal', key: '.', bubbles: true, cancelable: true });
    act(() => number.dispatchEvent(decimalEvent));
    expect(decimalEvent.defaultPrevented).toBe(false);
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    number.remove();
    const blockedLayers: HTMLElement[] = [];
    for (const role of ['menu', 'dialog', 'alertdialog']) {
      const layer = document.createElement('div');
      layer.setAttribute('role', role);
      document.body.append(layer);
      blockedLayers.push(layer);
      numpad('Numpad1');
      numpad('NumpadDecimal');
    }
    const toolbarMenu = document.createElement('details');
    toolbarMenu.className = 'edit-settings-menu';
    toolbarMenu.open = true;
    document.body.append(toolbarMenu);
    blockedLayers.push(toolbarMenu);
    numpad('Numpad1');
    numpad('NumpadDecimal');
    blockedLayers.forEach((layer) => layer.remove());
    render(histogram(40, 90, 180, 100), true);
    numpad('Numpad1');
    numpad('NumpadDecimal');
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
  });

  it.each([true, false])('leaves NumLock-off Numpad2 inert in Y Only without changing the slider (Scope first: %s)', (scopeFirst) => {
    const onChange = vi.fn<(value: number) => void>();
    renderWithAdjustmentSlider(scopeFirst, onChange);
    const range = host.querySelector<HTMLInputElement>('.adjustment-range')!;
    act(() => range.focus());

    numpad('Numpad0', { key: 'Insert' }, range);
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    expect(numpad('Numpad2', { key: 'ArrowDown' }, range).defaultPrevented).toBe(false);
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('true');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect(onChange).not.toHaveBeenCalled();

    numpad('Numpad0', { key: 'Insert' }, range);
    numpad('Numpad2', { key: 'ArrowDown' }, range);
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reserves every Histogram Numpad code from slider changes while retaining arrow and number input', () => {
    const onChange = vi.fn<(value: number) => void>();
    renderWithAdjustmentSlider(true, onChange);
    const range = host.querySelector<HTMLInputElement>('.adjustment-range')!;
    act(() => range.focus());
    for (const [code, key] of [
      ['Numpad0', 'Insert'], ['Numpad1', 'End'], ['Numpad2', 'ArrowDown'],
      ['Numpad3', 'PageDown'], ['NumpadDecimal', 'Delete'],
    ]) numpad(code, { key }, range);
    expect(onChange).not.toHaveBeenCalled();

    for (const [code, key] of [
      ['ArrowUp', 'ArrowUp'], ['ArrowDown', 'ArrowDown'], ['ArrowLeft', 'ArrowLeft'], ['ArrowRight', 'ArrowRight'],
    ]) numpad(code, { key }, range);
    expect(onChange.mock.calls.map(([value]) => value)).toEqual([10, -10, -1, 1]);

    const number = host.querySelector<HTMLInputElement>('.adjustment-number')!;
    act(() => number.focus());
    const keypadInput = numpad('Numpad2', { key: '2' }, number);
    expect(keypadInput.defaultPrevented).toBe(false);
    expect(onChange.mock.calls.map(([value]) => value)).toEqual([10, -10, -1, 1]);
  });

  it('toggles R, G and B separately without changing the other selections', () => {
    render(histogram(40, 90, 180, 100));
    act(() => button('G').click());
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect([...host.querySelectorAll('.histogram-series')].map((path) => path.getAttribute('data-channel'))).toEqual(['r', 'b']);
    act(() => button('B').click());
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(1);
    expect(host.querySelector('[data-channel="r"]')).not.toBeNull();
  });

  it('shows only Y-prime in Y Only, restores RGB choices, and disables RGB controls while active', () => {
    render(histogram(40, 90, 180, 100));
    act(() => button('G').click());
    act(() => button('Y Only').click());
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(1);
    expect(host.querySelector('[data-channel="y"]')).not.toBeNull();
    expect(button('R').disabled).toBe(true);
    expect(button('G').disabled).toBe(true);
    act(() => button('Y Only').click());
    expect(button('R').disabled).toBe(false);
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(2);
  });

  it('keeps one RGB channel on when every channel is toggled off', () => {
    render(histogram(40, 90, 180, 100));
    act(() => button('R').click());
    act(() => button('G').click());
    act(() => button('B').click());
    expect(button('R').getAttribute('aria-pressed')).toBe('false');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('B').getAttribute('aria-pressed')).toBe('true');
    expect(button('B').disabled).toBe(false);
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(1);
  });

  it('prevents the last RGB channel from being turned off by either input method', () => {
    render(histogram(40, 90, 180, 100));
    act(() => button('G').click());
    act(() => button('B').click());
    numpad('Numpad1');
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('R').disabled).toBe(false);
    act(() => button('R').click());
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps mouse and Numpad channel changes in the same RGB selection state', () => {
    render(histogram(40, 90, 180, 100));
    act(() => button('G').click());
    numpad('Numpad3');
    expect(button('R').getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('B').getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(1);
  });

  it('treats unavailable data as pending and updates when the selected photo changes', () => {
    render(null);
    expect(host.querySelectorAll('.histogram-series')).toHaveLength(0);
    expect(host.textContent).toContain('Histogram is not available yet.');
    render(histogram(12, 34, 56, 78));
    expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toContain('12,');
    render(histogram(101, 102, 103, 104));
    expect(host.querySelector('[data-channel="r"]')?.getAttribute('d')).toContain('101,');
  });

  it('shares RGB and Y Only controls while keeping Histogram Expanded separate from Waveform MAG', () => {
    const data = histogram(40, 90, 180, 100);
    render(data);
    act(() => scaleToggle().click());
    act(() => button('G').click());
    const waveform = new Uint16Array(128 * 64 * 4);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    render(data, false, 'waveform', waveform);
    expect(host.querySelector('.waveform-graph')).not.toBeNull();
    expect(host.querySelector('.histogram-graph')).toBeNull();
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    expect(scaleToggle().getAttribute('aria-label')).toBe('Waveform vertical scale');
    expect(scaleToggle().textContent).toBe('Normal×5 MAG');
    numpad('NumpadDecimal');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    numpad('Numpad1');
    expect(button('R').getAttribute('aria-pressed')).toBe('false');
    numpad('Numpad0');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    numpad('NumpadDecimal');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    numpad('Numpad0');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('false');
    numpad('Numpad0');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    render(data, false, 'parade', waveform);
    expect(host.querySelectorAll('.histogram-channel-button, .histogram-y-button')).toHaveLength(0);
    expect(scaleToggle().getAttribute('aria-label')).toBe('RGB Parade vertical scale');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    const hiddenRed = numpad('Numpad1');
    const hiddenY = numpad('Numpad0');
    expect(hiddenRed.defaultPrevented).toBe(false);
    expect(hiddenY.defaultPrevented).toBe(false);
    numpad('NumpadDecimal');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    render(data, false, 'waveform', waveform);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    expect(button('R').getAttribute('aria-pressed')).toBe('false');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
    render(data);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    expect(button('G').getAttribute('aria-pressed')).toBe('false');
    expect(button('Y Only').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps Vectorscope controls and MAG independent and leaves RGB Numpad keys untouched', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    const data = new Uint32Array(257 * 257);
    data[128 * 257 + 128] = 1;
    const histogramData = denseHistogram();
    render(histogramData);
    act(() => scaleToggle().click());
    render(histogramData, false, 'vectorscope', null, data);
    expect(host.querySelector('.vectorscope-graph')).not.toBeNull();
    expect(host.querySelectorAll('.histogram-channel-button, .histogram-y-button')).toHaveLength(0);
    expect(scaleToggle().getAttribute('aria-label')).toBe('Vectorscope scale');
    expect(scaleToggle().textContent).toBe('Normal×5 MAG');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    for (const code of ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad0']) {
      expect(numpad(code).defaultPrevented).toBe(false);
    }
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    expect(numpad('NumpadDecimal').defaultPrevented).toBe(true);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    render(histogramData, false, 'waveform', new Uint16Array(128 * 64 * 4));
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('false');
    numpad('NumpadDecimal');
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
    render(histogramData, false, 'vectorscope', null, data);
    expect(scaleToggle().getAttribute('aria-pressed')).toBe('true');
  });
});
