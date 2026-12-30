// Selectors live in config.json. When YouTube changes its markup, host an edited copy
// and set UPDATE_URL to it; installs pick it up within a day, no reinstall needed.
// shortcut: the remote copy is unsigned (selectors only, never code), so host it somewhere you control.
const UPDATE_URL = '';

async function refresh() {
  if (!UPDATE_URL) return;
  try {
    const res = await fetch(UPDATE_URL, { cache: 'no-store' });
    if (res.ok) await chrome.storage.local.set({ remote: await res.json() });
  } catch {} // offline or bad JSON: keep the last good copy
}

// A remote selector must be one well-formed selector: an unclosed quote or bracket, a `;`, an at-rule or a comment
// could swallow or rewrite the rules after it, and a bare html/body/* would hide or remove the whole page.
// shortcut: syntax is checked by hand (no DOM in a worker); a well-formed but non-existent selector just matches nothing.
function safeSelector(s) {
  if (typeof s !== 'string' || !s.trim() || s.length > 500 || /[{};<@\n\r\f]|\/\*|\*\//.test(s)) return false;
  if (s.split(',').some((p) => /^(html|body|head|\*|:root)$/i.test(p.trim()))) return false;
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { if (++i >= s.length) return false; continue; } // a trailing backslash would escape the rule's `{`
    const top = stack.at(-1);
    if (top === '"' || top === "'") { if (c === top) stack.pop(); continue; }
    if (c === '"' || c === "'" || c === '(' || c === '[') stack.push(c);
    else if (c === ')' || c === ']') { if (stack.pop() !== (c === ')' ? '(' : '[')) return false; }
  }
  return stack.length === 0;
}

async function config() {
  const base = await (await fetch(chrome.runtime.getURL('config.json'))).json();
  const { remote } = await chrome.storage.local.get('remote');
  // Take only known keys of the right shape, so a bad remote copy (even `null`) cannot break the extension.
  const ok = ([k, v]) => k in base && typeof v === typeof base[k] && Array.isArray(v) === Array.isArray(base[k]);
  const cfg = { ...base, ...Object.fromEntries(Object.entries(remote ?? {}).filter(ok)) };
  cfg.hide = cfg.hide.filter(safeSelector);
  for (const k of ['adVideo', 'skip', 'nag', 'nagBackdrop']) if (!safeSelector(cfg[k])) cfg[k] = base[k];
  return cfg;
}

// ---- Element hiding from the filter lists (see build/build.mjs): blocked image ads leave empty
// boxes and placeholders, and these rules hide them. Injected per frame as a user stylesheet.
// Per-site rules and the always-on generic selectors are injected at navigation; plain .class/#id generic
// rules only once cosmetic.js sees that name on the page.
// shortcut: compound/attribute generic selectors (~700) go into every page; the JSON is re-read each time the worker wakes.
const loadJson = (f) => fetch(chrome.runtime.getURL(`cosmetic/${f}.json`)).then((r) => r.json());
// One rule per selector: the browser drops a rule it can't parse without touching the others, and
// plain class/id selectors stay on its fast lookup path (a big :is() list would not).
const hideCss = (sels) => sels.map((s) => `${s}{display:none!important}`).join('');
let cosmetic;
// `generic` holds only the always-on selectors; plain .class/#id rules live in `names` and are applied
// when cosmetic.js reports a matching name (see hideNames below).
const getCosmetic = () => (cosmetic ??= Promise.all(['generic', 'specific', 'unhide', 'nogeneric', 'names'].map(loadJson)).then(
  ([generic, specific, unhide, nogeneric, names]) => ({
    generic, specific, unhide, nogeneric, genericCss: hideCss(generic), names: { c: new Set(names.c), i: new Set(names.i) },
  }),
).catch((e) => { cosmetic = undefined; throw e; })); // a failed load must not be cached until the worker dies
const parents = (host) => { const p = host.split('.'); return p.length < 2 ? [host] : p.slice(0, -1).map((_, i) => p.slice(i).join('.')); }; // a.b.com -> a.b.com, b.com; localhost -> localhost

chrome.webNavigation.onCommitted.addListener(async ({ tabId, documentId, url }) => {
  if (!/^https?:/.test(url)) return;
  const { generic, specific, unhide, nogeneric, genericCss } = await getCosmetic();
  const hosts = parents(new URL(url).hostname);
  if (hosts.some((h) => nogeneric.elemhide.includes(h))) return; // site opted out of all hiding ($elemhide)
  const off = new Set(hosts.flatMap((h) => unhide[h] ?? []));
  const noOwn = hosts.some((h) => nogeneric.specifichide?.includes(h)); // $specifichide: generic rules only
  const own = noOwn ? [] : hosts.flatMap((h) => specific[h] ?? []).filter((s) => !off.has(s));
  const noGeneric = hosts.some((h) => nogeneric.generichide.includes(h)); // $generichide: site rules only
  const css = (noGeneric ? '' : off.size ? hideCss(generic.filter((s) => !off.has(s))) : genericCss) + hideCss(own);
  // documentId, not frameId: the lists load slowly on a cold worker, and if the frame navigated meanwhile this CSS must not land in the new page.
  if (css) chrome.scripting.insertCSS({ target: { tabId, documentIds: [documentId] }, origin: 'USER', css }).catch(() => {}); // restricted pages refuse
});

// cosmetic.js reports the class/id names a frame uses; hide the ad selectors that match them.
async function hideNames({ c, i }, sender) {
  if (!sender.tab || !/^https?:/.test(sender.url ?? '')) return;
  const { unhide, nogeneric, names } = await getCosmetic();
  const hosts = parents(new URL(sender.url).hostname);
  if (hosts.some((h) => nogeneric.elemhide.includes(h) || nogeneric.generichide.includes(h))) return;
  const off = new Set(hosts.flatMap((h) => unhide[h] ?? []));
  const sels = [
    ...(Array.isArray(c) ? c : []).filter((n) => names.c.has(n)).map((n) => `.${n}`),
    ...(Array.isArray(i) ? i : []).filter((n) => names.i.has(n)).map((n) => `#${n}`),
  ].filter((s) => !off.has(s));
  if (!sels.length) return;
  // documentIds, not frameIds: if the frame navigated meanwhile, the CSS must not land in the new page.
  await chrome.scripting.insertCSS({ target: { tabId: sender.tab.id, documentIds: [sender.documentId] }, origin: 'USER', css: hideCss(sels) });
}

const start = () => { chrome.alarms.create('refresh', { periodInMinutes: 1440 }); refresh(); };
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(refresh);

// The content script asks for config; the hiding CSS is injected here as a user stylesheet,
// so no <style> element appears in the page.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // The reply says whether the hiding was applied; on false cosmetic.js forgets the names so they can be reported again.
  if (msg?.names) { hideNames(msg.names, sender).then(() => reply(true), () => reply(false)); return true; }
  if (msg !== 'config') return;
  config().then(async (cfg) => {
    await chrome.scripting.insertCSS({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId] },
      origin: 'USER',
      css: hideCss(cfg.hide),
    }).catch(() => {}); // a refused frame must not stop the skipper from getting its config
    reply(cfg);
  });
  return true;
});
