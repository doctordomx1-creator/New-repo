// Boot smoke test: builds the same bundles CI ships, serves public/ and loads the app in jsdom.
// Fails if the app throws during start-up (for example the Realtime "API key" error) or never renders.
// Usage: node scripts/smoke.js   (needs: npm i --no-save jsdom@24 esbuild in the CI job)
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');
const { TextEncoder, TextDecoder } = require('util');
const http = require('http');

const root = path.join(__dirname, '..');
const out = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ermoto-smoke-'));
const pub = path.join(out, 'public');
fs.cpSync(path.join(root, 'public'), pub, { recursive: true });

// Same build steps as the APK workflow (vendor bundle without identifier renaming).
const esb = path.join(root, 'node_modules', '.bin', 'esbuild');
const bin = fs.existsSync(esb) ? esb : 'npx --no-install esbuild';
execSync(`${bin} public/app.js public/calls.js public/crypto.js public/i18n.js --target=chrome55 --minify --allow-overwrite --outdir=${pub} --log-level=warning`, { cwd: out, stdio: 'inherit' });
fs.mkdirSync(path.join(pub, 'vendor'), { recursive: true });
execSync(`${bin} ${path.join(root, "node_modules/@supabase/supabase-js/dist/umd/supabase.js")} --target=chrome55 --minify-whitespace --minify-syntax --outfile=${pub}/vendor/supabase.js --log-level=warning`, { cwd: out, stdio: 'inherit' });
let html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8')
  .replace('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js', '/vendor/supabase.js');
fs.writeFileSync(path.join(pub, 'index.html'), html);

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push(String(e && e.message || e)));

const FORBIDDEN = [/API key is required/, /is not defined/, /SyntaxError/, /Cannot read properties of undefined/];

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = path.join(pub, decodeURIComponent(req.url.split('?')[0]));
  if (p.endsWith(path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(pub, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
server.listen(0, '127.0.0.1', () => run(server.address().port));

function run(port) {
JSDOM.fromURL('http://127.0.0.1:' + port + '/', {
  runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) {
    w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
    w.fetch = () => new Promise(() => {}); // no network in CI: requests simply hang
    class FakeWS { constructor() {} send() {} close() {} addEventListener() {} removeEventListener() {} set onopen(f) {} set onmessage(f) {} set onclose(f) {} set onerror(f) {} }
    w.WebSocket = FakeWS;
    Object.defineProperty(w.navigator, 'serviceWorker', { value: { register() { return Promise.resolve(); } }, configurable: true });
    w.addEventListener('error', (e) => errors.push(String((e.error && e.error.message) || e.message)));
  },
}).then((dom) => {
  setTimeout(() => {
    const doc = dom.window.document;
    const rendered = doc.getElementById('root') && doc.getElementById('root').children.length > 0;
    const bad = errors.filter((e) => FORBIDDEN.some((re) => re.test(e)));
    console.log('rendered:', rendered, '| errors:', errors.length, '| forbidden:', bad.length);
    if (errors.length) console.log(errors.slice(0, 10).join('\n'));
    const ok = rendered && bad.length === 0;
    server.close();
    process.exit(ok ? 0 : 1);
  }, 6000);
}).catch((e) => { console.error('smoke failed to load:', e.message); process.exit(1); });
}
