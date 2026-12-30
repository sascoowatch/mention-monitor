// Runs in every frame (isolated world, touches nothing the page can see). It reports which class and id names
// the page uses; the background worker answers by hiding only the ad selectors that match those names.
const seen = new Set();
const MAX_SEEN = 50000; // shortcut: pages minting endless generated ids stop being tracked past this, raise if real ads get missed
let found = { c: [], i: [] }, timer;

const note = (kind, name) => {
  const key = kind + name;
  if (name && seen.size < MAX_SEEN && !seen.has(key)) { seen.add(key); found[kind].push(name); }
};
const look = (el) => {
  note('i', el.id);
  for (const c of el.classList) note('c', c);
};
const scan = (node) => {
  if (node.nodeType !== 1) return;
  look(node);
  for (const el of node.querySelectorAll('[class],[id]')) look(el);
};
const flush = () => {
  timer = 0;
  if (!found.c.length && !found.i.length) return;
  const names = found;
  found = { c: [], i: [] };
  // A rejected send, or a worker that could not apply the hiding, forgets the names so a later change can report them again.
  const forget = () => { names.c.forEach((n) => seen.delete('c' + n)); names.i.forEach((n) => seen.delete('i' + n)); };
  try { chrome.runtime.sendMessage({ names }).then((applied) => applied === false && forget()).catch(forget); } catch {} // extension reloaded: this script is orphaned
};
const later = () => { timer ||= setTimeout(flush, 50); }; // batch bursts of DOM changes into one message

new MutationObserver((records) => {
  for (const r of records) r.type === 'attributes' ? look(r.target) : r.addedNodes.forEach(scan);
  later();
}).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id'] });

scan(document.documentElement);
later();
