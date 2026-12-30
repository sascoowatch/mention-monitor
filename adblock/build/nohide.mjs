// Sites that opt out of element hiding, read from exception lines such as
//   @@||site.com^$generichide      @@*$ghide,domain=a.com|b.com      (also $elemhide/$ehide, $specifichide/$shide)
// shortcut: path-scoped, entity (gmx.*) and `||host*^` patterns are skipped; upgrade if such sites misbehave.
export const usable = (d) => !d.includes('*') && !d.includes('/');

const KINDS = { generichide: ['generichide', 'ghide'], elemhide: ['elemhide', 'ehide'], specifichide: ['specifichide', 'shide'] };

export function parseNoHide(lines) {
  const out = { generichide: new Set(), elemhide: new Set(), specifichide: new Set() };
  for (const line of lines) {
    const m = /^@@(?:\|\|([a-z0-9.-]+)\^?|\*)?\$(\S+)$/i.exec(line);
    if (!m) continue;
    const opts = m[2].split(',');
    const kinds = Object.keys(KINDS).filter((k) => opts.some((o) => KINDS[k].includes(o)));
    const dom = opts.find((o) => o.startsWith('domain='));
    if (!kinds.length || opts.includes('badfilter') || (m[1] && dom)) continue; // $badfilter cancels an exception rather than making one
    const hosts = m[1] ? [m[1]] : (dom ?? '').slice(7).split('|').filter((d) => d && !d.startsWith('~') && usable(d));
    for (const k of kinds) hosts.forEach((h) => out[k].add(h));
  }
  return out;
}
