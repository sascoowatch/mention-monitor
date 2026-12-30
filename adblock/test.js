// Run: node test.js   Exercises background.js and content.js against fakes (no browser needed).
const vm = require('vm'), fs = require('fs'), assert = require('assert');
const read = (f) => fs.readFileSync(__dirname + '/' + f, 'utf8');
const bundled = JSON.parse(read('config.json'));
const URL_ = 'https://example.test/config.json';

(async () => {
  // --- background: bundled config, remote override, bad remote values rejected ---
  const store = {}, css = [];
  let failCss = false, onMessage, onStartup, onNav, remote = { skip: '.new-skip', nag: 42, bogus: 1, adVideo: 'a[x="y', nagBackdrop: 'html, .x', hide: ['.a', 'x{background:red}', '.b', '@import url(//x/y.css)', 'p;q', '.c /* x', '.u[a="b', 'body', '*', '', '.t\\', 'a[x="\n"]'] };
  const chrome = {
    runtime: { getURL: (f) => f, onInstalled: { addListener() {} }, onStartup: { addListener: (f) => (onStartup = f) }, onMessage: { addListener: (f) => (onMessage = f) } },
    storage: { local: { get: async () => ({ ...store }), set: async (o) => Object.assign(store, o) } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    scripting: { insertCSS: async (o) => { if (failCss) throw new Error('frame refused'); css.push(o); } },
    webNavigation: { onCommitted: { addListener: (f) => (onNav = f) } },
  };
  const cosmeticData = {
    'cosmetic/generic.json': ['.always a', '[data-ad]'], // always-on: no cheap lookup by name
    'cosmetic/names.json': { c: ['ad', 'keep-me', 'x'], i: ['top'] }, // plain .class / #id rules, looked up by name
    'cosmetic/specific.json': { 'example.com': ['.own', '.cancelled'], 'gh.com': ['.gown'], 'eh.com': ['.eown'], 'sh.com': ['.sown'], localhost: ['.lown'] },
    'cosmetic/unhide.json': { 'example.com': ['.cancelled'], 'shop.example.com': ['.ad'] },
    'cosmetic/nogeneric.json': { generichide: ['gh.com'], elemhide: ['eh.com'], specifichide: ['sh.com'] },
  };
  const fetch = async (u) => ({ ok: true, json: async () => cosmeticData[u] ?? (u === URL_ ? remote : bundled) });
  vm.runInNewContext(read('background.js').replace("UPDATE_URL = ''", `UPDATE_URL = '${URL_}'`), { chrome, fetch, URL });
  onStartup();
  await new Promise((r) => setTimeout(r, 10)); // let refresh() store the remote copy
  const cfg = await new Promise((res) => assert(onMessage('config', { tab: { id: 7 }, frameId: 0 }, res) === true));
  assert.equal(cfg.skip, '.new-skip', 'remote selector applied');
  assert.equal(cfg.nag, bundled.nag, 'wrong-type remote value ignored');
  assert(!('bogus' in cfg), 'unknown key ignored');
  assert.equal(cfg.adVideo, bundled.adVideo, 'malformed remote selector falls back to bundled');
  assert.equal(cfg.nagBackdrop, bundled.nagBackdrop, 'remote selector that matches <html> falls back to bundled');
  assert.equal(css[0].css, '.a{display:none!important}.b{display:none!important}', 'css-breaking, at-rule, comment, unbalanced and whole-page remote entries dropped, one rule per selector');
  assert.equal(css[0].target.tabId, 7);
  assert.equal(onMessage('other', {}, () => {}), undefined, 'other messages ignored');

  // --- element hiding: generic + per-site rules, per-site exceptions, parent-domain lookup ---
  const before = css.length;
  await onNav({ tabId: 9, documentId: 'N0', url: 'chrome://settings/' });
  assert.equal(css.length, before, 'non-http pages skipped');
  await onNav({ tabId: 9, documentId: 'N1', url: 'https://other.org/' });
  assert.equal(css.at(-1).css, '.always a{display:none!important}[data-ad]{display:none!important}', 'plain site gets only the always-on rules');
  assert.deepEqual(css.at(-1).target, { tabId: 9, documentIds: ['N1'] }, 'targets the committed document, so a frame that navigated on is not hit');
  await onNav({ tabId: 9, documentId: 'N2', url: 'https://shop.example.com/page' });
  const sheet = css.at(-1).css;
  assert(sheet.includes('.always a{') && sheet.includes('.own{'), 'parent-domain rules applied');
  assert(!sheet.includes('.cancelled{'), 'exceptions remove parent-domain rules');
  await onNav({ tabId: 9, documentId: 'N3', url: 'https://www.gh.com/' });
  assert.equal(css.at(-1).css, '.gown{display:none!important}', '$generichide: site rules only, on subdomains too');
  await onNav({ tabId: 9, documentId: 'N4', url: 'https://sh.com/' });
  assert.equal(css.at(-1).css, '.always a{display:none!important}[data-ad]{display:none!important}', '$specifichide: generic rules only');
  await onNav({ tabId: 9, documentId: 'N5', url: 'http://localhost:8080/' });
  assert(css.at(-1).css.endsWith('.lown{display:none!important}'), 'single-label host still gets its own rules');
  const n = css.length;
  await onNav({ tabId: 9, documentId: 'N6', url: 'https://eh.com/' });
  assert.equal(css.length, n, '$elemhide: nothing injected');

  // --- names reported by cosmetic.js: only the ad selectors whose names the page uses get injected ---
  let lastReply;
  const report = async (names, sender) => { const n = css.length; assert(onMessage({ names }, sender, (r) => (lastReply = r)) === true, 'reply kept open'); await new Promise((r) => setTimeout(r, 10)); return css.slice(n); };
  const tab = (url) => ({ tab: { id: 9 }, documentId: 'D1', url });
  let got = await report({ c: ['ad', 'nope', 'x'], i: ['top', 'zzz'] }, tab('https://other.org/'));
  assert.equal(got.length, 1);
  assert.equal(got[0].css, '.ad{display:none!important}.x{display:none!important}#top{display:none!important}', 'only names in the list');
  assert.equal(lastReply, true, 'applied: replies true');
  failCss = true; await report({ c: ['ad'], i: [] }, tab('https://other.org/')); failCss = false;
  assert.equal(lastReply, false, 'insertCSS refused: replies false so the names are reported again');
  assert.deepEqual(got[0].target, { tabId: 9, documentIds: ['D1'] }, 'targets the document, not the frame');
  got = await report({ c: ['ad', 'keep-me'], i: [] }, tab('https://shop.example.com/'));
  assert.equal(got[0].css, '.keep-me{display:none!important}', 'per-site exception removes the name rule');
  assert.equal((await report({ c: ['ad'], i: [] }, tab('https://www.gh.com/'))).length, 0, '$generichide: names ignored');
  assert.equal((await report({ c: ['ad'], i: [] }, tab('https://eh.com/'))).length, 0, '$elemhide: names ignored');
  assert.equal((await report({ c: ['ad'], i: [] }, tab('chrome://newtab/'))).length, 0, 'non-http frame ignored');
  assert.equal(lastReply, true, 'early return still replies');
  assert.equal((await report({ c: ['ad'], i: [] }, { url: 'https://other.org/' })).length, 0, 'no tab, ignored');
  assert.equal((await report({ c: 'ad', i: null }, tab('https://other.org/'))).length, 0, 'malformed payload ignored');
  assert.equal((await report({ c: ['nope'], i: [] }, tab('https://other.org/'))).length, 0, 'no match, nothing injected');

  // --- a refused frame must not stop config from reaching the skipper; a null remote copy is ignored ---
  failCss = true; store.remote = null;
  const cfg2 = await new Promise((res) => onMessage('config', { tab: { id: 7 }, frameId: 1 }, res));
  assert.equal(cfg2.skip, bundled.skip, 'null remote falls back to bundled config');
  failCss = false;

  // --- cosmetic.js: reports each class/id name once, including names that appear later ---
  const sent = [], timers = []; let observe, opts;
  const el = (id, classes, kids = []) => ({ nodeType: 1, id, classList: classes, querySelectorAll: () => kids });
  vm.runInNewContext(read('cosmetic.js'), {
    document: { documentElement: el('', [], [el('a', ['ad', 'x'])]) },
    MutationObserver: class { constructor(cb) { observe = cb; } observe(_, o) { opts = o; } },
    chrome: { runtime: { sendMessage: async (m) => sent.push(m) } },
    setTimeout: (f) => timers.push(f),
  });
  assert.deepEqual(opts, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id'] }, 'watches the whole tree, only class and id changes');
  timers.shift()();
  assert.deepEqual(sent[0], { names: { c: ['ad', 'x'], i: ['a'] } }, 'initial scan reports names');
  observe([{ type: 'childList', addedNodes: [el('b', ['x', 'y'])] }]);
  timers.shift()();
  assert.deepEqual(sent[1], { names: { c: ['y'], i: ['b'] } }, 'added node: only unseen names');
  observe([{ type: 'attributes', target: el('', ['z']) }]);
  timers.shift()();
  assert.deepEqual(sent[2], { names: { c: ['z'], i: [] } }, 'class change on an existing node');
  observe([{ type: 'attributes', target: el('a', ['ad']) }]);
  timers.shift()();
  assert.equal(sent.length, 3, 'nothing new, nothing sent');

  // --- cosmetic.js: a rejected send is forgotten so the names can be reported again; the seen set is capped ---
  {
    const sent2 = [], timers2 = []; let observe2, reject = true;
    const many = Array.from({ length: 50010 }, (_, k) => 'g' + k);
    vm.runInNewContext(read('cosmetic.js'), {
      document: { documentElement: el('', [], [el('', ['r1'])]) },
      MutationObserver: class { constructor(cb) { observe2 = cb; } observe() {} },
      chrome: { runtime: { sendMessage: async (m) => { sent2.push(m); if (reject) throw new Error('no receiver'); } } },
      setTimeout: (f) => timers2.push(f),
    });
    timers2.shift()();
    await new Promise((r) => setTimeout(r, 5));
    reject = false;
    observe2([{ type: 'childList', addedNodes: [el('', ['r1'])] }]);
    timers2.shift()();
    assert.deepEqual(sent2[1], { names: { c: ['r1'], i: [] } }, 'names from a rejected send are reported again');
    observe2([{ type: 'childList', addedNodes: [el('', many)] }]);
    timers2.shift()();
    assert.equal(sent2[2].names.c.length, 50000 - 1, 'seen set stops growing at the cap');
  }

  // --- cosmetic.js: a worker reply of false (hiding not applied) also makes the names reportable again ---
  {
    const sent3 = [], timers3 = []; let observe3, applied = false;
    vm.runInNewContext(read('cosmetic.js'), {
      document: { documentElement: el('', [], [el('', ['q1'])]) },
      MutationObserver: class { constructor(cb) { observe3 = cb; } observe() {} },
      chrome: { runtime: { sendMessage: async (m) => { sent3.push(m); return applied; } } },
      setTimeout: (f) => timers3.push(f),
    });
    timers3.shift()();
    await new Promise((r) => setTimeout(r, 5));
    applied = true;
    observe3([{ type: 'childList', addedNodes: [el('', ['q1'])] }]);
    timers3.shift()();
    assert.deepEqual(sent3[1], { names: { c: ['q1'], i: [] } }, 'false reply: names reported again');
    await new Promise((r) => setTimeout(r, 5));
    observe3([{ type: 'childList', addedNodes: [el('', ['q1'])] }]);
    timers3.shift()();
    assert.equal(sent3.length, 2, 'true reply: names stay remembered, nothing re-sent');
  }

  // --- background: a failed list load is not cached; later navigations recover ---
  {
    let broken = true, nav; const css3 = [];
    const fetch3 = async (u) => { if (broken && u.startsWith('cosmetic/')) throw new Error('offline'); return { ok: true, json: async () => cosmeticData[u] ?? bundled }; };
    vm.runInNewContext(read('background.js'), { chrome: { ...chrome, scripting: { insertCSS: async (o) => css3.push(o) }, webNavigation: { onCommitted: { addListener: (f) => (nav = f) } } }, fetch: fetch3, URL });
    await assert.rejects(nav({ tabId: 1, documentId: 'X', url: 'https://other.org/' }), /offline/);
    broken = false;
    await nav({ tabId: 1, documentId: 'Y', url: 'https://other.org/' });
    assert.equal(css3.length, 1, 'recovers once the lists load');
  }

  // --- build: exception lines in every shape the lists use ---
  {
    const { parseNoHide } = await import('./build/nohide.mjs');
    const r = parseNoHide([
      '@@||a.com^$generichide', '@@*$ghide,domain=b.com|c.org|~d.com|gmx.*', '@@||e.com^$ehide', '@@||f.com^$shide',
      '@@||g.com^$generichide,domain=h.com', '@@*$media,domain=i.com', '@@||j.com/path$generichide', '||k.com^$generichide', '@@||l.com^$ehide,badfilter',
    ]);
    const as = (k) => [...r[k]].sort().join();
    assert.equal(as('generichide'), 'a.com,b.com,c.org', '@@*$ghide domain list parsed; entity and ~negated hosts skipped');
    assert.equal(as('elemhide'), 'e.com');
    assert.equal(as('specifichide'), 'f.com');
  }

  // --- build: cosmetic line parser (what is kept, what is dropped) ---
  {
    const { parseCosmetic, validSelector } = await import('./build/cosmetic-parse.mjs');
    const r = parseCosmetic([
      '##.ad', 'a.com##.site', '~b.com##.except', 'c.com#@#.cancel', '#@#.off', 'google.*##.entity', 'a.com##.x:has-text(y)', 'a.com##.u[a="b',
      'a.com##.br{x}', 'd.com,google.*##.mixed', '~e.com,f.com##.neg', 'g.com##+js(x)', '! comment',
    ]);
    const o = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v]]));
    assert.deepEqual([...r.generic].sort(), ['.ad', '.except'], 'generic kept, ~site rule is generic');
    assert.deepEqual(o(r.specific), { 'a.com': ['.site'], 'd.com': ['.mixed'], 'f.com': ['.neg'] }, 'site rules; entity-only skipped, entity host dropped from a mix');
    assert.deepEqual(o(r.unhide), { 'b.com': ['.except'], 'c.com': ['.cancel'], 'e.com': ['.neg'] }, 'exceptions');
    assert.deepEqual([...r.genericOff], ['.off'], 'global #@# exception');
    assert(validSelector('a[href="x]y"]') && !validSelector('a[href="x') && !validSelector('a)'), 'bracket and quote balance');
    assert(!validSelector('.a\\') && !validSelector('a[x="\n"]') && validSelector('.a\\:b'), 'trailing backslash and raw newline rejected, escapes kept');
  }

  // --- content: ad is skipped, then the user's mute/speed come back ---
  const video = { muted: false, playbackRate: 1.5, duration: 30, currentTime: 0, play() {} };
  const other = { muted: false, playbackRate: 1, play() {} };
  let ad = true, clicked = 0, tick;
  const document = { querySelector(q) {
    if (q === bundled.adVideo) return ad ? video : null;
    if (q === bundled.skip) return { click: () => clicked++ };
    if (q === 'video') return other; // a different <video> comes first on the page, as on YouTube
    return null;
  } };
  const chromeC = { runtime: { sendMessage: async () => bundled } };
  vm.runInNewContext(read('content.js'), { chrome: chromeC, document, isFinite, setInterval: (f) => (tick = f) });
  await new Promise((r) => setTimeout(r, 10));
  tick();
  assert(video.muted && video.playbackRate === 16 && video.currentTime === 30 && clicked === 1, 'ad skipped');
  ad = false; tick();
  assert(!video.muted && video.playbackRate === 1.5, 'user settings restored on the video we changed');
  assert(!other.muted && other.playbackRate === 1, 'other videos untouched');

  // --- content: a throwing selector does not stop the loop, and <body> is never removed ---
  {
    const body = { removed: 0, remove() { this.removed++; } }, dlg = { removed: 0, remove() { this.removed++; } };
    let tick2, nagUp = true;
    const doc = { body, documentElement: {}, querySelector(q) {
      if (q === 'BAD[') throw new SyntaxError('bad selector');
      if (q === 'NAG') return nagUp ? {} : null;
      if (q === 'tp-yt-paper-dialog:has(NAG)') return dlg;
      if (q === 'BACKDROP') return body;
      return null;
    } };
    vm.runInNewContext(read('content.js'), { chrome: { runtime: { sendMessage: async () => ({ adVideo: 'BAD[', skip: 'BAD[', nag: 'NAG', nagBackdrop: 'BACKDROP' }) } }, document: doc, isFinite, setInterval: (f) => (tick2 = f) });
    await new Promise((r) => setTimeout(r, 10));
    tick2();
    assert.equal(dlg.removed, 1, 'nag dialog removed despite a throwing selector elsewhere');
    assert.equal(body.removed, 0, 'page body never removed');
  }
  console.log('all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
