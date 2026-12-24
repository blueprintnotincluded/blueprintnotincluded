// Campaign tools that write to a database take its uri on the command line.
// This refuses any uri that is not this machine's: every host in it must be a
// loopback address. The check reads the host list itself, so "localhost" in a
// database name, a password or a longer hostname does not pass.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function assertLocalMongoUri(uri) {
  const match = /^mongodb:\/\/([^/?#]*)/.exec(String(uri));
  // mongodb+srv:// names its hosts in DNS, which cannot be checked here.
  if (!match) throw new Error('local databases only: expected a mongodb:// uri');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).split(',');
  for (const host of hosts) {
    const name = host.replace(/:\d+$/, '').toLowerCase();
    if (!LOOPBACK.has(name)) throw new Error(`local databases only: "${host}" is not this machine`);
  }
  return uri;
}

module.exports = { assertLocalMongoUri };

if (require.main === module) {
  const assert = require('assert');
  for (const ok of [
    'mongodb://127.0.0.1:27918/db',
    'mongodb://localhost/db',
    'mongodb://u:p@[::1]:27017,127.0.0.1:27018/db?x=1',
  ])
    assert.doesNotThrow(() => assertLocalMongoUri(ok), ok);
  for (const bad of [
    'mongodb://db.example/localhost',
    'mongodb://localhost@db.example/db',
    'mongodb://localhost.example/db',
    'mongodb://127.0.0.1,db.example/db',
    'mongodb+srv://localhost/db',
    'mongodb://127.0.0.10/db',
    '',
  ])
    assert.throws(() => assertLocalMongoUri(bad), /local databases only/, bad);
  console.log('local-mongo: ok');
}
