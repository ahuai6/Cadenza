// The output, standard or Hi-Fi passthrough (Settings → Audio → Output), in either interface's settings: the same
// choice and the same reason when Hi-Fi cannot be had here — on Windows only on the desktop, and on a phone only on
// Android 14 or later with a USB audio device plugged in. Shown in both cases, its Hi-Fi side unavailable until then:
// a choice that looked taken while nothing changed (the space's, 4.1.0) or that was not there at all (the classic
// page's on a phone) told the listener less than a choice with its reason beside it.
import { useEffect } from 'react';
import { tx } from '../../i18n';
import { settings, useStore } from '../state';
import { setSettings } from '../actions/settings';
import { hifi, refresh as hifiRefresh } from '../playback/hifi';
import { Seg, option } from './kit';
import type { Frame } from './SettingField';

export function AudioOutField({ frame, fit = true }: { frame: Frame; fit?: boolean }) {
  const h = useStore(hifi),
    want = useStore(settings, (x) => x.audioOut === 'hifi'),
    phone = useStore(settings, (x) => x.platform === 'android');
  useEffect(() => {
    void hifiRefresh().catch(() => {});
  }, []);
  // (what plays now: the setting kept for Hi-Fi still plays the standard way while Hi-Fi cannot be had, and Hi-Fi comes
  // by itself once it can — a USB device plugged in)
  const on = want && h.supported;
  return frame({
    label: tx('s.set.out'),
    // (why Hi-Fi cannot be had here, beside the choice)
    help: h.supported ? undefined : tx(phone ? 's.set.hifiNo.phone' : 's.set.hifiNo'),
    children: (
      <Seg
        size="sm"
        fit={fit}
        value={on ? 'hifi' : 'standard'}
        off={h.supported ? undefined : ['hifi']}
        onChange={(v) => {
          if (v === 'hifi' && !h.supported) return;
          void setSettings({ audioOut: v });
        }}
        options={[option('standard', 's.set.out.std'), option('hifi', 's.set.out.hifi')]}
      />
    ),
  });
}
