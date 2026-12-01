// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { revealAdjustment, revealOffset } from './adjustmentNavigation';

describe('adjustment reveal offset', () => {
  it.each([
    [120, 148, 0], [100, 128, 0], [272, 300, 0],
    [80, 108, -20], [60, 88, -40], [280, 308, 8], [350, 378, 78],
  ])('reveals %s..%s with only the necessary offset %s', (top, bottom, expected) => {
    expect(revealOffset(top, bottom, 100, 300)).toBe(expected);
  });
});

describe('category header alignment', () => {
  function fixture(overflow: string, scrollTop: number, headerTop: number, scrollHeight = 500) {
    const region = document.createElement('div');
    region.className = 'develop-scroll-region';
    region.style.overflowY = overflow;
    const section = document.createElement('section'); section.className = 'adjustment-category';
    const header = document.createElement('div'); header.className = 'adjustment-category-header';
    const title = document.createElement('button'); title.className = 'adjustment-category-title';
    header.append(title); section.append(header); region.append(section); document.body.append(region);
    Object.defineProperties(region, { clientHeight: { value: 200 }, clientTop: { value: 0 }, scrollHeight: { value: scrollHeight }, scrollTop: { value: scrollTop, writable: true } });
    region.getBoundingClientRect = () => ({ top: 100, bottom: 300, left: 0, right: 100, width: 100, height: 200, x: 0, y: 100, toJSON() {} });
    header.getBoundingClientRect = () => ({ top: headerTop, bottom: headerTop + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: headerTop, toJSON() {} });
    return { region, title };
  }
  it('aligns visible and offscreen headers to the region top', () => {
    const { region, title } = fixture('auto', 30, 160);
    revealAdjustment(title, true);
    expect(region.scrollTop).toBe(90);
  });
  it('clamps alignment at the scrollable end', () => {
    const { region, title } = fixture('auto', 250, 280, 450);
    revealAdjustment(title, true);
    expect(region.scrollTop).toBe(250);
  });
  it('leaves scrolling to native focus in layouts without an independent scroll region', () => {
    const { region, title } = fixture('visible', 30, 160);
    revealAdjustment(title, true);
    expect(region.scrollTop).toBe(30);
  });
});
