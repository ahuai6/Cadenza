// The online sources' notes, kept in a file (4.0.0-alpha.33): what the adapters and the host say when a source refuses
// or answers unexpectedly ([online], [qq], [kugou], [bodian], [qishui] warnings) goes to <userData>/logs/online.log
// as well as the console, so a failure the listener meets can be read afterwards. The notes name steps, routes and
// codes; they never carry an address, a token or a song's content (the adapters write them that way). The file keeps
// to a size: past it, it becomes online.old.log and a new one starts.
const fs = require('node:fs');
const path = require('node:path');

const SOURCES = /^\[(online|qq|kugou|bodian|qishui|netease)\]/;
const MAX_BYTES = 512 * 1024;
const MAX_LINE = 800;

/** Keep the sources' warnings in `dir`/online.log too. Returns the file's path. */
function keepOnlineNotes(dir) {
  const file = path.join(dir, 'online.log');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return file;
  }
  const warn = console.warn.bind(console);
  console.warn = (...args) => {
    warn(...args);
    if (typeof args[0] !== 'string' || !SOURCES.test(args[0])) return;
    const text = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, MAX_LINE);
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES)
        fs.renameSync(file, path.join(dir, 'online.old.log'));
      fs.appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
    } catch {
      /* the console has it */
    }
  };
  return file;
}

module.exports = { keepOnlineNotes };
