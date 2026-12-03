import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  computeExpiresAt,
  displayStatus,
  groupReminder,
  isDigestDue,
  isValidSlug,
  isWechatGroupUrl,
  localParts,
  parseWechatGroupUrl,
  pickGroup,
  shouldAlertNoGroup,
  type GroupLike,
} from '../shared/rules';
import { collectDigest, formatDigest } from '../shared/reminders';

const NOW = Date.UTC(2026, 11, 2, 2, 0, 0); // 2026-12-02 10:00 Asia/Shanghai
const URL_A = 'https://weixin.qq.com/g/AbCdEfGh123';

function g(over: Partial<GroupLike> & { id: number }): GroupLike {
  return {
    name: `G${over.id}`,
    status: 'active',
    position: over.id,
    qr_url: URL_A,
    qr_uploaded_at: NOW - DAY_MS,
    qr_expires_at: NOW + 6 * DAY_MS,
    ...over,
  };
}

describe('expiry', () => {
  it('is upload time + 7 days', () => {
    expect(computeExpiresAt(NOW)).toBe(NOW + 7 * DAY_MS);
  });
  it('is expired exactly at expires_at', () => {
    expect(displayStatus(g({ id: 1, qr_expires_at: NOW }), NOW)).toBe('expired');
    expect(displayStatus(g({ id: 1, qr_expires_at: NOW + 1 }), NOW)).toBe('active');
  });
  it('derives no_qr / full / disabled', () => {
    expect(displayStatus(g({ id: 1, qr_url: null, qr_expires_at: null }), NOW)).toBe('no_qr');
    expect(displayStatus(g({ id: 1, status: 'full', qr_expires_at: NOW - 1 }), NOW)).toBe('full');
    expect(displayStatus(g({ id: 1, status: 'disabled' }), NOW)).toBe('disabled');
  });
});

describe('pickGroup', () => {
  it('takes the first active, unexpired group by position', () => {
    const groups = [g({ id: 1, position: 2 }), g({ id: 2, position: 0 }), g({ id: 3, position: 1 })];
    expect(pickGroup(groups, NOW)?.id).toBe(2);
  });
  it('skips full, disabled, expired and missing-QR groups', () => {
    const groups = [
      g({ id: 1, position: 0, status: 'full' }),
      g({ id: 2, position: 1, status: 'disabled' }),
      g({ id: 3, position: 2, qr_expires_at: NOW - 1 }),
      g({ id: 4, position: 3, qr_url: null, qr_expires_at: null }),
      g({ id: 5, position: 4 }),
    ];
    expect(pickGroup(groups, NOW)?.id).toBe(5);
  });
  it('switches to the next group after marking full', () => {
    const groups = [g({ id: 1, position: 0 }), g({ id: 2, position: 1 })];
    expect(pickGroup(groups, NOW)?.id).toBe(1);
    groups[0] = { ...groups[0], status: 'full' };
    expect(pickGroup(groups, NOW)?.id).toBe(2);
  });
  it('comes back to an expired group once a new code is uploaded', () => {
    const groups = [g({ id: 1, position: 0, qr_expires_at: NOW - 1 }), g({ id: 2, position: 1 })];
    expect(pickGroup(groups, NOW)?.id).toBe(2);
    groups[0] = { ...groups[0], qr_uploaded_at: NOW, qr_expires_at: computeExpiresAt(NOW) };
    expect(pickGroup(groups, NOW)?.id).toBe(1);
  });
  it('returns null when nothing is usable', () => {
    expect(pickGroup([g({ id: 1, status: 'full' })], NOW)).toBeNull();
    expect(pickGroup([], NOW)).toBeNull();
  });
  it('breaks position ties by id', () => {
    expect(pickGroup([g({ id: 7, position: 0 }), g({ id: 3, position: 0 })], NOW)?.id).toBe(3);
  });
});

describe('WeChat group link validation', () => {
  it.each([
    ['https://weixin.qq.com/g/AbCdEfGh123', 'https://weixin.qq.com/g/AbCdEfGh123'],
    ['http://weixin.qq.com/g/Ab_Cd-Ef12', 'https://weixin.qq.com/g/Ab_Cd-Ef12'],
    ['  https://weixin.qq.com/g/AbCdEfGh123/ \n', 'https://weixin.qq.com/g/AbCdEfGh123'],
  ])('accepts %j', (input, normalized) => {
    expect(parseWechatGroupUrl(input)).toBe(normalized);
  });
  it.each([
    'https://u.wechat.com/AbCdEf', // personal card
    'https://weixin.qq.com/r/AbCdEfGh123', // official account / personal
    'https://weixin.qq.com/g/', // empty id
    'https://weixin.qq.com/g/abc', // too short
    'https://weixin.qq.com.evil.com/g/AbCdEfGh123',
    'https://evilweixin.qq.com/g/AbCdEfGh123',
    'https://weixin.qq.com/g/AbCdEfGh123?x=1',
    'https://weixin.qq.com/g/AbCd/../x',
    'weixin.qq.com/g/AbCdEfGh123',
    'javascript:alert(1)//weixin.qq.com/g/AbCdEfGh123',
    'hello',
    '',
  ])('rejects %j', (input) => {
    expect(isWechatGroupUrl(input)).toBe(false);
  });
});

describe('reminders', () => {
  it('reminds when less than one day is left', () => {
    expect(groupReminder(g({ id: 1, qr_expires_at: NOW + DAY_MS - 1 }), NOW)?.kind).toBe('expiring');
    expect(groupReminder(g({ id: 1, qr_expires_at: NOW + DAY_MS }), NOW)).toBeNull();
  });
  it('keeps reminding every day after expiry', () => {
    expect(groupReminder(g({ id: 1, qr_expires_at: NOW - 1 }), NOW)?.kind).toBe('expired');
    expect(groupReminder(g({ id: 1, qr_expires_at: NOW - 5 * DAY_MS }), NOW)?.kind).toBe('expired');
  });
  it('stops once the group is marked full or disabled, or replaced', () => {
    expect(groupReminder(g({ id: 1, status: 'full', qr_expires_at: NOW - 1 }), NOW)).toBeNull();
    expect(groupReminder(g({ id: 1, status: 'disabled', qr_expires_at: NOW - 1 }), NOW)).toBeNull();
    expect(groupReminder(g({ id: 1, qr_expires_at: computeExpiresAt(NOW) }), NOW)).toBeNull();
  });
  it('reminds about active groups without a code', () => {
    expect(groupReminder(g({ id: 1, qr_url: null, qr_expires_at: null }), NOW)?.kind).toBe('missing_qr');
  });
  it('alerts "no usable group" once per incident', () => {
    expect(shouldAlertNoGroup(false, null)).toBe(true);
    expect(shouldAlertNoGroup(false, NOW - 1000)).toBe(false);
    expect(shouldAlertNoGroup(true, null)).toBe(false);
  });
  it('sends the digest once per local day at/after the configured hour', () => {
    const tz = 'Asia/Shanghai';
    const nineAm = NOW - 3600_000;
    expect(isDigestDue(nineAm, tz, 10, null)).toBe(false);
    expect(isDigestDue(NOW, tz, 10, null)).toBe(true);
    expect(isDigestDue(NOW, tz, 10, '2026-12-01')).toBe(true);
    expect(isDigestDue(NOW, tz, 10, '2026-12-02')).toBe(false);
    expect(isDigestDue(NOW + 5 * 3600_000, tz, 10, '2026-12-01')).toBe(true); // missed the 10:00 run
  });
  it('uses the local date, not UTC', () => {
    // 2026-12-02 23:30 UTC = 2026-12-03 07:30 in Shanghai
    expect(localParts(Date.UTC(2026, 11, 2, 23, 30), 'Asia/Shanghai')).toEqual({ day: '2026-12-03', hour: 7 });
  });
  it('builds a digest covering no-group links and group problems', () => {
    const d = collectDigest(
      [
        { id: 1, slug: 'ai', name: 'AI', groups: [g({ id: 1, qr_expires_at: NOW + 3600_000 }), g({ id: 2, status: 'full' })] },
        { id: 2, slug: 'b', name: 'B', groups: [g({ id: 3, qr_expires_at: NOW - 1 })] },
      ],
      NOW,
    );
    expect(d.noGroup.map((x) => x.slug)).toEqual(['b']);
    expect(d.groups.map((x) => [x.groupId, x.kind])).toEqual([
      [1, 'expiring'],
      [3, 'expired'],
    ]);
    const msg = formatDigest(d, NOW, 'zh');
    expect(msg.title).toContain('3');
    expect(msg.body).toContain('没有可用的群');
    expect(msg.body).toContain('1 小时后过期');
  });
});

describe('slug', () => {
  it('validates', () => {
    expect(isValidSlug('ai')).toBe(true);
    expect(isValidSlug('ai-group-2')).toBe(true);
    expect(isValidSlug('-ai')).toBe(false);
    expect(isValidSlug('AI')).toBe(false);
    expect(isValidSlug('a/b')).toBe(false);
  });
});
