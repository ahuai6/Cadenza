// What the app starts Node with (beside main.cjs, the bundle): the handlers that keep a failure inside Node from ending
// the app, set before the bundle is even read. Node runs inside the app's process, and Node ending — a syntax error in
// the bundle, an exception nothing caught — runs the process's exit and takes the app, and its music, with it.
process.on('unhandledRejection', (error) => console.error('[host] unhandled', error));
process.on('uncaughtException', (error) => console.error('[host] uncaught', error));
console.log(
  '[host] node',
  process.version,
  'icu',
  process.versions.icu || 'none',
  'unicode',
  process.versions.unicode || '-',
  'locale',
  (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().locale;
    } catch (error) {
      return 'no Intl: ' + error.message;
    }
  })(),
);
try {
  require('./main.cjs');
} catch (error) {
  console.error('[host] the host could not start', error);
  // (kept alive, idle: the app goes on without its library rather than ending)
  setInterval(() => {}, 1 << 30);
}
