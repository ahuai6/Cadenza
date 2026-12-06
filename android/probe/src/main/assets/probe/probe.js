// The WebView's side of the probe (ProbeActivity.kt): what this WebView can do for Cadenza's interface — WebGL2 and its
// limits, WebGPU, WebCodecs for exporting video, AudioWorklet, workers — reported once on load; and the background
// audio check, a quiet tone whose clock is ticked to the app once a second.
'use strict';
const P = window.Probe;

async function webViewCaps() {
  const caps = {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory ?? null,
    devicePixelRatio: devicePixelRatio,
    viewport: innerWidth + 'x' + innerHeight,
    jsHeapLimitMB: performance.memory ? Math.round(performance.memory.jsHeapSizeLimit / 1e6) : null,
    crossOriginIsolated: self.crossOriginIsolated,
    offscreenCanvas: typeof OffscreenCanvas === 'function',
    moduleWorker: await moduleWorker(),
    audioWorklet: typeof AudioWorkletNode === 'function',
  };
  // WebGL2: the effect lyrics' layers and the GPU lyric layer
  const gl = document.createElement('canvas').getContext('webgl2');
  if (gl) {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    caps.webgl2 = {
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbuffer: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      floatColorBuffer: !!gl.getExtension('EXT_color_buffer_float'),
    };
  } else caps.webgl2 = null;
  // WebGPU: the page's own rhythm model when the host cannot run it
  if (navigator.gpu) {
    try {
      const a = await navigator.gpu.requestAdapter();
      caps.webgpu = a
        ? {
            vendor: a.info?.vendor,
            architecture: a.info?.architecture,
            device: a.info?.device,
            features: [...a.features],
            maxBufferMB: Math.round(a.limits.maxBufferSize / 1e6),
            maxStorageBufferMB: Math.round(a.limits.maxStorageBufferBindingSize / 1e6),
            maxTexture2D: a.limits.maxTextureDimension2D,
          }
        : 'no adapter';
    } catch (e) {
      caps.webgpu = 'error: ' + e.message;
    }
  } else caps.webgpu = null;
  // WebCodecs: exporting video (H.264 at 1080p and 4K, HEVC, AAC)
  const video = async (codec, width, height) => {
    if (typeof VideoEncoder !== 'function') return null;
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate: 12e6, framerate: 60 });
      return r.supported;
    } catch {
      return false;
    }
  };
  caps.webcodecs = {
    h264_1080p: await video('avc1.640028', 1920, 1080),
    h264_4k: await video('avc1.640033', 3840, 2160),
    hevc_1080p: await video('hvc1.1.6.L120.B0', 1920, 1080),
    aac:
      typeof AudioEncoder === 'function'
        ? (
            await AudioEncoder.isConfigSupported({
              codec: 'mp4a.40.2',
              sampleRate: 48000,
              numberOfChannels: 2,
              bitrate: 192000,
            }).catch(() => ({ supported: false }))
          ).supported
        : null,
  };
  return caps;
}

function moduleWorker() {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' }));
      const w = new Worker(url, { type: 'module' });
      w.onmessage = () => (w.terminate(), resolve(true));
      w.onerror = () => resolve(false);
      setTimeout(() => resolve(false), 2000);
    } catch {
      resolve(false);
    }
  });
}

// the background audio check: a quiet tone, its clock sent to the app every second
let tone = null;
function toggleTone() {
  const b = document.getElementById('bg');
  if (tone) {
    clearInterval(tone.timer);
    tone.ctx.close();
    tone = null;
    b.textContent = '后台音频：开始';
    b.setAttribute('aria-pressed', 'false');
    return;
  }
  const ctx = new AudioContext();
  const osc = new OscillatorNode(ctx, { frequency: 440 });
  const gain = new GainNode(ctx, { gain: 0.01 });
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  tone = { ctx, timer: setInterval(() => P.tick(ctx.currentTime), 1000) };
  b.textContent = '后台音频：停止';
  b.setAttribute('aria-pressed', 'true');
}

window.showReport = () => {
  document.getElementById('out').textContent = P.report();
};

document.getElementById('path').textContent = P.reportPath();
document.getElementById('scan').onclick = () => P.scanMusic();
document.getElementById('usb').onclick = () => (P.usbAudio(), showReport());
document.getElementById('bg').onclick = toggleTone;
showReport();
webViewCaps()
  .then((caps) => P.put('webview', JSON.stringify(caps)))
  .catch((e) => P.put('webview', JSON.stringify({ error: String(e) })))
  .finally(showReport);
