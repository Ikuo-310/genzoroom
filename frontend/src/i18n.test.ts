import { afterEach, describe, expect, it } from 'vitest';
import i18n, {
  LANGUAGE_STORAGE_KEY,
  changeAppLanguage,
  detectLanguage,
  formatPhotoDate,
} from './i18n';

function memoryStorage(initialValue: string | null = null) {
  let value = initialValue;
  return {
    getItem: (key: string) => key === LANGUAGE_STORAGE_KEY ? value : null,
    setItem: (key: string, nextValue: string) => {
      if (key === LANGUAGE_STORAGE_KEY) value = nextValue;
    },
  };
}

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('language selection', () => {
  it('prefers a saved manual selection over the browser language', () => {
    expect(detectLanguage(memoryStorage('en'), 'ja-JP')).toBe('en');
    expect(detectLanguage(memoryStorage('ja'), 'en-US')).toBe('ja');
  });

  it('uses Japanese for a Japanese browser when no valid choice is saved', () => {
    expect(detectLanguage(memoryStorage(), 'ja-JP')).toBe('ja');
    expect(detectLanguage(memoryStorage('invalid'), 'ja')).toBe('ja');
  });

  it('falls back to English for other browser languages', () => {
    expect(detectLanguage(memoryStorage(), 'en-US')).toBe('en');
    expect(detectLanguage(memoryStorage(), 'fr-FR')).toBe('en');
  });

  it('persists a manual change so it is selected after reload detection', async () => {
    const storage = memoryStorage();

    await changeAppLanguage('ja', storage);

    expect(i18n.resolvedLanguage).toBe('ja');
    expect(detectLanguage(storage, 'en-US')).toBe('ja');
  });
});

describe('localized resources', () => {
  it('labels the new scope consistently in English and Japanese', () => {
    expect(i18n.t('workspace.rgbParade', { lng: 'en' })).toBe('RGB Parade');
    expect(i18n.t('workspace.rgbParade', { lng: 'ja' })).toBe('RGB Parade');
    expect(i18n.t('workspace.rgbParadeGraph', { lng: 'ja' })).toContain('左から赤、緑、青');
  });

  it('uses the revised English history, reset, and workspace wording', () => {
    const expected: Record<string, string> = {
      'workspace.allReset': 'Reset all',
      'workspace.historyTrim': 'Delete this and earlier history',
      'workspace.historyResetConfirm': 'All adjustments and edit history will be deleted.',
      'workspace.previewEditingNote': 'Original photo files are unchanged. Edit settings autosave after five seconds, and edit history is compacted when you return Home.',
      'workspace.exposureReset': 'Reset Exposure',
      'workspace.temperatureReset': 'Reset Temperature',
      'workspace.tintReset': 'Reset Tint',
      'workspace.contrastReset': 'Reset Contrast',
      'workspace.highlightsReset': 'Reset Highlights',
      'workspace.whitesReset': 'Reset Whites',
      'workspace.shadowsReset': 'Reset Shadows',
      'workspace.blacksReset': 'Reset Blacks',
      'workspace.vibranceReset': 'Reset Vibrance',
      'workspace.saturationReset': 'Reset Saturation',
      'workspace.shadowsTemperatureReset': 'Reset Shadows Temperature',
      'workspace.shadowsTintReset': 'Reset Shadows Tint',
      'workspace.midtonesTemperatureReset': 'Reset Midtones Temperature',
      'workspace.midtonesTintReset': 'Reset Midtones Tint',
      'workspace.highlightsTemperatureReset': 'Reset Highlights Temperature',
      'workspace.highlightsTintReset': 'Reset Highlights Tint',
    };
    for (const [key, value] of Object.entries(expected)) {
      expect(i18n.t(key, { lng: 'en' })).toBe(value);
    }
  });

  it('provides English and Japanese UI text', () => {
    expect(i18n.t('connection.connected', { lng: 'en' })).toBe('Connected');
    expect(i18n.t('connection.connected', { lng: 'ja' })).toBe('接続済み');
    expect(i18n.t('photos.recent', { lng: 'en' })).toBe('Recent photos');
    expect(i18n.t('photos.recent', { lng: 'ja' })).toBe('最近の写真');
    expect(i18n.t('photos.noMatches', { lng: 'en' })).toBe('No photos match this filter.');
    expect(i18n.t('photos.noMatches', { lng: 'ja' })).toBe('この条件に一致する写真はありません。');
    expect(i18n.t('workspace.name', { lng: 'en' })).toBe('Develop');
    expect(i18n.t('workspace.name', { lng: 'ja' })).toBe('暗室');
    expect(i18n.t('photos.openSelected', { lng: 'en' })).toBe('Develop selected photos');
    expect(i18n.t('photos.openSelected', { lng: 'ja' })).toBe('暗室へ');
    expect(i18n.t('photos.openSelectedCompact', { lng: 'en' })).toBe('Develop');
    expect(i18n.t('photos.openWorkspace', { lng: 'en', filename: 'photo.jpg' })).toBe('Open photo.jpg for development');
    expect(i18n.t('workspace.actualSize', { lng: 'en' })).toBe('1:1');
    expect(i18n.t('workspace.actualSize', { lng: 'ja' })).toBe('等倍表示');
    expect(i18n.exists('workspace.rawPreview.actualSize', { lng: 'en' })).toBe(false);
    expect(i18n.exists('workspace.rawPreview.actualSize', { lng: 'ja' })).toBe(false);
    expect(i18n.t('workspace.highlights', { lng: 'en' })).toBe('Highlights');
    expect(i18n.t('workspace.highlights', { lng: 'ja' })).toBe('ハイライト');
    expect(i18n.t('workspace.whites', { lng: 'en' })).toBe('Whites');
    expect(i18n.t('workspace.whites', { lng: 'ja' })).toBe('ホワイト');
    expect(i18n.t('workspace.shadows', { lng: 'en' })).toBe('Shadows');
    expect(i18n.t('workspace.shadows', { lng: 'ja' })).toBe('シャドウ');
    expect(i18n.t('workspace.blacks', { lng: 'en' })).toBe('Blacks');
    expect(i18n.t('workspace.blacks', { lng: 'ja' })).toBe('ブラック');
    expect(i18n.t('workspace.basic', { lng: 'en' })).toBe('Basic');
    expect(i18n.t('workspace.basic', { lng: 'ja' })).toBe('基本補正');
    expect(i18n.t('workspace.basicResetHistory', { lng: 'en' })).toBe('Reset Basic adjustments');
    expect(i18n.t('workspace.basicResetHistory', { lng: 'ja' })).toBe('基本補正をリセット');
    expect(i18n.t('workspace.exitSaveFailed', { lng: 'en' })).toBe('Some edits could not be saved.');
    expect(i18n.t('workspace.exitSaveFailed', { lng: 'ja' })).toBe('一部の編集内容を保存できませんでした。');
    expect(i18n.exists('workspace.undone', { lng: 'en' })).toBe(false);
    expect(i18n.exists('workspace.undone', { lng: 'ja' })).toBe(false);
    expect(i18n.t('photos.selectionCount', { lng: 'en', count: 3 })).toBe('3 selected');
    expect(i18n.t('photos.selectionCount', { lng: 'ja', count: 3 })).toBe('3枚選択中');
  });

  it('uses English as the translation fallback', () => {
    expect(i18n.t('app.title', { lng: 'ja' })).toBe('GenzoRoom');
  });

  it('formats dates with the selected locale', () => {
    const value = '2026-09-08T20:43:43';
    const date = new Date(value + 'Z');
    const options: Intl.DateTimeFormatOptions = {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'UTC',
    };

    expect(formatPhotoDate(value, 'ja-JP')).toBe(
      new Intl.DateTimeFormat('ja-JP', options).format(date),
    );
    expect(formatPhotoDate(value, 'en-US')).toBe(
      new Intl.DateTimeFormat('en-US', options).format(date),
    );
    expect(formatPhotoDate(value, 'ja-JP')).not.toBe(formatPhotoDate(value, 'en-US'));
  });
});
