// Every setting is declared once (src/app/settings/schema.ts); what is generated from it must be up to date.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULTS, SCHEMA, allowed, type SettingKey } from '../../src/app/settings/schema';
import dict from '../../src/i18n/dict.json';

describe('the settings schema', () => {
  it("the main process's defaults are the schema's (npm run gen:settings)", () => {
    const saved = JSON.parse(readFileSync(new URL('../../electron/settings.defaults.json', import.meta.url), 'utf8'));
    expect(saved).toEqual(DEFAULTS);
  });
  // (4.1.0: the settings synced between the listener's devices, with what each may be)
  it("the settings carried to other devices are the schema's, but those of a device of its own (npm run gen:settings)", () => {
    const portable = JSON.parse(
      readFileSync(new URL('../../electron/settings.portable.json', import.meta.url), 'utf8'),
    );
    const want = (Object.keys(SCHEMA) as SettingKey[]).filter((k) => !(SCHEMA[k] as { device?: true }).device);
    expect(Object.keys(portable)).toEqual(want);
    expect(portable.gfx).toBeUndefined();
    expect(portable.theme).toEqual({ kind: 'choice', options: ['system', 'light', 'dark'] });
  });
  it('every default is a value its own declaration allows; a stray value is not', () => {
    for (const k of Object.keys(SCHEMA) as SettingKey[]) expect(allowed(k, DEFAULTS[k]), k).toBe(true);
    expect(allowed('gfx', 'ultra')).toBe(false);
    expect(allowed('spaceWalk', 9)).toBe(false);
    expect(allowed('volBalance', 'yes')).toBe(false);
  });
  // (since the Android host, 2026-12-07: the settings live in the part every platform's host shares)
  it('the main process keeps no list of its own, and reads the generated one', () => {
    const core = readFileSync(new URL('../../electron/host-core.cjs', import.meta.url), 'utf8');
    expect(core).toContain("const DEFAULTS = require('./settings.defaults.json');");
    const main = readFileSync(new URL('../../electron/main.cjs', import.meta.url), 'utf8');
    expect(main).not.toContain('DEFAULTS');
  });
  it('a setting drawn from its declaration has its name, note and every option named, in every language', () => {
    const D = (dict as { dict: Record<string, Record<string, string>> }).dict,
      missing: string[] = [];
    for (const k of Object.keys(SCHEMA) as SettingKey[]) {
      const d = SCHEMA[k] as {
        kind: string;
        label?: string;
        help?: string;
        options?: readonly (string | number)[];
        optionLabel?: (o: string | number) => [string, Record<string, number>?];
      };
      if (!d.label) continue;
      const keys = [d.label, ...(d.help ? [d.help] : [])];
      if (d.kind === 'choice')
        for (const o of d.options!) keys.push(d.optionLabel ? d.optionLabel(o)[0] : d.label + '.' + o);
      for (const lang of Object.keys(D)) for (const key of keys) if (!D[lang][key]) missing.push(`${lang} ${key}`);
    }
    expect(missing).toEqual([]);
  });
});
