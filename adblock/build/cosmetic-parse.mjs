// ---- Cosmetic (element-hiding) rules: `##sel` generic, `a.com##sel` per site, `a.com#@#sel` exceptions.
// Only plain CSS selectors are kept; procedural ones (:has-text, :xpath, ...) and scriptlets cannot be CSS.
import { usable } from './nohide.mjs';

const UNSUPPORTED = /:(-abp-|-ext-|has-text|contains|xpath|matches-|min-text-length|upward|nth-ancestor|others|remove|style|watch-attr|if|if-not)\b/;
export function validSelector(s) {
  if (s.length > 500 || UNSUPPORTED.test(s) || /[{};<\n\r\f]/.test(s) || s.startsWith('+js') || s.startsWith('^')) return false;
  // One unbalanced bracket or quote would swallow the rules after it, so check each selector alone.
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

// shortcut: entity (google.*) and regex domains are skipped (see usable in nohide.mjs)
export function parseCosmetic(lines) {
  const generic = new Set(), genericOff = new Set(), specific = {}, unhide = {};
  const add = (map, host, sel) => (map[host] ??= new Set()).add(sel);
  for (const line of lines) {
    const m = /^([^#\s]*)(##|#@#)(.+)$/.exec(line);
    if (!m || !validSelector(m[3])) continue;
    const [, domains, kind, sel] = m;
    const all = domains ? domains.split(',') : [];
    const pos = all.filter((d) => !d.startsWith('~'));
    const neg = all.filter((d) => d.startsWith('~')).map((d) => d.slice(1)).filter(usable);
    const posOk = pos.filter(usable);
    if (pos.length && !posOk.length) continue;
    if (kind === '##') {
      if (!pos.length) generic.add(sel); else posOk.forEach((h) => add(specific, h, sel));
      neg.forEach((h) => add(unhide, h, sel)); // `~a.com##x` = hide everywhere except a.com
    } else if (!all.length) genericOff.add(sel);
    else posOk.forEach((h) => add(unhide, h, sel));
  }
  return { generic, genericOff, specific, unhide };
}
