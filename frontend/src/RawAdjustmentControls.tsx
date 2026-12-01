import { Fragment, useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode,
  type MouseEvent as ReactMouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AdjustmentSlider } from './AdjustmentSlider';
import { AdjustmentContextMenu, type AdjustmentMenuPosition } from './AdjustmentContextMenu';
import { commitAdjustmentEdits, focusAdjustmentCategory, navigateAdjustments, preserveAdjustmentNumberFocus,
  preservePendingAdjustmentFocus, restorePendingAdjustmentFocus } from './adjustmentFocus';
import type { RawPointColorAdjustmentField, SliderAdjustmentId } from './adjustmentSliderIds';
import { TINT_TRACK_GRADIENT, TEMPERATURE_TRACK_GRADIENT } from './WhiteBalanceAdjustmentControls';
import { RawPointCurveControls } from './RawPointCurveControls';
import { RawEyedropperIcon } from './RawEyedropperIcon';
import { RAW_VIGNETTE_STYLES, type RawControlId, type RawCurvePoint, type RawHistoryControlId, type RawHistoryOperation,
  type RawHistogram, type RawOpticsFlagId, type RawPointColor, type RawPointColorControlField, type RawToggleSectionId,
  type RawVignetteStyle } from './rawApi';
import type { useRawDocument } from './useRawDocument';
import { displayTemperature, displayTint, nativeTemperature } from './rawWhiteBalance';
import { updateRawDevelopmentPanelUi, useAppSettings, type RawPanelCategory } from './appSettings';

type RawCategoryId = 'basic' | 'color' | 'curves' | 'effects' | 'detail' | 'calibration';
const mixerColors = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
const mixerSwatches = ['#d7191c', '#e98200', '#d5c900', '#23a832', '#00aeb0', '#1765dc', '#7626b5', '#c00070'] as const;
// LightCraft Desktop places the previous band at negative Hue and the next at positive Hue.
const mixerHueTracks = mixerSwatches.map((center, index) => {
  const previous = mixerSwatches[(index + mixerSwatches.length - 1) % mixerSwatches.length];
  const next = mixerSwatches[(index + 1) % mixerSwatches.length];
  return `linear-gradient(to right, ${previous} 0%, ${center} 50%, ${next} 100%)`;
});
const mixerFields = ['hue', 'sat', 'lum'] as const;
const pointColorAdjustments: readonly { field: RawPointColorAdjustmentField; label: string; min: number; max: number; defaultValue: number }[] = [
  { field: 'hue_shift', label: 'hueShift', min: -100, max: 100, defaultValue: 0 },
  { field: 'sat_shift', label: 'satShift', min: -100, max: 100, defaultValue: 0 },
  { field: 'lum_shift', label: 'lumShift', min: -100, max: 100, defaultValue: 0 },
  { field: 'variance', label: 'variance', min: -100, max: 100, defaultValue: 0 },
  { field: 'range', label: 'range', min: 0, max: 100, defaultValue: 50 },
  { field: 'hue_range', label: 'hueRange', min: 0, max: 100, defaultValue: 50 },
  { field: 'sat_range', label: 'satRange', min: 0, max: 100, defaultValue: 50 },
  { field: 'lum_range', label: 'lumRange', min: 0, max: 100, defaultValue: 50 },
];
const pointColorControlFields: Record<RawPointColorAdjustmentField, RawPointColorControlField> = {
  hue_shift: 'hueShift', sat_shift: 'satShift', lum_shift: 'lumShift', variance: 'variance',
  range: 'range', hue_range: 'hueRange', sat_range: 'satRange', lum_range: 'lumRange',
};
type PointColorDraft = { document: string; revision: number; index: number; field: RawPointColorAdjustmentField; original: number; value: number };
type PointColorDeleteTarget = AdjustmentMenuPosition & { document: string; revision: number; index: number };
type PendingPointColorMutation = { kind: 'delete'; document: string; revision: number; count: number; index: number; selectedIndex: number }
  | { kind: 'reset'; document: string; revision: number; count: number };
const sections: Record<Exclude<RawCategoryId, 'curves'>, RawToggleSectionId> = { basic: 'light', color: 'color', effects: 'effects', detail: 'detail', calibration: 'calibration' };
const wbErrors: Record<string, string> = {
  raw_wb_no_valid_samples: 'awNoSamples', raw_wb_geometry_mismatch: 'wbGeometryMismatch',
  raw_wb_point_outside_source: 'wbPointOutside', raw_wb_source_unavailable: 'wbSourceUnavailable',
  raw_wb_settings_mismatch: 'wbSettingsMismatch', raw_wb_invalid_response: 'wbInvalidResponse',
  raw_wb_connection_failed: 'wbConnectionFailed', raw_wb_timeout: 'wbTimeout',
  raw_mixer_target_unavailable: 'mixerTargetUnavailable',
};
const bindings: { category: RawCategoryId; controls: RawControlId[]; ids: SliderAdjustmentId[] }[] = [
  { category: 'basic', controls: ['light.exposure', 'light.contrast', 'light.highlights', 'light.whites', 'light.shadows', 'light.blacks'],
    ids: ['exposure', 'contrast', 'highlights', 'whites', 'shadows', 'blacks'] },
  { category: 'color', controls: ['wb.temp', 'wb.tint', 'color.vibrance', 'color.saturation'], ids: ['temperature', 'tint', 'vibrance', 'saturation'] },
  { category: 'curves', controls: [], ids: [] },
  { category: 'effects', controls: ['effects.texture', 'effects.clarity', 'effects.dehaze',
    'vignette.amount', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights'],
    ids: ['effects.texture', 'effects.clarity', 'effects.dehaze',
      'vignette.amount', 'vignette.midpoint', 'vignette.feather', 'vignette.roundness', 'vignette.highlights'] },
  { category: 'detail', controls: ['detail.sharpenAmount', 'detail.sharpenRadius', 'detail.sharpenDetail', 'detail.sharpenMasking', 'detail.nrLuminance', 'detail.nrDetail',
    'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness'],
    ids: ['detail.sharpenAmount', 'detail.sharpenRadius', 'detail.sharpenDetail', 'detail.sharpenMasking', 'detail.nrLuminance', 'detail.nrDetail',
      'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness'] },
  { category: 'calibration', controls: ['calibration.shadowsTint', 'calibration.redHue', 'calibration.redSat',
    'calibration.greenHue', 'calibration.greenSat', 'calibration.blueHue', 'calibration.blueSat'],
    ids: ['calibration.shadowsTint', 'calibration.redHue', 'calibration.redSat',
      'calibration.greenHue', 'calibration.greenSat', 'calibration.blueHue', 'calibration.blueSat'] },
];
const calibrationTracks: Partial<Record<RawControlId, string>> = {
  'calibration.shadowsTint': 'linear-gradient(to right, #246123, #2c552c, #394739, #4a3d4c, #6b336b, #872c87)',
  'calibration.redHue': 'linear-gradient(to right, #e0306a, #e08a30)',
  'calibration.redSat': 'linear-gradient(to right, #7a7a7a, #e03a3a)',
  'calibration.greenHue': 'linear-gradient(to right, #b0c030, #30c08a)',
  'calibration.greenSat': 'linear-gradient(to right, #7a7a7a, #40b050)',
  'calibration.blueHue': 'linear-gradient(to right, #30a0d0, #8040d0)',
  'calibration.blueSat': 'linear-gradient(to right, #7a7a7a, #3a60e0)',
};
const calibrationHeadings: Partial<Record<RawControlId, string>> = {
  'calibration.shadowsTint': 'calibrationShadows', 'calibration.redHue': 'calibrationRed',
  'calibration.greenHue': 'calibrationGreen', 'calibration.blueHue': 'calibrationBlue',
};
const detailHeadings: Partial<Record<RawControlId, string>> = {
  'detail.sharpenAmount': 'sharpening', 'detail.nrLuminance': 'noiseReduction', 'detail.nrColor': 'colorNoiseReduction',
};
const sharpenPreviewModes: Partial<Record<RawControlId, 'grayscale' | 'detail' | 'mask'>> = {
  'detail.sharpenAmount': 'grayscale', 'detail.sharpenRadius': 'detail',
  'detail.sharpenDetail': 'detail', 'detail.sharpenMasking': 'mask',
};
const vignetteLabels: Partial<Record<RawControlId, string>> = {
  'vignette.amount': 'vignetteAmount', 'vignette.midpoint': 'vignetteMidpoint', 'vignette.feather': 'vignetteFeather',
  'vignette.roundness': 'vignetteRoundness', 'vignette.highlights': 'vignetteHighlights',
};

export function RawAdjustmentControls({ raw, disabled = false, curveHistogram = null }: {
  raw: NonNullable<ReturnType<typeof useRawDocument>>; disabled?: boolean; curveHistogram?: RawHistogram | null;
}) {
  const { t } = useTranslation();
  const settings = raw.settings;
  const locked = disabled || !!raw.locked || !!raw.editError || raw.status !== 'ready';
  const actionsLocked = locked || !!raw.historyLoading || !!raw.historyError || !raw.history;
  const panelUi = useAppSettings().rawDevelopmentPanelUi;
  const pointColorDocument = settings
    ? JSON.stringify([settings.workspaceId, settings.assetId, settings.handle, settings.generation, settings.documentToken]) : null;
  const pointColorCount = settings?.point_colors.length ?? 0;
  const initialPointColorIndex = pointColorCount && raw.pointColorRangeIndex !== null
    && raw.pointColorRangeIndex < pointColorCount ? raw.pointColorRangeIndex : pointColorCount ? 0 : null;
  const currentPointColorTarget = useRef({ document: pointColorDocument, revision: settings?.revision,
    index: initialPointColorIndex });
  const [pointColorSelection, setPointColorSelection] = useState<{ document: string | null; index: number | null }>(
    { document: pointColorDocument, index: initialPointColorIndex });
  const pointColorDraftRef = useRef<PointColorDraft | null>(null);
  const [pointColorDraft, setPointColorDraft] = useState<PointColorDraft | null>(null);
  const [pointColorEditEpoch, setPointColorEditEpoch] = useState(0);
  const [pointColorDeleteMenu, setPointColorDeleteMenu] = useState<PointColorDeleteTarget | null>(null);
  const pendingPointColorMutation = useRef<PendingPointColorMutation | null>(null);
  const previousPointColorList = useRef({ document: pointColorDocument, count: pointColorCount, cursor: raw.history?.cursor });
  const selectedPointColorIndex = pointColorCount === 0 ? null
    : pointColorSelection.document !== pointColorDocument ? 0
      : Math.min(pointColorSelection.index ?? 0, pointColorCount - 1);
  useEffect(() => {
    if (raw.pointColorRangeIndex === null) return;
    if (selectedPointColorIndex === null || !settings?.sections.color || !panelUi.categories.color || !panelUi.subcategories.pointColor)
      raw.setPointColorRangeIndex(null);
    else if (raw.pointColorRangeIndex !== selectedPointColorIndex) raw.setPointColorRangeIndex(selectedPointColorIndex);
  }, [raw.pointColorRangeIndex, selectedPointColorIndex, settings?.sections.color,
    panelUi.categories.color, panelUi.subcategories.pointColor]);
  currentPointColorTarget.current = { document: pointColorDocument, revision: settings?.revision,
    index: selectedPointColorIndex };
  useEffect(() => {
    const previous = previousPointColorList.current;
    const cursor = raw.history?.cursor;
    previousPointColorList.current = { document: pointColorDocument, count: pointColorCount, cursor };
    const pending = pendingPointColorMutation.current;
    if (pending) {
      if (pending.document !== pointColorDocument || raw.editError || raw.operationError || raw.historyError || raw.saveError) {
        pendingPointColorMutation.current = null;
      } else if (settings?.revision !== pending.revision) {
        pendingPointColorMutation.current = null;
        if (settings && pending.kind === 'delete' && pointColorCount === pending.count - 1) {
          const nextIndex = pointColorCount === 0 ? null : pending.selectedIndex === pending.index
            ? Math.min(pending.index, pointColorCount - 1)
            : pending.selectedIndex > pending.index ? pending.selectedIndex - 1 : pending.selectedIndex;
          setPointColorSelection({ document: pointColorDocument, index: nextIndex });
          return;
        }
        if (settings && pending.kind === 'reset' && pointColorCount === 0) {
          setPointColorSelection({ document: pointColorDocument, index: null });
          return;
        }
      }
    }
    setPointColorSelection(current => {
      if (current.document !== pointColorDocument || previous.document !== pointColorDocument)
        return { document: pointColorDocument, index: pointColorCount ? 0 : null };
      // Only confirmed settings updates grow this list, so selection follows the saved Native result.
      if (pointColorCount > previous.count && (cursor === undefined || previous.cursor === undefined || cursor > previous.cursor))
        return { document: pointColorDocument, index: pointColorCount - 1 };
      const index = pointColorCount ? Math.min(current.index ?? 0, pointColorCount - 1) : null;
      return index === current.index ? current : { ...current, index };
    });
  }, [pointColorDocument, pointColorCount, settings?.revision, raw.history?.cursor,
    raw.editError, raw.operationError, raw.historyError, raw.saveError]);
  const closePointColorDeleteMenu = useCallback(() => setPointColorDeleteMenu(null), []);
  useEffect(() => {
    if (pointColorDeleteMenu && (pointColorDeleteMenu.document !== pointColorDocument
      || pointColorDeleteMenu.revision !== settings?.revision || pointColorDeleteMenu.index >= pointColorCount
      || !settings?.sections.color || actionsLocked)) setPointColorDeleteMenu(null);
  }, [pointColorDeleteMenu, pointColorDocument, pointColorCount, settings?.revision, settings?.sections.color, actionsLocked]);
  useEffect(() => {
    const draft = pointColorDraftRef.current ?? pointColorDraft;
    if (!draft) return;
    if (draft.document !== pointColorDocument || draft.revision !== settings?.revision
      || !settings?.point_colors[draft.index] || raw.editError || raw.operationError || raw.historyError || raw.saveError) {
      pointColorDraftRef.current = null;
      setPointColorDraft(null);
    }
  }, [pointColorDocument, settings?.revision, settings?.point_colors, pointColorDraft,
    raw.editError, raw.operationError, raw.historyError, raw.saveError]);
  const setCategoryOpen = (category: RawPanelCategory, open: boolean) => updateRawDevelopmentPanelUi(current => ({
    ...current, categories: { ...current.categories, [category]: open },
  }));
  const panel = useRef<HTMLDivElement>(null);
  const operate = (operation: RawHistoryOperation) => {
    if (panel.current) commitAdjustmentEdits(panel.current);
    raw.operate(operation);
  };
  const operateCurve = (channel: 'master' | 'red' | 'green' | 'blue', points: RawCurvePoint[]) => operate({
    kind: 'curve', metadata: { channel }, points: points.map(({ x, y }) => [x, y] as [number, number]),
  });
  const beginPointColorEdit = (index: number, field: RawPointColorAdjustmentField) => {
    const current = pointColorDraftRef.current;
    if (current?.document === pointColorDocument && current.revision === settings?.revision
      && current.index === index && current.field === field) return;
    const color = settings?.point_colors[index];
    if (!pointColorDocument || !color || !settings?.sections.color || actionsLocked && !raw.pointColorInputEnabled) return;
    const value = color[field];
    const edit = { document: pointColorDocument, revision: settings.revision, index, field, original: value, value };
    if (!raw.beginPointColorInteraction(`pointColor.${index}.${pointColorControlFields[field]}`, value)) return;
    pointColorDraftRef.current = edit;
    setPointColorDraft(edit);
  };
  const changePointColorEdit = (index: number, field: RawPointColorAdjustmentField, value: number) => {
    const current = pointColorDraftRef.current;
    if (!current || current.document !== pointColorDocument || current.revision !== settings?.revision
      || current.index !== index || current.field !== field) return;
    const next = { ...current, value };
    pointColorDraftRef.current = next;
    setPointColorDraft(next);
    raw.updatePointColorInteraction(value);
  };
  const commitPointColorEdit = () => {
    const edit = pointColorDraftRef.current;
    if (!edit) return;
    pointColorDraftRef.current = null;
    // Indexed Native controls are valid only for the document snapshot where this gesture began.
    if (edit.document !== pointColorDocument || edit.revision !== settings?.revision
      || !settings?.point_colors[edit.index] || !settings.sections.color || actionsLocked && !raw.pointColorInputEnabled) {
      setPointColorDraft(null);
      raw.cancelPointColorInteraction();
      return;
    }
    // Slider unmount cleanup treats a still-owned draft as cancellation; release it before a commit.
    pointColorDraftRef.current = null;
    setPointColorDraft(edit);
    raw.finishPointColorInteraction();
  };
  const cancelPointColorEdit = (index: number, field: RawPointColorAdjustmentField) => {
    const edit = pointColorDraftRef.current;
    if (!edit || edit.index !== index || edit.field !== field) return;
    pointColorDraftRef.current = null;
    setPointColorDraft(null);
    raw.cancelPointColorInteraction();
  };
  const resetPointColorControl = (index: number, field: RawPointColorAdjustmentField) => {
    const target = currentPointColorTarget.current;
    if (!pointColorDocument || pointColorDocument !== target.document || settings?.revision !== target.revision
      || index !== target.index || !settings?.point_colors[index] || !settings.sections.color || actionsLocked) return;
    pointColorDraftRef.current = null;
    setPointColorDraft(null);
    // Unmount all Point Color sliders so no other field's stale local draft can commit after Reset.
    setPointColorEditEpoch(epoch => epoch + 1);
    raw.operate({ kind: 'pointColorControlReset', metadata: {
      control: `pointColor.${index}.${pointColorControlFields[field]}`,
    } });
  };
  const deletePointColor = (index: number, document: string | null, revision: number | undefined) => {
    const currentSettings = settings;
    if (!document || !currentSettings || document !== pointColorDocument || revision !== currentSettings.revision
      || !currentSettings.point_colors[index] || !currentSettings.sections.color || actionsLocked || pendingPointColorMutation.current) return;
    pendingPointColorMutation.current = { kind: 'delete', document, revision: currentSettings.revision,
      count: currentSettings.point_colors.length, index,
      selectedIndex: selectedPointColorIndex ?? 0 };
    pointColorDraftRef.current = null;
    setPointColorDraft(null);
    // Deletion shifts every later index, so no unconfirmed slider callback may survive it.
    setPointColorEditEpoch(epoch => epoch + 1);
    setPointColorDeleteMenu(null);
    raw.operate({ kind: 'pointColorDelete', metadata: { index } });
  };
  const resetPointColors = (document: string | null, revision: number | undefined) => {
    const currentSettings = settings;
    if (!document || !currentSettings || document !== pointColorDocument || revision !== currentSettings.revision
      || currentSettings.point_colors.length === 0 || !currentSettings.sections.color || actionsLocked
      || pendingPointColorMutation.current) return;
    pendingPointColorMutation.current = { kind: 'reset', document, revision: currentSettings.revision,
      count: currentSettings.point_colors.length };
    pointColorDraftRef.current = null;
    setPointColorDraft(null);
    // Reset removes every indexed control, so stale slider callbacks must not cross the History boundary.
    setPointColorEditEpoch(epoch => epoch + 1);
    setPointColorDeleteMenu(null);
    raw.operate({ kind: 'pointColorReset', metadata: {} });
  };
  const openPointColorDeleteMenu = (index: number, event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!settings || actionsLocked || pendingPointColorMutation.current || !settings.sections.color || !settings.point_colors[index]) return;
    setPointColorDeleteMenu({ document: pointColorDocument!, revision: settings.revision, index,
      trigger: event.currentTarget, x: event.clientX, y: event.clientY });
  };
  useEffect(() => { if (!actionsLocked && panel.current) restorePendingAdjustmentFocus(panel.current); }, [actionsLocked]);
  return <div className="raw-adjustment-controls" ref={panel} onPointerDownCapture={event => {
    if (event.target instanceof Element && event.target.closest('.adjustment-reset, .adjustment-category-actions button, .raw-wb-state-actions button, .raw-adjustment-subsection-header button, .raw-vignette-mode label, .raw-grading-band label'))
      preserveAdjustmentNumberFocus(event);
  }}>
    <label className="raw-optics-flag raw-camera-local-tone">
      <input type="checkbox" checked={settings?.cameraLocalTone ?? false} disabled={actionsLocked}
        onChange={event => operate({ kind: 'opticsFlag', metadata: {
          control: 'profile.camera_local_tone', enabled: event.currentTarget.checked,
        } })} />
      <span>{t('workspace.rawPreview.cameraLocalTone')}</span>
    </label>
    {settings && bindings.map(({ category, controls, ids }) => <RawCategory key={category} category={category}
      expanded={panelUi.categories[category]} onExpandedChange={open => { if (category === 'color' && !open) {
        raw.toggleMixerTarget(null); raw.cancelPointColorPick(); raw.setPointColorRangeIndex(null);
      } setCategoryOpen(category, open); }}
      enabled={category === 'curves' || settings.sections[sections[category]]} disabled={actionsLocked}
      resetDisabled={actionsLocked || category === 'color' && !settings.wb.available}
      onToggle={() => { if (category !== 'curves') operate({ kind: 'sectionToggle', metadata: { section: sections[category],
        enabled: !settings.sections[sections[category]] } }); if (category === 'color' && settings.sections.color) raw.setPointColorRangeIndex(null); }}
      onReset={category === 'effects' || category === 'curves' ? undefined : () => {
        if (category === 'color') operate({ kind: 'colorReset', metadata: {} });
        else operate({ kind: 'sectionReset', metadata: { section: sections[category] } });
      }}
      resetLabel={category === 'color' ? t('workspace.rawPreview.colorReset') : undefined}
      showActions={category !== 'curves'} headerActions={category === 'curves' ? <button type="button"
        className="adjustment-category-reset" disabled={actionsLocked} aria-label={t('workspace.resetCategory')}
        title={t('workspace.resetCategory')} onClick={() => operate({ kind: 'curveReset', metadata: { channel: 'point' } })}
        onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{t('workspace.reset')}</button> : undefined}>
      {category === 'color' && <div className="raw-wb-state-row">
        <p className="edit-source-note">{settings.wb.available ? `${settings.wb.mode} · Kelvin` : t('workspace.rawPreview.wbUnavailable')}</p>
        <div className="raw-wb-state-actions">
          <button type="button" className="adjustment-category-icon raw-auto-wb" data-category-command
            disabled={actionsLocked || !settings.sections.color || !settings.wb.available || !settings.wbAutoAvailable}
            onClick={() => operate({ kind: 'wbAuto', metadata: {} })} aria-label={t('workspace.rawPreview.aw')}
            title={t('workspace.rawPreview.aw')} onFocus={focusAdjustmentCategory}
            onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>AW</button>
          <button type="button" className={`adjustment-category-icon raw-wb-pick${raw.pickActive ? ' is-selected' : ''}`}
            disabled={actionsLocked || !raw.pickAvailable} aria-pressed={!!raw.pickActive}
            aria-label={t('workspace.rawPreview.wbPick')} title={t('workspace.rawPreview.wbPick')}
            onClick={() => { if (panel.current) commitAdjustmentEdits(panel.current); raw.togglePick(); }}
            onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
            <RawEyedropperIcon />
          </button>
          <button type="button" className="adjustment-reset raw-wb-reset"
            disabled={actionsLocked || !settings.sections.color || !settings.wb.available}
            aria-label={t('workspace.rawPreview.wbReset')} title={t('workspace.rawPreview.wbReset')}
            onClick={() => operate({ kind: 'wbReset', metadata: {} })}
            onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>↺</button>
        </div>
      </div>}
      {category === 'effects' && <RawSubcategoryHeader name={t('workspace.rawPreview.basicEffects')}
        disabled={actionsLocked} onReset={() => operate({ kind: 'sectionReset', metadata: { section: 'effects' } })} />}
        {category === 'curves' && <RawPointCurveControls key={raw.assetId} histogram={curveHistogram} curve={{ ...settings.curve,
          ...(raw.targetedCurvePoints?.channel ? { [raw.targetedCurvePoints.channel]: raw.targetedCurvePoints.points } : {}) }}
          channel={raw.curveChannel} onChannelChange={raw.setCurveChannel}
          targetedActive={raw.targetedCurveActive} onToggleTargeted={raw.toggleTargetedCurve}
          editDisabled={actionsLocked || !!raw.mixerTargetActive} syncKey={raw.operationError ?? raw.editError ?? raw.saveError}
        onReset={channel => operate({ kind: 'curveReset', metadata: { channel } })}
        onPointEdit={operateCurve} onDragStart={channel => raw.beginCurveInteraction(channel)}
        onDragChange={(_channel, points) => raw.updateCurveInteraction(points)}
        onDragCancel={() => raw.cancelCurveInteraction()}
          onDragCommit={({ channel, after, changed }) => raw.finishCurveInteraction(channel, after, changed)} />}
      <div className={category === 'detail' ? 'raw-detail-controls' : undefined}>{controls.map((control, index) => {
        const spec = settings.controls.find(spec => spec.id === control)!;
        const id = ids[index];
        const nativeValue = raw.desired?.[control] ?? settings.values[control];
        const relativeWb = settings.wb.scale === 'legacy';
        const relativeWbControl = relativeWb && control.startsWith('wb.');
        const value = control === 'wb.temp' ? displayTemperature(nativeValue, settings.wb.scale)
          : control === 'wb.tint' && relativeWb ? displayTint(nativeValue) : nativeValue;
        const min = relativeWbControl ? -100 : spec.min;
        const max = relativeWbControl ? 100 : spec.max;
        const trackGradient = calibrationTracks[control] ?? (control.startsWith('grading.') && control.endsWith('.hue') ? 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' : control === 'wb.temp' ? TEMPERATURE_TRACK_GRADIENT : control === 'wb.tint' ? TINT_TRACK_GRADIENT : undefined);
        const enabled = category === 'curves' ? true : settings.sections[sections[category]];
        const dependent = control.startsWith('vignette.') && control !== 'vignette.amount'
          && (raw.desired?.['vignette.amount'] ?? settings.values['vignette.amount']) === 0;
        const processDependent = (control === 'detail.sharpenRadius' || control === 'detail.sharpenDetail') && settings.process < 3;
        const labelKey = category === 'detail' || category === 'effects' || category === 'calibration' ? `rawPreview.${category === 'calibration' ? 'calibration' + control.split('.')[1][0].toUpperCase() + control.split('.')[1].slice(1) : vignetteLabels[control] ?? control.split('.')[1]}` : id;
        return <Fragment key={`${raw.assetId}:${control}`}>
          {control === 'vignette.amount' && <>
            <div className="raw-adjustment-subcategory-divider" aria-hidden="true" />
            <RawSubcategoryHeader name={t('workspace.rawPreview.vignette')} disabled={actionsLocked} className="is-vignette"
              onReset={() => operate({ kind: 'sectionReset', metadata: { section: 'vignette' } })} />
            <RawVignetteMode value={settings.vignetteStyle} disabled={actionsLocked || !enabled}
              onReselect={() => { if (panel.current) commitAdjustmentEdits(panel.current); }}
              onChange={style => operate({ kind: 'vignetteStyle', metadata: { style } })} />
          </>}
          {detailHeadings[control] && <h4 className="adjustment-subsection-title">{t(`workspace.rawPreview.${detailHeadings[control]}`)}</h4>}
          {calibrationHeadings[control] && <h4 className="adjustment-subsection-title">{t(`workspace.rawPreview.${calibrationHeadings[control]}`)}</h4>}
          <AdjustmentSlider adjustmentId={id} className={dependent ? 'is-dependent-disabled' : undefined}
          commitPolicy="operation-boundary" hideToggle
          trackGradient={trackGradient} valueSuffix={control.endsWith('.hue') ? '°' : control === 'wb.temp' && !relativeWb ? 'K' : undefined}
          label={t(`workspace.${labelKey}`)} accessibleLabel={control === 'detail.nrDetail' || control === 'detail.nrColorDetail'
            ? t(`workspace.${labelKey}Name`) : undefined} enabled={enabled} onToggle={() => {}}
          onReset={() => operate({ kind: 'controlReset', metadata: { control } })} onBegin={() => raw.beginControls(control)}
          value={value} min={min} max={max} step={relativeWbControl ? 1 : spec.step}
          precision={relativeWbControl ? 0 : spec.precision}
          defaultValue={relativeWbControl ? 0 : spec.default}
          resetLabel={t(control.startsWith('wb.') ? 'workspace.rawPreview.wbResetAsShot' : `workspace.${labelKey}Reset`)} valueLabel={t(`workspace.${labelKey}Value`)}
          valueText={`${value.toFixed(relativeWbControl ? 0 : spec.precision)}${control.endsWith('.hue') ? '°' : control === 'wb.temp' && !relativeWb ? ' K' : control === 'light.exposure' ? ' EV' : ''}`}
          onTemporaryPreview={sharpenPreviewModes[control]
            ? active => raw.setSharpenPreview(active ? sharpenPreviewModes[control]! : null) : undefined}
          disabled={locked || !enabled || dependent || processDependent || control.startsWith('wb.') && !settings.wb.available}
          resetDisabled={actionsLocked || dependent || processDependent || control.startsWith('wb.') && !settings.wb.available}
          onChange={value => raw.changeControls({ [control]: control === 'wb.temp' ? nativeTemperature(value, settings.wb.scale) : value })}
          onCommit={() => raw.flushControls(control)} /></Fragment>;
      })}</div>
      {category === 'color' && <RawColorMixer raw={raw} color={panelUi.selection.mixerColor} onColorChange={mixerColor =>
        updateRawDevelopmentPanelUi(current => ({ ...current, selection: { ...current.selection, mixerColor } }))}
        open={panelUi.subcategories.mixer} onOpenChange={mixer => { if (!mixer) raw.toggleMixerTarget(null); updateRawDevelopmentPanelUi(current => ({
          ...current, subcategories: { ...current.subcategories, mixer },
        })); }} locked={actionsLocked || !settings.sections.color}
        onReset={() => operate({ kind: 'sectionReset', metadata: { section: 'mixer' } })} operate={operate} panel={panel} />}
      {category === 'color' && <RawPointColorPicker colors={settings.point_colors} selectedIndex={selectedPointColorIndex}
        showRange={raw.pointColorRangeIndex !== null} onRangeChange={raw.setPointColorRangeIndex}
        valueDraft={pointColorDraft} editEpoch={pointColorEditEpoch} document={pointColorDocument} revision={settings.revision}
        controlsDisabled={actionsLocked || !settings.sections.color}
        sliderDisabled={(actionsLocked && !raw.pointColorInputEnabled) || !settings.sections.color}
        deletePending={!!pendingPointColorMutation.current}
        resetPending={pendingPointColorMutation.current?.kind === 'reset'}
        onResetAll={() => resetPointColors(pointColorDocument, settings.revision)}
        onDeleteSelected={index => deletePointColor(index, pointColorDocument, settings.revision)}
        onSwatchContextMenu={openPointColorDeleteMenu}
        onAdjustmentBegin={beginPointColorEdit} onAdjustmentChange={changePointColorEdit} onAdjustmentCommit={commitPointColorEdit}
        onAdjustmentCancel={cancelPointColorEdit} onAdjustmentReset={resetPointColorControl}
        pickActive={raw.pointColorPickActive} pickDisabled={actionsLocked || !raw.pointColorPickAvailable}
        onPickToggle={() => { if (panel.current) commitAdjustmentEdits(panel.current); raw.togglePointColorPick(); }}
        onPickCancel={raw.cancelPointColorPick}
        onSelect={index => { if (panel.current) commitAdjustmentEdits(panel.current); setPointColorSelection({ document: pointColorDocument, index });
          if (raw.pointColorRangeIndex !== null) raw.setPointColorRangeIndex(index); }}
        open={panelUi.subcategories.pointColor} onOpenChange={pointColor => { if (!pointColor) raw.setPointColorRangeIndex(null);
          updateRawDevelopmentPanelUi(current => ({ ...current, subcategories: { ...current.subcategories, pointColor } })); }} />}
      {category === 'color' && <RawColorGrading raw={raw} band={panelUi.selection.gradingBand} onBandChange={gradingBand =>
        updateRawDevelopmentPanelUi(current => ({ ...current, selection: { ...current.selection, gradingBand } }))}
        open={panelUi.subcategories.grading} onOpenChange={grading => updateRawDevelopmentPanelUi(current => ({
          ...current, subcategories: { ...current.subcategories, grading },
        }))} locked={actionsLocked || !settings.sections.color}
        operate={operate} panel={panel} />}
      {category === 'detail' && <RawLensCorrections key={raw.assetId} raw={raw} locked={actionsLocked} operate={operate}
        expanded={panelUi.subcategories.lensCorrections} onExpandedChange={lensCorrections => updateRawDevelopmentPanelUi(current => ({
          ...current, subcategories: { ...current.subcategories, lensCorrections },
        }))}
        defringeOpen={panelUi.subcategories.defringe} onDefringeOpenChange={defringe => updateRawDevelopmentPanelUi(current => ({
          ...current, subcategories: { ...current.subcategories, defringe },
        }))} />}
    </RawCategory>)}
    {raw.operationError && <p role="alert">{t(`workspace.rawPreview.${wbErrors[raw.operationError] ?? 'awFailed'}`)}</p>}
    {raw.regenerating && <p role="status">{t('workspace.rawPreview.regenerating')}</p>}
    {raw.regenerationError && <div role="alert"><p>{t('workspace.rawPreview.regenerationFailed')}</p>
      <button className="tool-button" type="button" disabled={disabled || raw.regenerating}
        onClick={raw.retryRegeneration}>{t('workspace.rawPreview.retryRegeneration')}</button></div>}
    {raw.saveError && <div role="alert"><p>{t(raw.saveError === 'raw_recipe_revision_conflict'
      ? 'workspace.rawPreview.saveConflict' : 'workspace.rawPreview.saveFailed')}</p>
      <button className="tool-button" type="button" disabled={disabled || raw.regenerating || raw.saving}
        onClick={() => { void raw.retrySave(); }}>{t('workspace.rawPreview.retrySave')}</button></div>}
    {raw.displayError && <div role="alert"><p>{t('workspace.rawPreview.error')}</p>
      <button className="tool-button" type="button" disabled={disabled || raw.locked}
        onClick={raw.retryPreview}>{t('workspace.rawPreview.retry')}</button></div>}
    {raw.editError && <div role="alert"><p>{t('workspace.rawPreview.editFailed')}</p>
      <button className="tool-button" type="button" disabled={disabled || raw.locked}
        onClick={raw.retryControls}>{t('workspace.rawPreview.retry')}</button></div>}
    {pointColorDeleteMenu && <AdjustmentContextMenu target={pointColorDeleteMenu}
      menuLabel={t('workspace.rawPreview.pointColor.entriesLabel')} className="raw-point-color-context-menu"
      singleAction={{ label: t('workspace.rawPreview.pointColor.delete'), onSelect: () => deletePointColor(
        pointColorDeleteMenu.index, pointColorDeleteMenu.document, pointColorDeleteMenu.revision) }}
      onClose={closePointColorDeleteMenu} />}
  </div>;
}

function RawVignetteMode({ value, disabled, onChange, onReselect }: {
  value: RawVignetteStyle; disabled: boolean; onChange: (style: RawVignetteStyle) => void; onReselect: () => void;
}) {
  const { t } = useTranslation();
  const name = useId();
  return <div className="binary-radio-choice raw-vignette-mode" role="radiogroup" aria-label={t('workspace.rawPreview.vignetteMode')}
    onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.target as HTMLElement)}>
    <span>{t('workspace.rawPreview.mode')}</span>
    <div className="binary-radio-options">
      {RAW_VIGNETTE_STYLES.map(style => <label key={style}>
        <input type="radio" name={name} value={style} checked={value === style} disabled={disabled}
          onClick={() => { if (value === style) onReselect(); }} onChange={event => {
          if (style === value) return;
          // The operation lock temporarily disables this radio; retain focus unless the user leaves it.
          if (document.activeElement === event.currentTarget) preservePendingAdjustmentFocus(event.currentTarget);
          onChange(style);
        }} />
        <span>{t(`workspace.rawPreview.vignetteStyles.${style}`)}</span>
      </label>)}
    </div>
  </div>;
}

function RawSubcategoryHeader({ name, disabled, onReset, className = '' }: { name: string; disabled: boolean; onReset: () => void; className?: string }) {
  const { t } = useTranslation();
  return <div className={`raw-adjustment-subsection-header ${className}`}>
    <h4 className="adjustment-subsection-title raw-adjustment-subsection-title" tabIndex={0}
      onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{name}</h4>
    <button type="button" className="adjustment-category-reset" disabled={disabled} onClick={onReset}
      aria-label={t('workspace.rawPreview.resetSubcategory', { name })} title={t('workspace.rawPreview.resetSubcategory', { name })}
      onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{t('workspace.reset')}</button>
  </div>;
}

function RawColorMixer({ raw, color, onColorChange, open, onOpenChange, locked, onReset, operate, panel }: {
  raw: NonNullable<ReturnType<typeof useRawDocument>>; color: typeof mixerColors[number];
  onColorChange: (color: typeof mixerColors[number]) => void; open: boolean; onOpenChange: (open: boolean) => void;
  locked: boolean; onReset: () => void; operate: (operation: RawHistoryOperation) => void; panel: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  const settings = raw.settings!;
  return <section className="raw-color-mixer">
    <div className="raw-adjustment-subsection-header">
      <button type="button" className="raw-color-mixer-title" aria-expanded={open} aria-controls={contentId}
        onClick={() => onOpenChange(!open)} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
        <span className="adjustment-category-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span>{t('workspace.rawPreview.mixer.title')}</span>
      </button>
      <button type="button" className="adjustment-category-reset" disabled={locked}
        aria-label={t('workspace.rawPreview.mixer.reset')} title={t('workspace.rawPreview.mixer.reset')}
        onClick={onReset} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{t('workspace.reset')}</button>
    </div>
    {open && <div id={contentId} className="raw-color-mixer-content">
      <div role="radiogroup" aria-label={t('workspace.rawPreview.mixer.colorsLabel')} className="raw-color-mixer-swatches">
        {mixerColors.map((name, index) => <button key={name} type="button" role="radio" aria-checked={color === name}
          aria-label={t(`workspace.rawPreview.mixer.colorNames.${name}`)} title={t(`workspace.rawPreview.mixer.colorNames.${name}`)}
          className={`raw-color-mixer-swatch${color === name ? ' is-selected' : ''}`} style={{ '--mixer-swatch': mixerSwatches[index] } as CSSProperties}
          tabIndex={color === name ? 0 : -1}
          onClick={() => { if (panel.current) commitAdjustmentEdits(panel.current); onColorChange(name); }}
          onFocus={focusAdjustmentCategory} onKeyDown={event => {
            if (navigateAdjustments(event.nativeEvent, event.currentTarget)) return;
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
              : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
            if (!delta) { navigateAdjustments(event.nativeEvent, event.currentTarget); return; }
            event.preventDefault();
            const nextIndex = (index + delta + mixerColors.length) % mixerColors.length;
            const nextColor = mixerColors[nextIndex];
            if (panel.current) commitAdjustmentEdits(panel.current);
            onColorChange(nextColor);
            event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus();
          }} />)}
      </div>
      <div className="raw-mixer-target-tools" role="group" aria-label={t('workspace.rawPreview.mixer.targetTools')}>
        <span className="raw-curve-channel raw-curve-target raw-mixer-target-icon" aria-hidden="true"><RawEyedropperIcon /></span>
        {(['hue', 'sat', 'lum'] as const).map(target => <button key={target} type="button"
          className={`raw-curve-channel raw-mixer-target-button${raw.mixerTargetActive === target ? ' is-selected' : ''}`}
          aria-label={t(`workspace.rawPreview.mixer.targets.${target}`)} title={t(`workspace.rawPreview.mixer.targets.${target}`)}
          aria-pressed={raw.mixerTargetActive === target} disabled={locked || raw.status !== 'ready' || !!raw.locked || raw.beforeRequested}
          onClick={() => { if (panel.current) commitAdjustmentEdits(panel.current); raw.toggleMixerTarget(target); }}
          onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
          {t(`workspace.rawPreview.mixer.targetLabels.${target}`)}</button>)}
      </div>
      {mixerFields.map(field => {
        const control = `mixer.${color}.${field}` as RawControlId;
        const spec = settings.controls.find(item => item.id === control)!;
        return <AdjustmentSlider key={control} adjustmentId={control} commitPolicy="operation-boundary" hideToggle
          trackGradient={field === 'hue' ? mixerHueTracks[mixerColors.indexOf(color)] : undefined}
          label={t(`workspace.rawPreview.mixer.colors.${color}.${field}`)}
          enabled={settings.sections.color} onToggle={() => {}} onReset={() => operate({ kind: 'controlReset', metadata: { control } })}
          onBegin={() => raw.beginControls(control)} value={raw.mixerTargetValues?.[control] ?? raw.desired?.[control] ?? settings.values[control]}
          min={spec.min} max={spec.max} step={spec.step} precision={spec.precision} defaultValue={spec.default}
          resetLabel={t(`workspace.rawPreview.mixer.colors.${color}.${field}Reset`)}
          valueLabel={t(`workspace.rawPreview.mixer.colors.${color}.${field}Value`)}
          valueText={(raw.mixerTargetValues?.[control] ?? raw.desired?.[control] ?? settings.values[control]).toFixed(spec.precision)}
          disabled={locked} resetDisabled={locked}
          onChange={value => raw.changeControls({ [control]: value })} onCommit={() => raw.flushControls(control)} />;
      })}
    </div>}
  </section>;
}

function RawColorGrading({ raw, band, onBandChange, open, onOpenChange, locked, operate, panel }: {
  raw: NonNullable<ReturnType<typeof useRawDocument>>; band: 'shadows' | 'midtones' | 'highlights';
  onBandChange: (band: 'shadows' | 'midtones' | 'highlights') => void; open: boolean; onOpenChange: (open: boolean) => void;
  locked: boolean; operate: (operation: RawHistoryOperation) => void; panel: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  const settings = raw.settings!;
  const controls = [`grading.${band}.hue`, `grading.${band}.sat`, `grading.${band}.lum`, 'grading.blending', 'grading.balance'] as RawControlId[];
  return <section className="raw-color-grading">
    <div className="raw-adjustment-subsection-header">
      <button type="button" className="raw-color-grading-title" aria-expanded={open} aria-controls={contentId}
        onClick={() => onOpenChange(!open)} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
        <span className="adjustment-category-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span>{t('workspace.rawPreview.gradingCategory')}</span>
      </button>
      <button type="button" className="adjustment-category-reset" disabled={locked}
        aria-label={t('workspace.rawPreview.gradingReset')} title={t('workspace.rawPreview.gradingReset')}
        onClick={() => operate({ kind: 'sectionReset', metadata: { section: 'grading' } })}
        onFocus={focusAdjustmentCategory} onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{t('workspace.reset')}</button>
    </div>
    {open && <div id={contentId} className="raw-color-grading-content">
      <div className="binary-radio-choice raw-grading-band" role="radiogroup" aria-label={t('workspace.rawPreview.gradingBand')}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.target as HTMLElement)}>
        <div className="binary-radio-options">
          {(['shadows', 'midtones', 'highlights'] as const).map(option => <label key={option}>
            <input type="radio" name="raw-grading-band" checked={band === option} disabled={locked}
              onFocus={focusAdjustmentCategory} onChange={event => {
                const active = document.activeElement;
                if (active === event.currentTarget || active instanceof HTMLInputElement
                  && active.matches('.adjustment-number') && panel.current?.contains(active))
                  preservePendingAdjustmentFocus(event.currentTarget);
                if (panel.current) commitAdjustmentEdits(panel.current);
                onBandChange(option);
              }} />
            <span>{t(`workspace.rawPreview.gradingBands.${option}`)}</span>
          </label>)}
        </div>
      </div>
      {controls.map(control => {
        const spec = settings.controls.find(item => item.id === control)!;
        const value = raw.desired?.[control] ?? settings.values[control];
        const hue = control.endsWith('.hue');
        return <AdjustmentSlider key={control} adjustmentId={control} commitPolicy="operation-boundary" hideToggle
          trackGradient={hue ? 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' : undefined}
          valueSuffix={hue ? '°' : undefined} label={t(`workspace.rawPreview.${control}`)}
          enabled={settings.sections.color} onToggle={() => {}} value={value}
          min={spec.min} max={spec.max} step={spec.step} precision={spec.precision} defaultValue={spec.default}
          valueText={`${value.toFixed(spec.precision)}${hue ? '°' : ''}`}
          resetLabel={t(`workspace.rawPreview.${control}Reset`)} valueLabel={t(`workspace.rawPreview.${control}Value`)}
          disabled={locked} resetDisabled={locked}
          onBegin={() => raw.beginControls(control)} onChange={next => raw.changeControls({ [control]: next })}
          onCommit={() => raw.flushControls(control)} onReset={() => operate({ kind: 'controlReset', metadata: { control } })} />;
      })}
    </div>}
  </section>;
}

function RawPointColorPicker({ colors, selectedIndex, showRange, onRangeChange, valueDraft, editEpoch, document, revision, controlsDisabled, sliderDisabled = controlsDisabled, deletePending, resetPending,
  onResetAll, onDeleteSelected, onSwatchContextMenu, onAdjustmentBegin, onAdjustmentChange, onAdjustmentCommit, onAdjustmentCancel, onAdjustmentReset,
  pickActive, pickDisabled, onPickToggle, onPickCancel, onSelect, open, onOpenChange }: {
  colors: RawPointColor[]; selectedIndex: number | null; showRange: boolean; onRangeChange: (index: number | null) => void; onSelect: (index: number) => void;
  valueDraft: PointColorDraft | null; editEpoch: number; document: string | null; revision: number; controlsDisabled: boolean; sliderDisabled?: boolean;
  deletePending: boolean; resetPending: boolean; onResetAll: () => void;
  onDeleteSelected: (index: number) => void; onSwatchContextMenu: (index: number, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onAdjustmentBegin: (index: number, field: RawPointColorAdjustmentField) => void;
  onAdjustmentChange: (index: number, field: RawPointColorAdjustmentField, value: number) => void;
  onAdjustmentCommit: () => void;
  onAdjustmentCancel: (index: number, field: RawPointColorAdjustmentField) => void;
  onAdjustmentReset: (index: number, field: RawPointColorAdjustmentField) => void;
  pickActive: boolean; pickDisabled: boolean; onPickToggle: () => void; onPickCancel: () => void;
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  return <section className="raw-point-color">
    <div className="raw-adjustment-subsection-header">
      <button type="button" className="raw-point-color-title" aria-expanded={open} aria-controls={contentId}
        onClick={() => { if (open) onPickCancel(); onOpenChange(!open); }} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
        <span className="adjustment-category-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span>{t('workspace.rawPreview.pointColor.title')}</span>
      </button>
      <button type="button" className="adjustment-category-reset" disabled={controlsDisabled || colors.length === 0 || resetPending || deletePending}
        aria-label={t('workspace.rawPreview.resetSubcategory', { name: t('workspace.rawPreview.pointColor.title') })}
        title={t('workspace.rawPreview.resetSubcategory', { name: t('workspace.rawPreview.pointColor.title') })}
        onClick={onResetAll} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{t('workspace.reset')}</button>
    </div>
    {open && <div id={contentId} className="raw-point-color-content">
      {colors.length === 0
        ? <div className="raw-point-color-empty">
          <button type="button" className={`raw-point-color-pick${pickActive ? ' is-selected' : ''}`} disabled={pickDisabled}
            aria-pressed={pickActive} aria-label={t(pickActive ? 'workspace.rawPreview.pointColor.pickActive' : 'workspace.rawPreview.pointColor.pick')}
            title={t(pickActive ? 'workspace.rawPreview.pointColor.pickActive' : 'workspace.rawPreview.pointColor.pick')} onClick={onPickToggle}>
            <RawEyedropperIcon />
          </button>
          <span>{t('workspace.rawPreview.pointColor.empty')}</span>
        </div>
        : <>
          <div className="raw-point-color-empty">
            <button type="button" className={`raw-point-color-pick${pickActive ? ' is-selected' : ''}`} disabled={pickDisabled}
              aria-pressed={pickActive} aria-label={t(pickActive ? 'workspace.rawPreview.pointColor.pickActive' : 'workspace.rawPreview.pointColor.pick')}
              title={t(pickActive ? 'workspace.rawPreview.pointColor.pickActive' : 'workspace.rawPreview.pointColor.pick')} onClick={onPickToggle}>
              <RawEyedropperIcon />
            </button>
          </div>
          <div className="raw-point-color-swatches" role="group" aria-label={t('workspace.rawPreview.pointColor.entriesLabel')}>
            {colors.map((color, index) => <button key={index} type="button" className={`raw-point-color-swatch${selectedIndex === index ? ' is-selected' : ''}`}
              style={{ '--point-color-swatch': `oklch(${color.lum} ${color.chroma} ${color.hue})` } as CSSProperties}
              aria-pressed={selectedIndex === index} aria-label={t('workspace.rawPreview.pointColor.entry', { index: index + 1 })}
              title={t('workspace.rawPreview.pointColor.entry', { index: index + 1 })} data-point-color-index={index}
              onClick={() => onSelect(index)} onFocus={focusAdjustmentCategory}
              onContextMenu={event => onSwatchContextMenu(index, event)}
              onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)} />)}
          </div>
          {selectedIndex !== null && colors[selectedIndex] && <div className="raw-point-color-adjustments">
            {pointColorAdjustments.map(({ field, label, min, max, defaultValue }) => {
              const storedValue = colors[selectedIndex][field];
              const draftMatches = valueDraft?.document === document && valueDraft.revision === revision
                && valueDraft.index === selectedIndex && valueDraft.field === field;
              const value = draftMatches ? valueDraft.value : storedValue;
              return <AdjustmentSlider key={`${field}-${editEpoch}`} adjustmentId={`pointColor.${selectedIndex}.${pointColorControlFields[field]}`}
                commitPolicy="operation-boundary" hideToggle label={t(`workspace.rawPreview.pointColor.adjustments.${label}`)}
                value={value} min={min} max={max} step={1} precision={0} defaultValue={defaultValue} valueText={value.toFixed(0)}
                valueLabel={t(`workspace.rawPreview.pointColor.adjustments.${label}Value`)}
                resetLabel={t(`workspace.rawPreview.pointColor.adjustments.${label}Reset`)}
                enabled onToggle={() => {}} disabled={sliderDisabled || !document || selectedIndex >= colors.length}
                resetDisabled={controlsDisabled || !document || selectedIndex >= colors.length || value === defaultValue}
                cancelEditOnReset onCancel={() => onAdjustmentCancel(selectedIndex, field)}
                onBegin={() => onAdjustmentBegin(selectedIndex, field)}
                onChange={next => onAdjustmentChange(selectedIndex, field, next)} onCommit={onAdjustmentCommit}
                onReset={() => onAdjustmentReset(selectedIndex, field)} />;
            })}
          </div>}
          {selectedIndex !== null && colors[selectedIndex] && <div className="raw-point-color-actions">
            <label className="raw-optics-flag raw-point-color-range">
              <input type="checkbox" checked={showRange} disabled={controlsDisabled || deletePending}
                onChange={event => onRangeChange(event.currentTarget.checked ? selectedIndex : null)} />
              <span>{t('workspace.rawPreview.pointColor.showRange')}</span>
            </label>
            <button type="button" className="adjustment-category-reset" disabled={controlsDisabled || deletePending}
              aria-label={t('workspace.rawPreview.pointColor.delete')} title={t('workspace.rawPreview.pointColor.delete')}
              onClick={() => onDeleteSelected(selectedIndex)} onFocus={focusAdjustmentCategory}
              onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
              {t('workspace.rawPreview.pointColor.delete')}
            </button>
          </div>}
        </>}
    </div>}
  </section>;
}

function RawCategory({ category, expanded, onExpandedChange, enabled, disabled, resetDisabled, onToggle, onReset, resetLabel, showActions = true, headerActions, children }: {
  category: RawCategoryId; expanded: boolean; onExpandedChange: (expanded: boolean) => void; enabled: boolean; disabled: boolean; resetDisabled: boolean;
  onToggle: () => void; onReset?: () => void; resetLabel?: string; children: ReactNode;
  showActions?: boolean; headerActions?: ReactNode;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  const title = t(category === 'basic' ? 'workspace.basic' : `workspace.rawPreview.${category}Category`);
  const titleKey = category[0].toUpperCase() + category.slice(1);
  return <section className={`adjustment-category raw-adjustment-category is-${category}${enabled ? '' : ' is-disabled'}`}>
    <div className="adjustment-category-header">
      <h3><button type="button" className="adjustment-category-title" aria-expanded={expanded}
        aria-controls={contentId} aria-label={t(`workspace.${expanded ? 'collapse' : 'expand'}${titleKey}`)}
        onClick={() => onExpandedChange(!expanded)} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
        <span className="adjustment-category-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <span className="adjustment-category-label">{title}</span>
      </button></h3>
      {(showActions || headerActions) && <div className="adjustment-category-actions">
        {showActions && <>
        <button type="button" className={`adjustment-category-icon${enabled ? '' : ' is-off'}`} data-category-switch disabled={disabled}
          aria-pressed={enabled} onClick={onToggle} aria-label={t(`workspace.${enabled ? 'disable' : 'enable'}${titleKey}`)}
          title={t(`workspace.${enabled ? 'disable' : 'enable'}${titleKey}`)} onFocus={focusAdjustmentCategory}
          onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>⏻</button>
        {onReset && <button type="button" className="adjustment-category-reset" disabled={resetDisabled} onClick={onReset}
          aria-label={resetLabel ?? t('workspace.resetCategory')} title={resetLabel ?? t('workspace.resetCategory')} onFocus={focusAdjustmentCategory}
          onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>{t('workspace.reset')}</button>}
        </>}
        {headerActions}
      </div>}
    </div>
    {expanded && <div id={contentId} className="adjustment-category-content">{children}</div>}
  </section>;
}

function RawLensCorrections({ raw, locked, operate, expanded, onExpandedChange, defringeOpen, onDefringeOpenChange }: {
  raw: NonNullable<ReturnType<typeof useRawDocument>>; locked: boolean; operate: (operation: RawHistoryOperation) => void;
  expanded: boolean; onExpandedChange: (expanded: boolean) => void; defringeOpen: boolean; onDefringeOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const settings = raw.settings!;
  const contentId = useId();
  const baseDisabled = locked || !settings.sections.optics;
  const info = settings.lensProfileInfo;
  const profileUnavailable = info.profileAvailable === false;
  const profileStatus = info.profileSource === 'file' ? t('workspace.rawPreview.profileSourceFile')
    : info.profileSource === 'database' ? t('workspace.rawPreview.profileSourceDatabase')
      : info.profileSource === 'none' ? t('workspace.rawPreview.profileMissing')
        : t('workspace.rawPreview.profileUnknown');
  const value = (control: RawHistoryControlId) => raw.desired?.[control] ?? settings.values[control];
  const slider = (control: Extract<RawHistoryControlId, `optics.${string}`>, key: string, dependent = false, gradient?: string) => {
    const spec = settings.controls.find(item => item.id === control)!;
    return <AdjustmentSlider key={control} adjustmentId={control} commitPolicy="operation-boundary" hideToggle
      className={dependent ? 'is-dependent-disabled' : undefined} trackGradient={gradient}
      valueSuffix={control.includes('Hue') ? '°' : undefined}
      label={t(`workspace.rawPreview.${key}`)} enabled={settings.sections.optics} onToggle={() => {}}
      onReset={() => operate({ kind: 'controlReset', metadata: { control } })} onBegin={() => raw.beginControls(control)}
      value={value(control)} min={spec.min} max={spec.max} step={spec.step} precision={spec.precision} defaultValue={spec.default}
      resetLabel={t(`workspace.rawPreview.${key}Reset`)} valueLabel={t(`workspace.rawPreview.${key}Value`)}
      valueText={`${value(control).toFixed(spec.precision)}${control.includes('Hue') ? '°' : ''}`}
      disabled={baseDisabled || dependent || control.startsWith('optics.profile') && profileUnavailable}
      resetDisabled={locked || dependent || control.startsWith('optics.profile') && profileUnavailable}
      onChange={next => raw.changeControls({ [control]: next })} onCommit={() => raw.flushControls(control)} />;
  };
  const flag = (id: RawOpticsFlagId, key: string, checked: boolean) => <label className="raw-optics-flag" key={id}>
    <input type="checkbox" checked={checked} disabled={locked || !settings.sections.optics}
      onChange={event => operate({ kind: 'opticsFlag', metadata: { control: id, enabled: event.currentTarget.checked } })} />
    <span>{t(`workspace.rawPreview.${key}`)}</span></label>;
  const purpleHue = 'linear-gradient(to right, #3d70d5 0%, #9957bd 100%)';
  const greenHue = 'linear-gradient(to right, #c8d449 0%, #42b85e 100%)';
  return <div className="raw-optics-panel" aria-label={t('workspace.rawPreview.lensCorrections')}>
    <div className="raw-adjustment-subcategory-divider" aria-hidden="true" />
    <div className="adjustment-category-header raw-optics-header">
      <h3><button type="button" className="adjustment-category-title" aria-expanded={expanded} aria-controls={contentId}
        aria-label={t(`workspace.${expanded ? 'collapse' : 'expand'}LensCorrections`)}
        onClick={() => onExpandedChange(!expanded)} onFocus={focusAdjustmentCategory}
        onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
        <span className="adjustment-category-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <span className="adjustment-category-label">{t('workspace.rawPreview.lensCorrections')}</span>
      </button></h3>
      <div className="adjustment-category-actions">
        <button type="button" className={`adjustment-category-icon${settings.sections.optics ? '' : ' is-off'}`}
          disabled={locked} aria-pressed={settings.sections.optics}
          aria-label={t(`workspace.rawPreview.${settings.sections.optics ? 'disable' : 'enable'}LensCorrections`)}
          title={t(`workspace.rawPreview.${settings.sections.optics ? 'disable' : 'enable'}LensCorrections`)}
          onClick={() => operate({ kind: 'sectionToggle', metadata: { section: 'optics', enabled: !settings.sections.optics } })}>⏻</button>
        <button type="button" className="adjustment-category-reset" disabled={locked}
          aria-label={t('workspace.rawPreview.resetLensCorrections')} title={t('workspace.rawPreview.resetLensCorrections')}
          onClick={() => operate({ kind: 'sectionReset', metadata: { section: 'optics' } })}>{t('workspace.reset')}</button>
      </div>
    </div>
    {expanded && <div id={contentId} className="adjustment-category-content"><div className="raw-optics-content">
      {flag('optics.remove_ca', 'removeChromaticAberration', settings.opticsFlags.remove_ca)}
      {flag('optics.lens_profile', 'enableProfileCorrections', settings.opticsFlags.lens_profile)}
      <p className="raw-optics-profile-status" role="status">
        {profileStatus}{info.profileName ? ` · ${info.profileName}` : ''}
        {info.profileApplied === true ? ` · ${t('workspace.rawPreview.profileApplied')}`
          : info.profileApplied === false && settings.opticsFlags.lens_profile && !profileUnavailable
            ? ` · ${t('workspace.rawPreview.profileNotApplied')}` : ''}
      </p>
      {settings.opticsFlags.lens_profile && <>
        {profileUnavailable && <p className="raw-optics-unavailable">{t('workspace.rawPreview.profileUnavailable')}</p>}
        {slider('optics.profileDistortion', 'profileDistortion')}
        {slider('optics.profileVignetting', 'profileVignetting')}
      </>}
      <h5 className="adjustment-subsection-title">{t('workspace.rawPreview.manual')}</h5>
      {slider('optics.distortion', 'opticsDistortion')}
      {slider('optics.vignetting', 'opticsVignetting')}
      {slider('optics.vignettingMidpoint', 'vignettingMidpoint', value('optics.vignetting') === 0)}
      <div className="raw-optics-fold-header">
        <button type="button" className="adjustment-category-title" aria-expanded={defringeOpen}
          onClick={() => onDefringeOpenChange(!defringeOpen)} onFocus={focusAdjustmentCategory}
          onKeyDown={event => navigateAdjustments(event.nativeEvent, event.currentTarget)}>
          <span className="adjustment-category-chevron" aria-hidden="true">{defringeOpen ? '▾' : '▸'}</span>
          <span>{t('workspace.rawPreview.defringe')}</span>
        </button>
      </div>
      {defringeOpen && <>
        <h5 className="adjustment-subsection-title raw-optics-color-heading is-purple">{t('workspace.rawPreview.purple')}</h5>
        {slider('optics.defringePurple', 'purpleAmount')}
        {slider('optics.defringePurpleHueLo', 'purpleHueLo', value('optics.defringePurple') <= 0, purpleHue)}
        {slider('optics.defringePurpleHueHi', 'purpleHueHi', value('optics.defringePurple') <= 0, purpleHue)}
        <h5 className="adjustment-subsection-title raw-optics-color-heading is-green">{t('workspace.rawPreview.green')}</h5>
        {slider('optics.defringeGreen', 'greenAmount')}
        {slider('optics.defringeGreenHueLo', 'greenHueLo', value('optics.defringeGreen') <= 0, greenHue)}
        {slider('optics.defringeGreenHueHi', 'greenHueHi', value('optics.defringeGreen') <= 0, greenHue)}
        <h5 className="adjustment-subsection-title">{t('workspace.rawPreview.lateralChromaticAberration')}</h5>
        {slider('optics.caRed', 'caRed')}
        {slider('optics.caBlue', 'caBlue')}
      </>}
    </div></div>}
  </div>;
}
