import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const code = fs.readFileSync(path.join(__dirname, 'ehentai.js'), 'utf8');

let getCalls = [];
let postCalls = [];
let activeDocs = 0;
let maxConcurrentDocs = 0;
let sleepLog = [];

let apiMode = 'normal';
let apiAttemptCounter = 0;
let keyVersion = 1;

class MockHtmlDocument {
  constructor(body) {
    this.body = body;
    this.disposed = false;
    activeDocs++;
    if (activeDocs > maxConcurrentDocs) maxConcurrentDocs = activeDocs;
  }
  querySelectorAll(sel) {
    if (sel === 'div.gdtm > div' || sel === 'div.gt100 > a > div' || sel === 'div.gt200 > a > div') return [];
    if (sel === 'div.gdtl > a > img') {
      return [
        { attributes: { src: 'https://ehgt.org/t/1.jpg' } },
        { attributes: { src: 'https://ehgt.org/t/2.jpg' } },
      ];
    }
    if (sel === 'table.ptb > tbody > tr > td > a') {
      return [{ attributes: { href: 'https://exhentai.org/g/123/abc/?p=0' } }];
    }
    if (sel === 'div#gdt a') {
      return [
        { attributes: { href: 'https://exhentai.org/s/key0/123-1' } },
        { attributes: { href: 'https://exhentai.org/s/key1/123-2' } },
      ];
    }
    if (sel === 'script') {
      return [{ text: `var showkey="sk_v${keyVersion}";` }];
    }
    return [];
  }
  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      activeDocs--;
    }
  }
}

const sandbox = {
  console, Date, Math, Map, Set, Promise, RegExp, Number, String, Array, JSON, isNaN, encodeURIComponent,
  setTimeout: (cb, ms) => {
    sleepLog.push(ms);
    globalThis.setTimeout(cb, Math.min(ms, 5));
  },
  ComicSource: class ComicSource {
    loadSetting(k) { return k === 'domain' ? 'exhentai.org' : false; }
    loadData() { return null; }
    saveData() {}
    translate(s) { return s; }
  },
  HtmlDocument: MockHtmlDocument,
  Network: {
    get: async (url, headers) => {
      getCalls.push({ url, headers });
      if (url.includes('?nl=')) {
        return {
          status: 200,
          body: '<img id="img" src="https://new-node.hath.network:8443/switched.webp" /><a onclick="return nl(\'nl-next-2\')">Reload</a>'
        };
      }
      if (url.includes('?fail500') && getCalls.length <= 2) {
        return { status: 500, body: 'Server Error' };
      }
      return { status: 200, body: '<html>ok</html>' };
    },
    post: async (url, headers, payload) => {
      postCalls.push({ url, payload });
      apiAttemptCounter++;
      if (apiMode === 'flaky500') {
        if (apiAttemptCounter <= 2) return { status: 500, body: 'Internal Server Error' };
        if (apiAttemptCounter === 3) return { status: 200, body: '<html>bad gateway</html>' };
      }
      if (apiMode === 'expiredKey' && payload.showkey === 'sk_v1') {
        keyVersion = 2;
        return { status: 200, body: JSON.stringify({ error: 'Invalid showkey' }) };
      }
      if (apiMode === 'quota509') {
        return {
          status: 200,
          body: JSON.stringify({
            i3: '<img id="img" src="https://exhentai.org/img/509.gif" style="width:100px">',
            i6: "nl('node-2')"
          })
        };
      }
      return {
        status: 200,
        body: JSON.stringify({
          i3: `<img id="img" src="https://hath.example/${payload.page}_${payload.nl || 'init'}_${payload.showkey}.jpg" style="width:100px">`,
          i6: `return nl('nl-${apiAttemptCounter}')`
        })
      };
    }
  }
};

vm.createContext(sandbox);
vm.runInContext(code + '\nthis.__Ehentai = Ehentai;', sandbox);
const eh = new sandbox.__Ehentai();

const results = await Promise.all([
  eh.comic.onImageLoad('0', 'https://exhentai.org/g/123/abc/', null),
  eh.comic.onImageLoad('1', 'https://exhentai.org/g/123/abc/', null),
  eh.comic.onImageLoad('0', 'https://exhentai.org/g/123/abc/', null),
  eh.comic.onImageLoad('1', 'https://exhentai.org/g/123/abc/', null),
  eh.comic.onImageLoad('0', 'https://exhentai.org/g/123/abc/', null),
]);
assert.equal(getCalls.length, 2, `Expected 2 GET calls (1 thumb + 1 key), got ${getCalls.length}`);
assert.equal(activeDocs, 0, 'HtmlDocument leaked!');
assert.ok(maxConcurrentDocs <= 1, `Too many concurrent docs: ${maxConcurrentDocs}`);
assert.equal(results[0].url, 'https://hath.example/1_init_sk_v1.jpg');

apiMode = 'flaky500';
apiAttemptCounter = 0;
sleepLog = [];
const res2 = await eh.comic.onImageLoad('0', 'https://exhentai.org/g/123/abc/', null);
assert.ok(res2.url.includes('https://hath.example/1_init_sk_v1.jpg'));
assert.ok(sleepLog.some(ms => ms >= 1500), `Expected backoff delay >= 1500ms, got ${sleepLog}`);

apiMode = 'normal';
sleepLog = [];
const retry1 = await res2.onLoadFailed();
assert.equal(retry1.url, 'https://new-node.hath.network:8443/switched.webp', `Expected switched node via ?nl=, got ${retry1.url}`);
assert.ok(getCalls.some(c => c.url.includes('?nl=nl-4')), 'Expected HTML GET with ?nl=nl-4');
assert.ok(sleepLog.some(ms => ms >= 1500), 'Expected backoff in onLoadFailed');

// Test 4: badHosts blacklist proactively skips recently failed H@H host on next page
getCalls = [];
const resProactive = await eh.comic.onImageLoad('1', 'https://exhentai.org/g/123/abc/', null);
assert.equal(resProactive.url, 'https://new-node.hath.network:8443/switched.webp', `Expected proactive skip of bad host, got ${resProactive.url}`);
assert.ok(getCalls.some(c => c.url.includes('?nl=')), 'Expected proactive HTML ?nl= switch');

// Test 5: expired showkey automatically invalidates cache and refreshes key
eh._runtimeCache.badHosts.clear();
apiMode = 'expiredKey';
const res4 = await eh.comic.onImageLoad('0', 'https://exhentai.org/g/123/abc/', null);
assert.ok(res4.url.includes('sk_v2'), `Expected refreshed key sk_v2, got ${res4.url}`);

// Test 6: 509.gif quota image rejected instead of silently saved
apiMode = 'quota509';
let caught509 = false;
try {
  await eh.comic.onImageLoad('0', 'https://exhentai.org/g/123/abc/', null);
} catch (e) {
  caught509 = String(e).includes('509');
}
assert.equal(caught509, true, 'Expected 509 image to throw');
assert.equal(activeDocs, 0, 'Final HtmlDocument leaked!');

console.log('ALL EHENTAI.JS TESTS PASSED!');
