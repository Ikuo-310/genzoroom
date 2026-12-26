import { useTranslation } from 'react-i18next';
import { HomeThumbnailSizeControl } from './HomeThumbnailSizeControl';
import { useRef, type CSSProperties, type MouseEvent } from 'react';
import { useAppSettings } from './appSettings';
import { FormatBadge } from './FormatBadge';
import { FilenameDisplay } from './FilenameDisplay';
import { formatPhotoDate } from './i18n';
import type { ExportQueueAsset } from './exportQueueDisplay';
import { isMutableExportStatus, type ExportManagementState } from './useExportManagement';
import { isPrimaryModifier } from './shortcutModifiers';
import { useShortcutDisplay } from './useShortcutDisplay';
import { StackRedetectDialog } from './StackRedetectDialog';
import { isThumbnailRetryTarget, ThumbnailImage } from './ThumbnailImage';
import type { RecentAsset } from './assets';
import { useStackColumns } from './useStackColumns';

type PreviewActions = {
  onPreviewRequest?: (asset: RecentAsset) => void;
  onDeferSelectionClick?: (select: () => void) => void;
  onCancelDeferredSelection?: () => void;
};

export function ExportRetryPriorityNotice({ management }: { management: ExportManagementState }) {
  const { t } = useTranslation();
  return management.retryPriority ? <p className="export-retry-notice">{t('exportManagement.retryPriorityNotice')}</p> : null;
}

export function ExportManagementToolbar({ management }: { management: ExportManagementState }) {
  const { t } = useTranslation();
  const shortcut = useShortcutDisplay();
  const uploadWarning = management.queue.items.some(item => item.nativeUpload && management.confirmation?.kind !== 'stop'
    && management.confirmation?.assetIds.includes(item.assetId));
  const noSelection = !management.selectedIds.length;
  const busy = management.removing || management.undoing || !!management.confirmation;
  return <><div className="home-toolbar export-toolbar">
    <div className="selection-bar export-selection" role="group" aria-label={t('photos.selectionActions')}>
      <strong className="selection-count" aria-live="polite">{t('exportManagement.selectionCount', { count: management.selectedIds.length })}</strong>
      <div className="selection-actions">
        <button type="button" className="selection-all" disabled={busy || !management.hasVisibleMutable} onClick={management.selectAll}>{t('photos.selectAll')}</button>
        <button type="button" className="selection-clear" disabled={busy || noSelection} onClick={management.clear}>{t('photos.clearSelection')}</button>
        <button type="button" className="export-arm-toggle" disabled={busy || noSelection || !!management.message} onClick={management.toggleArmed}>
          {shortcut.inline(t(`exportManagement.${management.allSelectedArmed ? 'disarm' : 'arm'}`), 'exportArmToggle')}</button>
        <button type="button" className="export-queue-remove" disabled={busy || noSelection || !!management.message} onClick={management.removeSelected}>
          {shortcut.inline(t('exportManagement.remove'), 'exportQueueToggle')}</button>
      </div>
    </div>
    <div className="export-thumbnail-control"><HomeThumbnailSizeControl /></div>
    <div className="export-action-group">
      {management.queue.runtime?.status === 'active'
        ? <button type="button" className={`immich-action-button${management.queue.runtime.stopRequested ? ' export-stop-requested' : ''}`}
          disabled={busy || !!management.queue.cancelling || !management.queue.runtime.stopAllowed}
          title={t('exportManagement.cancelExplanation')} onClick={management.cancelExport}>{t('exportManagement.cancel')}</button>
        : management.retryPriority
          ? <button type="button" className="immich-action-button" disabled={!management.canRetryFailed} onClick={management.requestRetryFailed}>{t('exportManagement.retryExport')}</button>
          : <button type="button" className="immich-action-button" disabled={!management.canStart} onClick={management.requestStart}>{t('exportManagement.exportToImmich')}</button>}
    </div>
  </div>{management.confirmation && <StackRedetectDialog onConfirm={management.confirmExport} onCancel={management.cancelConfirmation}
    title={t(management.confirmation.kind === 'start' ? 'exportManagement.exportToImmich'
      : management.confirmation.kind === 'retry' ? 'exportManagement.retryExport' : 'exportManagement.cancel')}
    body={management.confirmation.kind === 'stop' ? t('exportManagement.cancelExplanation')
      : t(management.confirmation.kind === 'retry' ? 'exportManagement.retryConfirmation' : 'exportManagement.startConfirmation',
        { count: management.confirmation.assetIds.length }) + (uploadWarning ? ' ' + t('exportManagement.uploadWarning') : '')} />}</>;
}

function ExportQueueCard({ entry: { item, asset }, management, onPreviewRequest, onDeferSelectionClick,
  onCancelDeferredSelection }: { entry: ExportQueueAsset; management: ExportManagementState } & PreviewActions) {
  const { t } = useTranslation();
  const id = item.assetId.toLowerCase();
  const selected = management.selectedIds.includes(id);
  const armed = management.armedIds.has(id);
  const locked = !isMutableExportStatus(item.status);
  const retryExcluded = management.retryPriority && item.status === 'queued';
  const stopPending = management.queue.runtime?.stopRequested && item.status === 'waiting'
    && id !== management.queue.runtime.currentAssetId?.toLowerCase();
  const disabled = locked || retryExcluded || management.removing || management.undoing || !!management.queue.mutationFor(id).operation;
  const label = t(selected ? 'photos.deselectPhoto' : 'photos.selectPhoto', { filename: asset.filename });
  const disabledReason = retryExcluded ? t('exportManagement.retryExcluded') : locked ? t('exportManagement.locked') : label;
  const rangeClickHandled = useRef(false);
  function handleCardClick(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail > 1) { onCancelDeferredSelection?.(); return; }
    if (event.shiftKey) management.extendRange(id);
    else if (isPrimaryModifier(event.nativeEvent)) management.toggleSelection(id);
    else if (management.selectedIds.length > 1 && event.detail === 1 && onDeferSelectionClick) {
      // Preserve multi-selection until the browser resolves whether this starts a Preview double-click.
      onDeferSelectionClick(() => management.selectOnly(id));
    }
    else management.selectOnly(id);
  }
  function handleCheckboxClick(event: MouseEvent<HTMLInputElement>) {
    rangeClickHandled.current = event.shiftKey;
    if (!event.shiftKey) return;
    // Native activation would otherwise toggle the endpoint after the shared range operation.
    event.preventDefault(); management.extendRange(id);
  }
  function handleCheckboxChange() {
    if (rangeClickHandled.current) { rangeClickHandled.current = false; return; }
    management.toggleSelection(id);
  }
  return <article data-thumbnail-retry-host className={`photo-card export-queue-card${selected ? ' selected' : ''}${management.selectedIds.length ? ' selection-mode' : ''}`} aria-label={asset.filename}
    data-asset-id={item.assetId} data-queue-status={item.status} aria-disabled={locked || retryExcluded || undefined}
    onClickCapture={event => { if (!isThumbnailRetryTarget(event.target)) onCancelDeferredSelection?.(); }}>
    <label className="photo-selection-control" title={disabled ? disabledReason : label}>
      <input className="photo-selection-input" type="checkbox" checked={selected} disabled={disabled}
        onClick={handleCheckboxClick} onChange={handleCheckboxChange} aria-label={label} />
    </label>
    <button className="photo-card-button" type="button" disabled={disabled} onClick={handleCardClick}
      data-thumbnail-action
      onDoubleClick={() => { onCancelDeferredSelection?.(); onPreviewRequest?.(asset); }}
      aria-label={label} aria-pressed={selected} aria-description={disabled ? disabledReason : armed ? t('exportManagement.armed') : undefined}>
    <div className="thumbnail">
      <ThumbnailImage rendition="rendered-thumbnail" assetId={asset.id} surface="export" mode="rendered" alt="" loading="lazy" />
      <FormatBadge format={asset.format} isRaw={asset.is_raw} />
      {item.status !== 'queued' ? <span className={`export-status-bar export-status-${stopPending ? 'stop' : item.status}`}
        role="status">{item.status === 'failed' && item.nativeUpload
          ? t(item.nativeUpload === 'known' ? 'exportManagement.uploadKnown' : 'exportManagement.uploadUnknown')
          : t(`exportManagement.${stopPending ? 'stopping' : item.status}`)}</span>
        : armed && management.showArmedBadges && <span className="export-status-bar export-status-armed">{t('exportManagement.armed')}</span>}
    </div>
    <div className="photo-info"><p><FilenameDisplay filename={asset.filename} /></p>
      <time dateTime={asset.date}>{formatPhotoDate(asset.date)}</time></div>
    </button>
  </article>;
}

export function ExportManagementContent({ management, ...previewActions }:
  { management: ExportManagementState } & PreviewActions) {
  const { t } = useTranslation();
  const width = useAppSettings().homeThumbnailWidth;
  const { contentRef, effectiveColumns } = useStackColumns(width, 16, 4);
  const { queue, message, rows } = management;
  return <div ref={contentRef} id="home-export-panel" className="home-tab-panel export-content" role="tabpanel" aria-labelledby="home-export-tab"
    aria-busy={queue.loading || message === 'metadataLoading'}>
    {management.removalError && <p className="gallery-message export-removal-error" role="alert">{t(`exportManagement.${management.removalError}`)}</p>}
    {message ? <p className="gallery-message" role={message.endsWith('Failed') ? 'alert' : message === 'empty' ? undefined : 'status'}>
      {t(`exportManagement.${message}`)}</p>
      : <div className="export-queue-grid" style={{ '--export-card-width': `${width}px`, '--export-columns': effectiveColumns } as CSSProperties}>
        {rows.map(row => row.kind === 'asset'
          ? <ExportQueueCard key={row.entry.item.assetId} entry={row.entry} management={management} {...previewActions} />
          : <section key={`stack-${row.stackId}`} className="export-stack-group" data-stack-id={row.stackId}
            aria-label={t('photos.stackAssets', { count: row.members.length })}
            style={{ '--export-member-count': row.members.length } as CSSProperties}>
            <div className="export-stack-members">{row.members.map(entry => <ExportQueueCard key={entry.item.assetId} entry={entry} management={management}
              {...previewActions} />)}</div>
          </section>)}
      </div>}
  </div>;
}
