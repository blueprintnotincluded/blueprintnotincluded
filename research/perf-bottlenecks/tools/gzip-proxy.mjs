// Campaign tool: stands where Cloudflare stands in production. The app sends
// its responses uncompressed and leaves compression to the edge, so a browser
// pointed straight at the app would count bytes no visitor downloads. This
// proxy gzips the content types an edge compresses and passes everything else
// through untouched.
//
//   node gzip-proxy.mjs <listen port> <app port> [delay ms]
import http from 'node:http';
import zlib from 'node:zlib';

// A third argument delays every response by that many ms: a stand-in for a
// round trip to the server, for experiments whose effect is only visible over
// a network. The charter's measurement never uses it.
const [listen, upstream, delayMs = 0] = process.argv.slice(2).map(Number);
const COMPRESSIBLE =
  /^(text\/|application\/(json|javascript|xml|manifest\+json|wasm)|image\/svg\+xml|font\/(ttf|otf)|application\/(x-font-ttf|vnd\.ms-fontobject))/;

http
  .createServer(async (req, res) => {
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    const headers = { ...req.headers, host: `127.0.0.1:${upstream}` };
    const wantsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    delete headers['accept-encoding'];
    const up = http.request(
      { host: '127.0.0.1', port: upstream, method: req.method, path: req.url, headers },
      r => {
        const h = { ...r.headers };
        const hasBody = req.method !== 'HEAD' && ![204, 304].includes(r.statusCode);
        if (wantsGzip && hasBody && !h['content-encoding'] && COMPRESSIBLE.test(h['content-type'] || '')) {
          delete h['content-length'];
          h['content-encoding'] = 'gzip';
          h.vary = h.vary ? `${h.vary}, Accept-Encoding` : 'Accept-Encoding';
          res.writeHead(r.statusCode, h);
          r.pipe(zlib.createGzip()).pipe(res);
        } else {
          res.writeHead(r.statusCode, h);
          r.pipe(res);
        }
      }
    );
    up.on('error', e => {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(e.message));
    });
    req.pipe(up);
  })
  .listen(listen, '127.0.0.1', () => console.log(`gzip proxy ${listen} -> ${upstream}`));
