import { describe, expect, it } from 'vitest';
import { computeExpiresAt, DAY_MS } from '../shared/rules';
import { findWechatGroupUrl, pickImageFile, resolveUpload } from '../shared/upload';

const URL = 'https://weixin.qq.com/g/AQYAAFlowTestGroupOne01';

describe('findWechatGroupUrl (pasted text)', () => {
  it.each([
    [URL, URL],
    [`  ${URL}/ \n`, URL],
    [`加群：${URL}`, URL],
    [`Join us ${URL}, thanks`, URL],
    [`链接（${URL}）`, URL],
    [`"${URL}"`, URL],
    [`http://weixin.qq.com/g/AQYAAFlowTestGroupOne01 后面还有字`, URL],
  ])('finds the link in %j', (text, expected) => {
    expect(findWechatGroupUrl(text)).toBe(expected);
  });
  it.each([
    'https://evilweixin.qq.com/g/AQYAAFlowTestGroupOne01',
    'https://x.weixin.qq.com/g/AQYAAFlowTestGroupOne01',
    'https://weixin.qq.com.evil.com/g/AQYAAFlowTestGroupOne01',
    'https://weixin.qq.com/g/AQYAAFlowTestGroupOne01?from=x',
    'https://weixin.qq.com/g/AQYAAFlowTestGroupOne01#x',
    'https://weixin.qq.com/g/AQYAAFlowTestGroupOne01/extra',
    'https://evil.com/?u=https://weixin.qq.com/g/AQYAAFlowTestGroupOne01',
    'https://evil.com/?https://weixin.qq.com/g/AQYAAFlowTestGroupOne01',
    'https://weixin.qq.com/r/AQYAAFlowTestGroupOne01',
    'https://u.wechat.com/EPersonalCard',
    'https://weixin.qq.com/g/abc',
    'no link here',
  ])('rejects %j', (text) => {
    expect(findWechatGroupUrl(text)).toBeNull();
  });
});

describe('resolveUpload (same check for image, pasted image, drag-drop, link and MCP)', () => {
  it('accepts an image whose QR is a group link', () => {
    expect(resolveUpload(URL, undefined)).toEqual({ ok: true, url: URL, source: 'image' });
  });
  it('accepts a pasted link without an image', () => {
    expect(resolveUpload(undefined, URL)).toEqual({ ok: true, url: URL, source: 'link' });
    expect(resolveUpload(undefined, `群链接 ${URL}`)).toEqual({ ok: true, url: URL, source: 'link' });
  });
  it('requires something', () => {
    expect(resolveUpload(undefined, undefined).ok).toBe(false);
    expect(resolveUpload(undefined, '   ').ok).toBe(false);
  });
  it('rejects images without a QR or with a non-group QR', () => {
    expect(resolveUpload(null, undefined)).toMatchObject({ ok: false, error: 'no QR code found in the image' });
    expect(resolveUpload('https://u.wechat.com/EPersonalCard', undefined).ok).toBe(false);
  });
  it('rejects non-group links', () => {
    expect(resolveUpload(undefined, 'https://weixin.qq.com/r/AQYAAFlowTestGroupOne01').ok).toBe(false);
    expect(resolveUpload(undefined, 'https://example.com').ok).toBe(false);
  });
  it('requires image and link to agree when both are given', () => {
    expect(resolveUpload(URL, URL)).toEqual({ ok: true, url: URL, source: 'image' });
    expect(resolveUpload(URL, 'https://weixin.qq.com/g/AQYAAOtherGroup999').ok).toBe(false);
  });
  it('expires 7 days after upload regardless of source', () => {
    const t = Date.UTC(2026, 11, 3);
    expect(computeExpiresAt(t) - t).toBe(7 * DAY_MS);
  });
});

describe('pickImageFile (paste / drop)', () => {
  const file = (type: string) => ({ type, name: 'x' }) as unknown as File;
  const item = (kind: string, type: string, f: File | null) => ({ kind, type, getAsFile: () => f });
  it('takes the first image item', () => {
    const img = file('image/png');
    expect(pickImageFile([item('string', 'text/plain', null), item('file', 'image/png', img)])).toBe(img);
  });
  it('ignores non-image files and falls back to the files list', () => {
    const pdf = file('application/pdf');
    const jpg = file('image/jpeg');
    expect(pickImageFile([item('file', 'application/pdf', pdf)], [pdf, jpg])).toBe(jpg);
  });
  it('returns null when there is no image', () => {
    expect(pickImageFile([item('string', 'text/plain', null)], [])).toBeNull();
    expect(pickImageFile(null)).toBeNull();
  });
});
