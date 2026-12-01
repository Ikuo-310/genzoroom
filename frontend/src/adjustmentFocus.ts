import { ADJUSTMENT_IDS, type AdjustmentId } from './editing';
import type { SliderAdjustmentId } from './adjustmentSliderIds';
import { isNativeEditingTarget, matchesShortcut } from './editShortcuts';
import { adjustmentRowPosition, horizontalAdjustmentTarget, revealAdjustment } from './adjustmentNavigation';

// Only mounted AdjustmentSliders participate; native ranges elsewhere stay independent.
const adjustments = new Map<HTMLInputElement, () => void>();
let activeAdjustment: HTMLInputElement | null = null;
// Scrolling can emit pointer enter/leave without mouse movement. Keep keyboard ownership until it moves.
let keyboardNavigation = false;
let mousePosition: { x: number; y: number } | null = null;
// A RAW commit can disable its Reset or mode control; restore focus only if the user stayed here.
let pendingAdjustmentFocus: HTMLElement | null = null;

function clearPendingAdjustmentFocus() {
  if (!pendingAdjustmentFocus) return;
  pendingAdjustmentFocus = null;
  document.removeEventListener('focusin', cancelPendingAdjustmentFocus);
  window.removeEventListener('blur', clearPendingAdjustmentFocus);
}

function cancelPendingAdjustmentFocus(event: Event) {
  if (event.target !== pendingAdjustmentFocus) clearPendingAdjustmentFocus();
}

export function clearAdjustmentFocusTarget(target: HTMLElement) {
  if (pendingAdjustmentFocus === target) clearPendingAdjustmentFocus();
}

export function preservePendingAdjustmentFocus(target: HTMLElement) {
  pendingAdjustmentFocus = target;
  document.addEventListener('focusin', cancelPendingAdjustmentFocus);
  window.addEventListener('blur', clearPendingAdjustmentFocus);
}

export function restorePendingAdjustmentFocus(scope: Element) {
  const target = pendingAdjustmentFocus;
  if (!target) return;
  if (!scope.contains(target) || !target.isConnected) { clearPendingAdjustmentFocus(); return; }
  if (target.matches(':disabled') || target.closest('[hidden], [inert]')) return;
  if (document.activeElement === target) { clearPendingAdjustmentFocus(); return; }
  if (document.activeElement === document.body || document.activeElement === document.documentElement) {
    target.focus({ preventScroll: true });
    clearPendingAdjustmentFocus();
    return;
  }
  clearPendingAdjustmentFocus();
}

export function focusAdjustmentCategory() { activeAdjustment = null; }

export function commitAdjustmentEdits(scope: Element) {
  for (const [element, commit] of adjustments) if (scope.contains(element)) commit();
}

export function preserveAdjustmentNumberFocus(event: { button: number; currentTarget: HTMLElement; preventDefault: () => void }) {
  const input = document.activeElement;
  if (event.button === 0 && input instanceof HTMLInputElement && input.matches('.adjustment-number')
    && event.currentTarget.closest('.develop-panel')?.contains(input)) {
    // Admit the action before blur can disable its button via the gesture's save lock.
    event.preventDefault();
  }
}

export function navigateAdjustments(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'defaultPrevented' | 'target' | 'preventDefault' | 'getModifierState'>, current: HTMLElement) {
  if (event.defaultPrevented || event.isComposing
    || (isNativeEditingTarget(event.target) && !(event.target === current && current.matches('.adjustment-number')))) return false;
  const up = matchesShortcut(event, 'adjustmentPrevious');
  const down = matchesShortcut(event, 'adjustmentNext');
  const left = matchesShortcut(event, 'adjustmentLeft');
  const right = matchesShortcut(event, 'adjustmentRight');
  if (!up && !down && !left && !right) return false;
  event.preventDefault();
  const horizontal = left || right;
  const scope = current.closest('.workspace-side-panel') ?? current.ownerDocument;
  const position = adjustmentRowPosition(current);
  const ordered = Array.from(scope.querySelectorAll<HTMLElement>('.adjustment-category-title, .grading-range-title, .raw-adjustment-subsection-title, .raw-vignette-mode input:checked, .raw-grading-band input:checked, .adjustment-range'))
    .filter((item) => !item.closest('[hidden], [inert]') && !item.matches(':disabled')
      && (!(item instanceof HTMLInputElement) || item.type !== 'range' || isAvailable(item)));
  const index = position ? ordered.indexOf(position) : -1;
  // A category-disabled row still has an operable individual power button.
  const direction = down || right ? 1 : -1;
  const adjacent = index >= 0 ? ordered[index + direction] : position
    ? (direction > 0 ? ordered : [...ordered].reverse()).find((item) =>
      !!(position.compareDocumentPosition(item) & (direction > 0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING)))
    : undefined;
  const destination = horizontal ? horizontalAdjustmentTarget(current, right ? 1 : -1)
    : adjacent;
  if (destination) {
    const preserveRawAction = !!current.closest('.raw-adjustment-controls')
      && (current.matches('.adjustment-number') && destination.matches('.adjustment-reset')
        || destination.matches('.raw-vignette-mode input, .raw-grading-band input'));
    focusAdjustmentTarget(destination, !horizontal, preserveRawAction);
  }
  return true;
}

function focusAdjustmentTarget(destination: HTMLElement, reveal: boolean, preserveIfTemporarilyDisabled = false, alignCategory = false) {
  const scope = destination.closest('.workspace-side-panel') ?? destination.ownerDocument;
  commitAdjustmentsInScope(scope);
  keyboardNavigation = true;
  activeAdjustment = destination instanceof HTMLInputElement && destination.matches('.adjustment-range') ? destination : null;
  if (preserveIfTemporarilyDisabled) {
    preservePendingAdjustmentFocus(destination);
  }
  const developScroll = alignCategory ? destination.closest<HTMLElement>('.develop-scroll-region') : null;
  const nativeScroll = alignCategory && (!developScroll || getComputedStyle(developScroll).overflowY === 'visible');
  destination.focus({ preventScroll: !nativeScroll });
  if (reveal) revealAdjustment(destination, alignCategory);
}

export function focusAdjustmentCategoryTarget(destination: HTMLElement) {
  focusAdjustmentTarget(destination, true, false, true);
}

export function commitAdjustmentsInScope(scope: ParentNode | null) {
  if (!scope) return;
  // Gesture ownership lives in each slider, so UI boundaries must close it as well as the EditSession.
  for (const item of scope.querySelectorAll<HTMLInputElement>('.adjustment-range')) adjustments.get(item)?.();
}

export function restoreAdjustmentFocus(panel: HTMLElement, lastId: SliderAdjustmentId | null): boolean {
  const available = Array.from(panel.querySelectorAll<HTMLInputElement>('.adjustment-range')).filter(item => {
    if (!isAvailable(item)) return false;
    for (let node: HTMLElement | null = item; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return true;
  });
  const destination = available.find(item => item.dataset.adjustmentId === lastId) ?? available[0];
  if (!destination) return false;
  focusAdjustmentTarget(destination, true);
  return true;
}

function isAvailable(element: HTMLInputElement | null): element is HTMLInputElement {
  return !!element && adjustments.has(element) && element.isConnected
    && !element.matches(':disabled') && !element.closest('[hidden], [inert]');
}

export function keyboardAdjustment(): HTMLInputElement | null {
  if (isAvailable(activeAdjustment)) return activeAdjustment;
  const focused = document.activeElement;
  return focused instanceof HTMLInputElement && isAvailable(focused) ? focused : null;
}

export function isKeyboardNavigationTarget(element: HTMLInputElement): boolean {
  return keyboardNavigation && activeAdjustment === element;
}

function adjustmentIdOf(element: HTMLInputElement | null): AdjustmentId | null {
  if (!isAvailable(element)) return null;
  const id = element.dataset.adjustmentId;
  return ADJUSTMENT_IDS.find((candidate) => candidate === id) ?? null;
}

export function activeAdjustmentId(): AdjustmentId | null {
  return adjustmentIdOf(keyboardAdjustment());
}

export function activateFromMouse(element: HTMLInputElement) {
  keyboardNavigation = false;
  activeAdjustment = element;
  const focused = element.ownerDocument.activeElement;
  // Release stale operation focus so Copy and arrows share the hover target, without ending text edits.
  if (focused instanceof HTMLElement && focused !== element
    && ((focused instanceof HTMLInputElement && adjustments.has(focused)) || focused.matches('.adjustment-category-title, .grading-range-title, .raw-adjustment-subsection-title'))) focused.blur();
}

export function registerAdjustment(element: HTMLInputElement, commit: () => void) {
  adjustments.set(element, commit);
}

export function unregisterAdjustment(element: HTMLInputElement | null) {
  if (element) adjustments.delete(element);
  if (activeAdjustment === element) activeAdjustment = null;
  if (adjustments.size === 0) { keyboardNavigation = false; mousePosition = null; clearPendingAdjustmentFocus(); }
}

export function isRegisteredAdjustment(element: HTMLInputElement): boolean {
  return adjustments.has(element);
}

export function focusAdjustmentRange(element: HTMLInputElement | null) {
  activeAdjustment = element;
}

export function blurAdjustmentRange(element: HTMLInputElement | null) {
  if (activeAdjustment === element) activeAdjustment = null;
}

export function enterAdjustmentRange(element: HTMLInputElement | null, event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
  if (!keyboardNavigation && isAvailable(element)) activateFromMouse(element);
  if (!keyboardNavigation) mousePosition = { x: event.clientX, y: event.clientY };
}

export function moveOverAdjustmentRange(element: HTMLInputElement | null, event: Pick<PointerEvent, 'clientX' | 'clientY' | 'movementX' | 'movementY'>) {
  const moved = mousePosition ? mousePosition.x !== event.clientX || mousePosition.y !== event.clientY
    : !keyboardNavigation || !!event.movementX || !!event.movementY;
  mousePosition = { x: event.clientX, y: event.clientY };
  if (moved && isAvailable(element)) activateFromMouse(element);
}

export function leaveAdjustmentRange(element: HTMLInputElement | null) {
  if (activeAdjustment === element && document.activeElement !== element) activeAdjustment = null;
}

export function startAdjustmentPointer(element: HTMLInputElement | null) {
  keyboardNavigation = false;
  if (isAvailable(element)) activeAdjustment = element;
}
