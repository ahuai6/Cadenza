// Backup and sync (4.1.0): what a backup carries and what it leaves on this device (src/app/backup-format.ts), and the
// network helpers it shares with the devices kept in step (electron/prefs-share.cjs; device-sync.test.ts for those).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { PORTABLE_KEYS, readBackup, BACKUP_FORMAT } from '../../src/app/backup-format';
import { SCHEMA } from '../../src/app/settings/schema';

const share = createRequire(import.meta.url)('../../electron/prefs-share.cjs') as {
  broadcastOf(n: { address: string; prefix: number }): string;
  parseAddress(t: string): { host: string; port: number } | null;
};

const backup = (settings: Record<string, unknown> = {}) => ({
  cadenza: 'backup' as const,
  format: BACKUP_FORMAT,
  version: '4.1.0',
  at: 1,
  from: 'Desk',
  settings,
});

describe('what a backup carries', () => {
  it("leaves out every setting of this device's own", () => {
    for (const k of [
      'audioDevice',
      'audioOut',
      'gfx',
      'scale',
      'fps',
      'deskBounds',
      'openAtLogin',
      'onlineCache',
      'ui',
    ])
      expect(PORTABLE_KEYS, k).not.toContain(k);
    for (const k of ['theme', 'lang', 'volBalance', 'srcNetease', 'spaceWalk']) expect(PORTABLE_KEYS, k).toContain(k);
    expect(PORTABLE_KEYS.length).toBeLessThan(Object.keys(SCHEMA).length);
  });
  it('counts only the settings this build allows, and refuses another shape or a later format', () => {
    const s = readBackup(backup({ theme: 'dark', volBalance: 'yes', gfx: 'lite' }));
    expect(s?.settings).toBe(1);
    expect(readBackup({ ...backup(), format: BACKUP_FORMAT + 1 })).toBeNull();
    expect(readBackup({ ...backup(), cadenza: 'other' as 'backup' })).toBeNull();
  });
});

describe('the network pieces', () => {
  it('reads addresses and broadcast addresses', () => {
    expect(share.parseAddress('192.168.1.5:50123')).toEqual({ host: '192.168.1.5', port: 50123 });
    expect(share.parseAddress('192.168.1.5')).toBeNull();
    expect(share.broadcastOf({ address: '192.168.1.5', prefix: 24 })).toBe('192.168.1.255');
    expect(share.broadcastOf({ address: '10.0.2.16', prefix: 16 })).toBe('10.0.255.255');
  });
});
