export function revealOffset(top: number, bottom: number, visibleTop: number, visibleBottom: number): number {
  if (top < visibleTop) return top - visibleTop;
  if (bottom > visibleBottom) return bottom - visibleBottom;
  return 0;
}

export function revealAdjustment(target: HTMLElement, alignTop = false) {
  const scroll = target.closest<HTMLElement>('.develop-scroll-region');
  if (!scroll || scroll.clientHeight === 0 || getComputedStyle(scroll).overflowY === 'visible') return;
  const bounds = scroll.getBoundingClientRect();
  const item = target.getBoundingClientRect();
  const top = bounds.top + scroll.clientTop;
  if (alignTop) {
    const header = target.closest<HTMLElement>('.adjustment-category-header');
    if (!header) return;
    const maxScrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const candidate = scroll.scrollTop + header.getBoundingClientRect().top - top;
    scroll.scrollTop = Math.max(0, Math.min(maxScrollTop, candidate));
    return;
  }
  const offset = revealOffset(item.top, item.bottom, top, top + scroll.clientHeight);
  if (offset) scroll.scrollTop += offset;
}
export function adjustmentRowPosition(current: HTMLElement): HTMLElement | null {
  if (current.matches('.raw-color-mixer-swatch'))
    return current.closest('.raw-adjustment-category')?.querySelector('.adjustment-category-title') ?? null;
  const row = current.closest('.adjustment-control');
  if (row) return row.querySelector('.adjustment-range');
  if (current.matches('.raw-curve-graph') || current.closest('.raw-curve-channels'))
    return current.closest('.raw-adjustment-category')?.querySelector('.adjustment-category-title') ?? null;
  return current.closest('.grading-range-header')?.querySelector('.grading-range-title')
    ?? current.closest('.raw-vignette-mode, .raw-grading-band')?.querySelector('input:checked')
    ?? current.closest('.raw-adjustment-subsection-header')?.querySelector('.raw-color-mixer-title, .raw-color-grading-title, .raw-adjustment-subsection-title')
    ?? current.closest('.adjustment-category-header')?.querySelector('.adjustment-category-title') ?? null;
}

export function horizontalAdjustmentTarget(current: HTMLElement, direction: number): HTMLElement | undefined {
  const row = current.closest('.adjustment-control, .adjustment-category-header, .raw-wb-state-actions, .grading-range-header, .raw-adjustment-subsection-header, .raw-vignette-mode, .raw-grading-band');
  if (!row) return;
  const selectors = row.matches('.adjustment-control')
    ? ['.adjustment-range', '.adjustment-number', '.adjustment-reset']
    : row.matches('.raw-vignette-mode, .raw-grading-band') ? ['input[type="radio"]']
    : row.matches('.raw-wb-state-actions') ? ['.raw-auto-wb', '.raw-wb-pick', '.raw-wb-reset']
    : row.matches('.grading-range-header') ? ['.grading-range-title', '.grading-range-toggle', '.grading-range-reset']
    : row.matches('.raw-adjustment-subsection-header') ? ['.raw-color-mixer-title', '.raw-color-grading-title', '.raw-adjustment-subsection-title', '.adjustment-category-reset']
    : ['.adjustment-category-title', '[data-category-command]', '[data-category-switch]', '.adjustment-category-reset'];
  const ordered = selectors.flatMap((selector) => [...row.querySelectorAll<HTMLElement>(selector)])
    .filter((item): item is HTMLElement => !!item && !item.matches(':disabled') && !item.closest('[hidden], [inert]'));
  const index = ordered.indexOf(current);
  return index < 0 ? undefined : ordered[index + direction];
}
