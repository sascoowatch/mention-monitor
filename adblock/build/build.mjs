// Usage: node build.mjs [--fetch]
// Converts the filter lists in build/lists into Chrome declarativeNetRequest rulesets in ../rulesets
// and lists them in ../manifest.json. --fetch re-downloads the lists first.
// Licence note: the converter and the lists are GPL-3.0 (EasyList: GPL-3.0 or CC BY-SA).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { FilterConverter, Filter } from '@adguard/dnr-converter';
import { parseNoHide } from './nohide.mjs';
import { parseCosmetic } from './cosmetic-parse.mjs';

const LISTS = {
  easylist: 'https://easylist.to/easylist/easylist.txt',
  easyprivacy: 'https://easylist.to/easylist/easyprivacy.txt',
  'ubo-filters': 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt',
  'ubo-privacy': 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt',
};
const here = (p) => new URL(p, import.meta.url);

await mkdir(here('lists/'), { recursive: true });
await mkdir(here('../rulesets/'), { recursive: true });

// Lists pull in more files with `!#include` and gate parts with `!#if flag`. Inline the includes and drop
// blocks that don't apply to desktop Chrome. shortcut: only these flags are evaluated; any other flag
// counts as true, and compound conditions (a && b) are not parsed.
const OFF = new Set(['env_mobile', 'env_firefox', 'env_safari', 'cap_html_filtering']);
async function preprocess(text, baseUrl, depth = 0) {
  const out = [], active = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    let m = /^!#if\s+(!?)(\w+)$/.exec(t);
    if (m) { active.push(m[1] ? OFF.has(m[2]) : !OFF.has(m[2])); continue; }
    if (t === '!#endif') { active.pop(); continue; }
    if (active.includes(false)) continue;
    m = /^!#include\s+(\S+)$/.exec(t);
    if (!m) { out.push(line); continue; }
    if (depth >= 3) continue;
    const url = new URL(m[1], baseUrl);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    out.push(await preprocess(await res.text(), url, depth + 1));
  }
  return out.join('\n');
}

if (process.argv.includes('--fetch')) {
  for (const [name, url] of Object.entries(LISTS)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`); // never overwrite a good list with an error page
    await writeFile(here(`lists/${name}.txt`), await preprocess(await res.text(), url));
  }
}

const manifest = JSON.parse(await readFile(here('../manifest.json'), 'utf8'));
const resources = manifest.declarative_net_request.rule_resources.filter((r) => r.id === 'ads');
const converter = new FilterConverter();
let id = 1;
const texts = [];

for (const name of Object.keys(LISTS)) {
  const text = await readFile(here(`lists/${name}.txt`), 'utf8');
  texts.push(text);
  const [{ ruleset, errors, limitations }] = await converter.convert([new Filter(id++, text)]);
  const rules = ruleset.getDeclarativeRules();
  await writeFile(here(`../rulesets/${name}.json`), JSON.stringify(rules));
  // Lists are large, so default-off ones would still count toward Chrome's static-rule pool.
  resources.push({ id: name, enabled: true, path: `rulesets/${name}.json` });
  console.log(`${name}: ${rules.length} rules (${ruleset.getRegexpRulesCount()} regex), ${errors.length} unconvertible, ${limitations.length} limitations`);
}

const lines = texts.join('\n').split('\n');
const { generic, genericOff, specific, unhide } = parseCosmetic(lines);
const noHide = parseNoHide(lines);
const plain = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, [...v]]));
await mkdir(here('../cosmetic/'), { recursive: true });
// Plain `.class` / `#id` rules are looked up by name once the page reports which names it uses (names.json);
// everything else (attribute and compound selectors) has no cheap lookup and stays always-on (generic.json).
const kept = [...generic].filter((s) => !genericOff.has(s));
const byName = /^[.#][\w-]+$/;
const names = { c: kept.filter((s) => s[0] === '.' && byName.test(s)).map((s) => s.slice(1)), i: kept.filter((s) => s[0] === '#' && byName.test(s)).map((s) => s.slice(1)) };
const always = kept.filter((s) => !byName.test(s));
await writeFile(here('../cosmetic/generic.json'), JSON.stringify(always));
await writeFile(here('../cosmetic/names.json'), JSON.stringify(names));
await writeFile(here('../cosmetic/specific.json'), JSON.stringify(plain(specific)));
await writeFile(here('../cosmetic/unhide.json'), JSON.stringify(plain(unhide)));
await writeFile(here('../cosmetic/nogeneric.json'), JSON.stringify({ generichide: [...noHide.generichide], elemhide: [...noHide.elemhide], specifichide: [...noHide.specifichide] }));
console.log(`cosmetic: ${kept.length} generic selectors (${names.c.length} class + ${names.i.length} id looked up by name, ${always.length} always-on), ${Object.keys(specific).length} sites with own rules, ${Object.keys(unhide).length} sites with exceptions, ${noHide.generichide.size} generichide + ${noHide.elemhide.size} elemhide + ${noHide.specifichide.size} specifichide sites`);

manifest.declarative_net_request.rule_resources = resources;
await writeFile(here('../manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
