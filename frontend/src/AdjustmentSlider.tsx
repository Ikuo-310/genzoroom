import { useEffect, useId, useRef, useState, type CSSProperties, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { AdjustmentId } from './editing';
import { isJpegAdjustmentId, type SliderAdjustmentId } from './adjustmentSliderIds';
import { isNativeEditingTarget, matchesShortcut, matchesShortcutKey, sliderSteps } from './editShortcuts';
import {
  activateFromMouse, blurAdjustmentRange, enterAdjustmentRange, focusAdjustmentCategory,
  focusAdjustmentRange, isRegisteredAdjustment, keyboardAdjustment, leaveAdjustmentRange, clearAdjustmentFocusTarget,
  isKeyboardNavigationTarget, moveOverAdjustmentRange, navigateAdjustments, registerAdjustment, startAdjustmentPointer,
  unregisterAdjustment,
} from './adjustmentFocus';
import { useTranslation } from 'react-i18next';
import type { AdjustmentMenuPosition } from './AdjustmentContextMenu';
import { isAlternateModifier } from './shortcutModifiers';
import { scopeShortcutIds } from './shortcutDisplay';

export type AdjustmentSliderMenuTarget = AdjustmentMenuPosition & { adjustmentId: AdjustmentId };
export type OpenAdjustmentSliderMenu = (target: AdjustmentSliderMenuTarget) => void;

type Props = {
  adjustmentId: SliderAdjustmentId;
  commitPolicy?: 'inactivity' | 'operation-boundary';
  label: string; accessibleLabel?: string; value: number; min: number; max: number; step: number; valueText: string;
  valueLabel: string; precision: number; defaultValue: number; resetLabel: string;
  enabled: boolean; onToggle?: () => void; operationName?: string;
  onOpenContextMenu?: OpenAdjustmentSliderMenu;
  disabled?: boolean;
  actions?: boolean;
  actionsDisabled?: boolean;
  actionsUnavailableLabel?: string;
  hideToggle?: boolean;
  valueSuffix?: string;
  resetDisabled?: boolean;
  cancelEditOnReset?: boolean;
  trackGradient?: string;
  className?: string;
  onCancel?: () => void; onBegin: () => void; onChange: (value: number) => void; onCommit: () => void; onReset: () => void;
  onTemporaryPreview?: (active: boolean) => void;
};

export const ADJUSTMENT_COMMIT_DELAY_MS = 500;
const scopeShortcutKeys = Object.values(scopeShortcutIds);

export function AdjustmentSlider(props: Props) {
  const { t } = useTranslation();
  const toggleLabel = t(props.enabled ? 'workspace.disableAdjustment' : 'workspace.enableAdjustment', { name: props.operationName ?? props.label });
  const rangeId = useId();
  const labelId = useId();
  const range = useRef<HTMLInputElement>(null);
  const power = useRef<HTMLButtonElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const hovered = useRef(false);
  const restoreKeyboardFocusAfterLock = useRef(false);
  const interaction = useRef<'idle' | 'keyboard' | 'wheel' | 'pointer' | 'number'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const numberStartValue = useRef<number | null>(null);
  const draftValue = useRef<string | null>(null);
  const [numberEditing, setNumberEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const temporaryPreview = useRef(false);

  function updateTemporaryPreview(active: boolean) {
    if (temporaryPreview.current === active) return;
    temporaryPreview.current = active;
    latest.current.onTemporaryPreview?.(active);
  }

  function transitionInteraction(next: typeof interaction.current) {
    // Wheel and panel commits can leave pointer ownership without a pointer-up event.
    if (interaction.current === 'pointer' && next !== 'pointer') updateTemporaryPreview(false);
    interaction.current = next;
  }

  function formatNumber(value: number) {
    return value.toFixed(props.precision);
  }

  function normalizeNumber(value: number) {
    return normalizeValue(value, props);
  }

  function readDraft() {
    if (draftValue.current === null || draftValue.current.trim() === '') return null;
    const value = Number(draftValue.current);
    return Number.isFinite(value) ? normalizeNumber(value) : null;
  }

  function updateDraft(value: string | null) {
    draftValue.current = value;
    setDraft(value);
  }

  function beginNumberEdit() {
    clearTimeout(timer.current);
    if (interaction.current !== 'number') {
      transitionInteraction('number');
      numberStartValue.current = latest.current.value;
      latest.current.onBegin();
      setNumberEditing(true);
    }
  }

  function commitNumberEdit() {
    if (interaction.current !== 'number') return;
    const value = readDraft();
    latest.current.onChange(value ?? numberStartValue.current ?? latest.current.value);
    latest.current.onCommit();
    transitionInteraction('idle');
    numberStartValue.current = null;
    setNumberEditing(false);
    updateDraft(null);
  }

  function cancelNumberEdit() {
    if (interaction.current !== 'number') return;
    latest.current.onChange(numberStartValue.current ?? latest.current.value);
    latest.current.onCommit();
    transitionInteraction('idle');
    numberStartValue.current = null;
    setNumberEditing(false);
    updateDraft(null);
  }

  function changeNumber(event: ChangeEvent<HTMLInputElement>) {
    beginNumberEdit();
    const nextDraft = event.target.value;
    updateDraft(nextDraft);
    if (nextDraft.trim() === '') return;
    const value = Number(nextDraft);
    if (Number.isFinite(value)) latest.current.onChange(normalizeNumber(value));
  }

  function handleNumberKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (navigateAdjustments(event.nativeEvent, event.currentTarget) || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commitNumberEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelNumberEdit();
    }
  }

  function commitInteraction() {
    clearTimeout(timer.current);
    transitionInteraction('idle');
    latest.current.onCommit();
  }
  function scheduleCommit(kind: 'keyboard' | 'wheel' = 'keyboard') {
    clearTimeout(timer.current);
    transitionInteraction(kind);
    if (latest.current.commitPolicy === 'operation-boundary') return;
    timer.current = setTimeout(commitInteraction, ADJUSTMENT_COMMIT_DELAY_MS);
  }
  function finishPointer() {
    if (interaction.current !== 'pointer') return;
    transitionInteraction('idle');
    latest.current.onCommit();
  }
  function cancelInteraction() {
    clearTimeout(timer.current);
    if (interaction.current === 'number') { cancelNumberEdit(); return; }
    if (interaction.current === 'idle') return;
    transitionInteraction('idle');
    if (latest.current.onCancel) latest.current.onCancel();
    else latest.current.onCommit();
  }
  useEffect(() => {
    const element = range.current;
    if (element) registerAdjustment(element, () => {
      if (interaction.current === 'number') commitNumberEdit();
      else if (interaction.current === 'keyboard' || interaction.current === 'wheel' || interaction.current === 'pointer') commitInteraction();
    });
    const keydown = (event: KeyboardEvent) => {
      const currentElement = range.current;
      if (!currentElement || keyboardAdjustment() !== currentElement) return;
      if (event.defaultPrevented || event.isComposing || isNativeEditingTarget(event.target)) return;
      // NumLock-off keypad keys carry arrow names, but their physical codes belong to ScopePanel.
      if (scopeShortcutKeys.some(id => matchesShortcutKey(event, id))) return;
      if (event.target instanceof HTMLInputElement && event.target.type === 'range' && !isRegisteredAdjustment(event.target)) return;
      // Vertical navigation from outside the panel enters through its owner.
      const panel = currentElement.closest('.develop-panel');
      if (panel && (['adjustmentPrevious', 'adjustmentNext'] as const)
        .some(id => matchesShortcut(event, id))
        && event.target instanceof Node && !panel.contains(event.target)) return;
      if (navigateAdjustments(event, currentElement)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const steps = sliderSteps(event.key);
      if (steps === undefined) return;
      event.preventDefault();
      const current = latest.current;
      current.onBegin();
      const value = Math.max(current.min, Math.min(current.max, Math.round((current.value + steps * current.step) / current.step) * current.step));
      current.onChange(value);
      scheduleCommit();
    };
    const wheel = (event: WheelEvent) => {
      const current = latest.current;
      if (!element || element.disabled || event.deltaY === 0) return;
      activateFromMouse(element);
      const direction = event.deltaY < 0 ? 1 : -1;
      const steps = event.shiftKey ? 1 : 10;
      let baseValue = current.value;
      if (interaction.current === 'number') {
        baseValue = readDraft() ?? numberStartValue.current ?? current.value;
        commitNumberEdit();
      }
      const value = normalizeValue(baseValue + direction * steps * current.step, current);
      if (value === current.value) return;
      event.preventDefault();
      current.onBegin();
      current.onChange(value);
      scheduleCommit('wheel');
    };
    const pointerEnd = (event:Event) => {
      if(event.type==='pointercancel' && latest.current.onCancel && interaction.current==='pointer'){
        transitionInteraction('idle');latest.current.onCancel();
      }else if(latest.current.cancelEditOnReset && event.target instanceof Element
        && event.target.closest('.adjustment-reset')?.closest('.raw-point-color-adjustments') === element?.closest('.raw-point-color-adjustments')){
        // Reset supersedes this draft; committing it first would race a second History operation.
        cancelInteraction();
      }else finishPointer();
    };
    // Pointer capture can outlive focus changes, so track Alt independently until this drag ends.
    const modifierChange = (event: KeyboardEvent) => {
      if (interaction.current === 'pointer') updateTemporaryPreview(isAlternateModifier(event));
    };
    const cancelPointerOnBlur = () => { if (interaction.current === 'pointer') cancelInteraction(); };
    const cancelPendingKeyboardFocus = (event: Event) => {
      if (!restoreKeyboardFocusAfterLock.current || event.target === element) return;
      restoreKeyboardFocusAfterLock.current = false;
      blurAdjustmentRange(element);
    };
    const tracksTemporaryPreview = !!latest.current.onTemporaryPreview;
    element?.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', keydown);
    window.addEventListener('pointerup', pointerEnd);
    window.addEventListener('pointercancel', pointerEnd);
    if (tracksTemporaryPreview) {
      window.addEventListener('keydown', modifierChange);
      window.addEventListener('keyup', modifierChange);
      window.addEventListener('blur', cancelPointerOnBlur);
      window.addEventListener('pointerleave', cancelPointerOnBlur);
    }
    document.addEventListener('focusin', cancelPendingKeyboardFocus);
    window.addEventListener('blur', cancelPendingKeyboardFocus);
    return () => {
      unregisterAdjustment(element);
      clearTimeout(timer.current);
      if(latest.current.onCancel)latest.current.onCancel();else latest.current.onCommit();
      updateTemporaryPreview(false);
      element?.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('pointerup', pointerEnd);
      window.removeEventListener('pointercancel', pointerEnd);
      if (tracksTemporaryPreview) {
        window.removeEventListener('keydown', modifierChange);
        window.removeEventListener('keyup', modifierChange);
        window.removeEventListener('blur', cancelPointerOnBlur);
        window.removeEventListener('pointerleave', cancelPointerOnBlur);
      }
      document.removeEventListener('focusin', cancelPendingKeyboardFocus);
      window.removeEventListener('blur', cancelPendingKeyboardFocus);
    };
  }, []);
  useEffect(() => {
    const element = range.current;
    if (props.disabled || !restoreKeyboardFocusAfterLock.current) return;
    restoreKeyboardFocusAfterLock.current = false;
    if (!element || !isRegisteredAdjustment(element) || element.disabled || !element.isConnected) return;
    // A save lock briefly disables native ranges in Chromium. Restore only if that blur left
    // focus on the document; focusin/window-blur guards cancel this when the user moves away.
    if (document.activeElement === document.body || document.activeElement === document.documentElement)
      element.focus({ preventScroll: true });
  }, [props.disabled]);
  return <div className={`adjustment-control${props.enabled ? '' : ' is-bypassed'}${props.className ? ` ${props.className}` : ''}`} role="group"
    aria-label={props.accessibleLabel} aria-labelledby={props.accessibleLabel ? undefined : labelId}
    onContextMenu={(event) => {
      if (!props.onOpenContextMenu || !isJpegAdjustmentId(props.adjustmentId)
        || (event.target instanceof Element && event.target.closest('.adjustment-number'))) return;
      event.preventDefault();
      const trigger = range.current && !range.current.disabled ? range.current
        : power.current ?? event.currentTarget.querySelector<HTMLButtonElement>('.adjustment-reset');
      if (trigger) props.onOpenContextMenu({ adjustmentId: props.adjustmentId, trigger, x: event.clientX, y: event.clientY });
    }}>
    <label id={labelId} htmlFor={rangeId}>{props.label}</label>
    <input ref={range} id={rangeId} data-adjustment-id={props.adjustmentId} className={props.trackGradient ? "adjustment-range has-gradient" : "adjustment-range"} type="range"
      style={props.trackGradient ? { "--adjustment-track-gradient": props.trackGradient } as CSSProperties : undefined} min={props.min} max={props.max} step={props.step}
      value={props.value} aria-label={props.accessibleLabel} aria-valuetext={props.valueText} disabled={props.disabled}
      onPointerEnter={(event) => {
        hovered.current = true;
        enterAdjustmentRange(range.current, event);
      }}
      onPointerMove={(event) => {
        moveOverAdjustmentRange(range.current, event);
      }}
      onPointerLeave={() => {
        hovered.current = false;
        leaveAdjustmentRange(range.current);
      }}
      onFocus={() => { focusAdjustmentRange(range.current); }}
      onKeyDown={(event) => {
        if (keyboardAdjustment() === event.currentTarget) navigateAdjustments(event.nativeEvent, event.currentTarget);
      }}
      onBlur={(event) => {
        const element = range.current;
        const related = event.relatedTarget;
        // Stationary pointer overlap must not override ownership established by Shift navigation.
        if (props.disabled && element && isKeyboardNavigationTarget(element)
          && (!related || related === document.body || related === document.documentElement)) {
          restoreKeyboardFocusAfterLock.current = true;
          return;
        }
        if (hovered.current) return;
        restoreKeyboardFocusAfterLock.current = false;
        blurAdjustmentRange(element);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        startAdjustmentPointer(range.current);
        clearTimeout(timer.current);
        if (interaction.current === 'number') commitNumberEdit();
        transitionInteraction('pointer');
        props.onBegin();
        updateTemporaryPreview(isAlternateModifier(event.nativeEvent));
      }}
      onLostPointerCapture={()=>{
        if(props.onCancel && interaction.current==='pointer'){transitionInteraction('idle');props.onCancel();}
        else finishPointer();
      }}
      onChange={(event) => {
        props.onChange(Number(event.target.value));
        if (interaction.current !== 'pointer') scheduleCommit();
      }} />
    <div className="adjustment-value-controls" title={props.actionsDisabled ? props.actionsUnavailableLabel : undefined}>
      <span className={`adjustment-number-wrap${props.valueSuffix ? ' has-suffix' : ''}`}>
        <input className="adjustment-number" type="number" min={props.min} max={props.max} step={props.step}
          value={numberEditing && draft !== null ? draft : formatNumber(props.value)} aria-label={props.valueLabel} disabled={props.disabled}
          onFocus={() => { focusAdjustmentCategory(); updateDraft(formatNumber(latest.current.value)); }}
          onChange={changeNumber} onKeyDown={handleNumberKeyDown} onBlur={commitNumberEdit} />
        {props.valueSuffix && <span className="adjustment-number-suffix" aria-hidden="true">{props.valueSuffix}</span>}
      </span>
      {props.actions !== false && <>{!props.hideToggle && props.onToggle && <button ref={power} type="button" className={`adjustment-category-icon adjustment-power${props.enabled ? '' : ' is-off'}${props.actionsDisabled ? ' is-unavailable' : ''}`}
        aria-pressed={props.enabled} aria-label={props.actionsDisabled ? props.actionsUnavailableLabel : toggleLabel} title={props.actionsDisabled ? props.actionsUnavailableLabel : toggleLabel}
        onFocus={focusAdjustmentCategory} onKeyDown={(event) => { navigateAdjustments(event.nativeEvent, event.currentTarget); }}
        disabled={props.actionsDisabled} onClick={props.onToggle}>⏻</button>}
      <button type="button" className={`adjustment-reset${props.actionsDisabled ? ' is-unavailable' : ''}`} onClick={(event) => {
        clearAdjustmentFocusTarget(event.currentTarget);
        if (props.cancelEditOnReset) cancelInteraction();
        props.onReset();
      }}
        onFocus={focusAdjustmentCategory}
        onKeyDown={(event) => { navigateAdjustments(event.nativeEvent, event.currentTarget); }}
        disabled={props.actionsDisabled || (props.resetDisabled ?? (props.disabled || props.value === props.defaultValue))}
        aria-label={props.actionsDisabled ? props.actionsUnavailableLabel : props.resetLabel}
        title={props.actionsDisabled ? props.actionsUnavailableLabel : props.resetLabel}>↺</button></>}
    </div>
  </div>;
}

function normalizeValue(value: number, props: Pick<Props, 'min' | 'max' | 'step' | 'precision'>) {
  const stepped = props.min + Math.round((value - props.min) / props.step) * props.step;
  return Number(Math.max(props.min, Math.min(props.max, stepped)).toFixed(props.precision));
}
