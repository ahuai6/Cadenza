// Writes, from the one place every setting is declared (src/app/settings/schema.ts):
//   electron/settings.defaults.json  the defaults the main process saves over
//   electron/settings.portable.json  the settings carried to the listener's other devices (all but those of a device of
//                                    its own: `device`), each with what it may be, for the host to check what comes in
// Run after adding or changing a setting; a unit test fails while either file is out of date. (Node reads the
// TypeScript file directly: 22.18 or later.)
import { writeFileSync } from 'node:fs';
import { DEFAULTS, SCHEMA } from '../src/app/settings/schema.ts';

const defaults = new URL('../electron/settings.defaults.json', import.meta.url);
writeFileSync(defaults, JSON.stringify(DEFAULTS, null, 2) + '\n');
const portable = Object.fromEntries(
  Object.entries(SCHEMA)
    .filter(([, d]) => !d.device)
    .map(([k, d]) => [
      k,
      {
        kind: d.kind,
        ...(d.options ? { options: d.options } : {}),
        ...(d.kind === 'range' ? { min: d.min, max: d.max } : {}),
      },
    ]),
);
writeFileSync(new URL('../electron/settings.portable.json', import.meta.url), JSON.stringify(portable, null, 2) + '\n');
console.log(
  `settings: ${Object.keys(DEFAULTS).length} → electron/settings.defaults.json, ${Object.keys(portable).length} → electron/settings.portable.json`,
);
