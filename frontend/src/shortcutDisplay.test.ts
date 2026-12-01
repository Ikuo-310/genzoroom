import { describe, expect, it } from 'vitest';
import { formatNativeEditMenuShortcuts, formatShortcut, nativeEditMenuShortcutIds } from './shortcutDisplay';

describe('shortcut binding display', () => {
  it('formats Home command labels from the registry on both platforms', () => {
    for (const platform of ['other', 'mac'] as const) {
      for (const [id, label] of [['homeRecent', 'R'], ['homeAlbums', 'A'], ['homeCalendar', 'C'],
        ['homeFavorites', 'F'], ['homeOpenStackManager', 'S'], ['homeOpenSelected', 'D'], ['homeOpenPreview', 'P'], ['homeExport', 'E']] as const) {
        expect(formatShortcut(id, platform)).toBe(label);
      }
    }
  });
  it('formats plain keys and modifier commands', () => {
    expect(formatShortcut('homeRefreshPhotos', 'other')).toBe('Shift+R');
    expect(formatShortcut('homeRefreshPhotos', 'mac')).toBe('⇧+R');
    expect(formatShortcut('exportQueueToggle', 'other')).toBe('Q');
    expect(formatShortcut('exportQueueToggle', 'mac')).toBe('Q');
    expect(formatShortcut('exportArmToggle', 'other')).toBe('W');
    expect(formatShortcut('exportArmToggle', 'mac')).toBe('W');
    expect(formatShortcut('workspaceReturnHome', 'other')).toBe('G');
    expect(formatShortcut('workspaceReturnHome', 'mac')).toBe('G');
    expect(formatShortcut('homeOpenSelected', 'other')).toBe('D');
    expect(formatShortcut('stackAddSelected', 'other')).toBe('A');
    expect(formatShortcut('stackAddSelected', 'mac')).toBe('A');
    expect(formatShortcut('viewerFocusMode', 'other')).toBe('V');
    expect(formatShortcut('viewerFocusMode', 'mac')).toBe('V');
    expect(formatShortcut('viewerFitRestore', 'other')).toBe('Shift+Z');
    expect(formatShortcut('copySettings', 'other')).toBe('Ctrl+C');
    expect(formatShortcut('copySelection', 'other')).toBe('Ctrl+Alt+C');
    expect(formatShortcut('undo', 'other')).toBe('Ctrl+Z');
    expect(formatShortcut('redo', 'other')).toBe('Ctrl+Shift+Z / Ctrl+Y');
  });
  it('formats Primary and Alternate using platform-specific modifier labels', () => {
    expect(formatShortcut('undo', 'mac')).toBe('⌘+Z');
    expect(formatShortcut('redo', 'mac')).toBe('⌘+⇧+Z / ⌘+Y');
    expect(formatShortcut('viewerFitRestore', 'mac')).toBe('⇧+Z');
    expect(formatShortcut('copySettings', 'mac')).toBe('⌘+C');
    expect(formatShortcut('pasteSettings', 'mac')).toBe('⌘+V');
    expect(formatShortcut('copySelection', 'mac')).toBe('⌘+⌥+C');
    expect(formatShortcut('pasteSelection', 'mac')).toBe('⌘+⌥+V');
    expect(formatNativeEditMenuShortcuts('other')).toEqual({
      copyAll: formatShortcut('copySettings', 'other'),
      copySelected: formatShortcut('copySelection', 'other'),
      paste: formatShortcut('pasteSettings', 'other'),
      pasteSelected: formatShortcut('pasteSelection', 'other'),
    });
    expect(formatNativeEditMenuShortcuts('mac')).toEqual({
      copyAll: '⌘+C', copySelected: '⌘+⌥+C', paste: '⌘+V', pasteSelected: '⌘+⌥+V',
    });
    expect(Object.values(nativeEditMenuShortcutIds)).toEqual(['copySettings', 'copySelection', 'pasteSettings', 'pasteSelection']);
    expect(formatShortcut('filmstripPrevious', 'mac')).toBe('⌘+⇧+←');
    expect(formatShortcut('filmstripNext', 'mac')).toBe('⌘+⇧+→');
  });
  it('formats logical arrows and physical codes', () => {
    expect(formatShortcut('developCategoryPrevious', 'other')).toBe('Ctrl+Shift+↑');
    expect(formatShortcut('developCategoryNext', 'other')).toBe('Ctrl+Shift+↓');
    expect(formatShortcut('developCategoryPrevious', 'mac')).toBe('⌘+⇧+↑');
    expect(formatShortcut('developCategoryNext', 'mac')).toBe('⌘+⇧+↓');
    expect(formatShortcut('adjustmentPrevious', 'other')).toBe('Ctrl+↑');
    expect(formatShortcut('adjustmentNext', 'other')).toBe('Ctrl+↓');
    expect(formatShortcut('adjustmentLeft', 'other')).toBe('Ctrl+←');
    expect(formatShortcut('adjustmentRight', 'other')).toBe('Ctrl+→');
    expect(formatShortcut('adjustmentPrevious', 'mac')).toBe('⌘+↑');
    expect(formatShortcut('adjustmentNext', 'mac')).toBe('⌘+↓');
    expect(formatShortcut('adjustmentLeft', 'mac')).toBe('⌘+←');
    expect(formatShortcut('adjustmentRight', 'mac')).toBe('⌘+→');
    expect(formatShortcut('filmstripPrevious', 'other')).toBe('Ctrl+Shift+←');
    expect(formatShortcut('filmstripNext', 'other')).toBe('Ctrl+Shift+→');
    expect(formatShortcut('redo', 'other')).toBe('Ctrl+Shift+Z / Ctrl+Y');
    expect(formatShortcut('viewerFitRestore', 'other')).toBe('Shift+Z');
    expect(formatShortcut('viewerBefore', 'other')).toBe('\\');
    expect(formatShortcut('stackEditedPreviewToggle', 'other')).toBe('\\');
    expect(formatShortcut('viewerOriginal', 'other')).toBe(']');
    expect(formatShortcut('scopeRed', 'other')).toBe('Numpad 1');
    expect(formatShortcut('scopeGreen', 'other')).toBe('Numpad 2');
    expect(formatShortcut('scopeBlue', 'other')).toBe('Numpad 3');
    expect(formatShortcut('scopeYOnly', 'other')).toBe('Numpad 0');
    expect(formatShortcut('scopeScale', 'other')).toBe('Numpad .');
    expect(formatShortcut('thumbnailSizeDecrease', 'other')).toBe('Numpad -');
    expect(formatShortcut('thumbnailSizeIncrease', 'other')).toBe('Numpad +');
  });
});
