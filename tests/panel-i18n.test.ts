import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// 与 webview 共用的面板 i18n（CommonJS UMD），见 packages/serialagent-plus/media/i18n.js
const { resolveLanguage, t, STRINGS } = require('../packages/serialagent-plus/media/i18n.js');

describe('panel i18n resolveLanguage', () => {
  it('resolves auto from the VS Code display language (zh* -> zh-cn, else en)', () => {
    expect(resolveLanguage('auto', 'zh-cn')).toBe('zh-cn');
    expect(resolveLanguage('auto', 'zh-tw')).toBe('zh-cn');
    expect(resolveLanguage('auto', 'en')).toBe('en');
    expect(resolveLanguage('auto', 'en-US')).toBe('en');
    expect(resolveLanguage('auto', 'ja')).toBe('en');
    expect(resolveLanguage('auto', undefined)).toBe('en');
  });

  it('explicit overrides win over the display language', () => {
    expect(resolveLanguage('zh-cn', 'en')).toBe('zh-cn');
    expect(resolveLanguage('en', 'zh-cn')).toBe('en');
    // 未知值按 auto 处理
    expect(resolveLanguage('fr', 'zh-cn')).toBe('zh-cn');
  });
});

describe('panel i18n strings', () => {
  it('has the same key set in both languages', () => {
    const en = Object.keys(STRINGS.en).sort();
    const zh = Object.keys(STRINGS['zh-cn']).sort();
    expect(zh).toEqual(en);
  });

  it('keeps split copy/save menu labels free of parenthetical hints', () => {
    expect(STRINGS['zh-cn'].copyAllLog).toBe('复制');
    expect(STRINGS['zh-cn'].copyRawHex).toBe('复制原始数据');
    expect(STRINGS['zh-cn'].saveAllLog).toBe('保存');
    expect(STRINGS['zh-cn'].saveRawHex).toBe('保存原始数据');
    expect(STRINGS.en.copyAllLog).toBe('Copy');
    expect(STRINGS.en.copyRawHex).toBe('Copy raw data');
    expect(STRINGS.en.saveAllLog).toBe('Save');
    expect(STRINGS.en.saveRawHex).toBe('Save raw data');
  });

  it('translates the trigger section and falls back to en / key name', () => {
    expect(t('zh-cn', 'triggerSection')).toBe('触发发送');
    expect(t('en', 'triggerSection')).toBe('Trigger Send');
    expect(t('zh-cn', 'triggerMatchHexPh')).toContain('41 42');
    // 未知语言回退英文
    expect(t('fr', 'triggerAdd')).toBe('+ Add');
    // 未知键返回键名
    expect(t('en', 'nope.missing')).toBe('nope.missing');
  });
});
