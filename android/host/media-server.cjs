// The library's files for the page: covers, audio, a song's MV… The page asks for <origin>/cadenza/<kind>/<rest>; the
// app's WebView passes those requests here (android/app MediaProxy.kt) with its token, and this hands
// them to the library's own cadenza:// handler (electron/library.cjs registerProtocol) as cadenza://<kind>/<rest>, the
// same answers the desktop gives, ranges included.
const http = require('node:http');
const { Readable } = require('node:stream');

/** Serve `handler` (Request-like → Response) on a loopback port; resolves with the port. */
function serveMedia({ token, handler }) {
  const server = http.createServer(async (req, res) => {
    if (req.headers['x-cadenza-token'] !== token) {
      res.writeHead(403).end();
      return;
    }
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const response = await handler({
        url: 'cadenza:/' + req.url,
        method: req.method,
        headers,
        signal: abort.signal,
      });
      const out = {};
      response.headers.forEach((v, k) => (out[k] = v));
      res.writeHead(response.status, out);
      if (!response.body || req.method === 'HEAD') {
        res.end();
        return;
      }
      const body = Readable.fromWeb(response.body);
      body.on('error', () => res.destroy());
      body.pipe(res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end();
      if (!abort.signal.aborted) console.error('[media]', req.url, error?.message);
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

module.exports = { serveMedia };
