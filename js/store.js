// ---------------------------------------------------------------------------
// Data, local cache and sync.
//
// Each session lives in its own MantleDB namespace (NS_PREFIX + name), in
// one entry: { v: 2, cats: { <id>: Category } }. Opening the app is a single
// GET; saves PATCH only the categories (and field groups) that changed —
// MantleDB merges nested objects (RFC 7396), and `null` deletes a category.
//
// Category: {
//   name, emoji, every, unit ("h" | "d" | "w"), order,  ← settings
//   metaSetAt,                                           ← when settings changed
//   last,                                                ← last time it was done
//   lastSetAt,                                           ← when `last` changed
// }
// When phones disagree, the later edit (by *SetAt) wins, separately for the
// settings and for `last`. Everything is saved to localStorage first, so it
// works offline and is sent when the connection is back.
// ---------------------------------------------------------------------------
const MANTLE_BASE = "https://mantledb.sh/v2";
const NS_PREFIX = "baby-feeding-"; // internal; keep stable so sessions survive rebrands
const ENTRY = "state";
const LEGACY_ID = "feeding";        // id given to data from the feeding-only version

export const UNITS = ["h", "d", "w"];
const META = ["name", "emoji", "every", "unit", "order", "metaSetAt"];
const LAST = ["last", "lastSetAt"];

let session = null;
let cats = {};      // id → Category
let dirty = {};     // id → { created?, meta?, last?, del? }  (not yet on the server)
let saving = false;
let saveAgain = false;
let saveCount = 0;  // completed saves; lets load() spot replies that predate one
let onChange = () => {};
let onStatus = () => {};

export const isDirty = () => Object.keys(dirty).length > 0;
export const getSession = () => session;

export function setHandlers(handlers) {
  onChange = handlers.onChange || onChange;
  onStatus = handlers.onStatus || onStatus;
}

// Categories in display order.
export function list() {
  return Object.entries(cats)
    .filter(([id]) => !dirty[id]?.del)
    .map(([id, c]) => ({ id, ...c }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

// ---------- Validation ----------
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function cleanCat(c) {
  if (!c || typeof c !== "object" || typeof c.name !== "string" || !c.name) return null;
  const every = Math.min(99, Math.max(1, Math.round(Number(c.every)) || 1));
  return {
    name: c.name.slice(0, 40),
    emoji: typeof c.emoji === "string" ? c.emoji.slice(0, 8) : "",
    every,
    unit: UNITS.includes(c.unit) ? c.unit : "h",
    order: num(c.order) ?? 0,
    metaSetAt: num(c.metaSetAt) ?? 0,
    last: num(c.last),
    lastSetAt: num(c.lastSetAt) ?? num(c.last) ?? 0,
  };
}

// The feeding-only version stored { lastFed, fedSetAt, interval }.
function fromLegacy(data) {
  if (!data || typeof data !== "object" || data.cats) return null;
  if (num(data.lastFed) === null && num(data.interval) === null) return null;
  return {
    [LEGACY_ID]: cleanCat({
      name: "رضاعة", emoji: "🍼", every: data.interval ?? 3, unit: "h", order: 0,
      metaSetAt: 0, last: data.lastFed, lastSetAt: data.fedSetAt ?? data.lastFed,
    }),
  };
}

// ---------- Local cache ----------
const lsKey = (s) => `v2:${s}`;

function readLocal(s) {
  try {
    const v = JSON.parse(localStorage.getItem(lsKey(s)));
    if (v && typeof v === "object") {
      const out = {};
      for (const [id, c] of Object.entries(v.cats || {})) {
        const cc = cleanCat(c);
        if (cc) out[id] = cc;
      }
      return { cats: out, dirty: v.dirty && typeof v.dirty === "object" ? v.dirty : {} };
    }
    // Cache from the feeding-only version
    const old = JSON.parse(localStorage.getItem(`state:${s}`));
    const legacy = fromLegacy(old);
    if (legacy) {
      return { cats: legacy, dirty: old.dirty?.lastFed ? { [LEGACY_ID]: { last: true } } : {} };
    }
  } catch (e) {}
  return { cats: {}, dirty: {} };
}

function writeLocal() {
  try { localStorage.setItem(lsKey(session), JSON.stringify({ cats, dirty })); } catch (e) {}
}

// ---------- Session ----------
export function useSession(s) {
  session = s;
  ({ cats, dirty } = readLocal(s));
  onChange();
  return load();
}

const entryUrl = () =>
  `${MANTLE_BASE}/${encodeURIComponent(NS_PREFIX + session)}/${ENTRY}`;

// ---------- Load ----------
export async function load() {
  const s = session;
  const savesAtStart = saveCount;
  onStatus("loading");
  let migrate = false;
  try {
    const res = await fetch(entryUrl(), { cache: "no-store" });
    if (s !== session) return;
    if (res.status === 404) {
      // Nothing on the server yet: anything here gets written in full.
      for (const id of Object.keys(cats)) dirty[id] = { ...dirty[id], created: true };
    } else {
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      if (s !== session) return;
      // A save finished while this request was out: the reply may be older
      // than what the server holds now, so ask again.
      if (saveCount !== savesAtStart) return load();
      let remote = data.cats;
      const legacy = fromLegacy(data);
      if (legacy) { remote = legacy; migrate = true; }
      merge(remote || {});
    }
    writeLocal();
    onStatus("synced");
  } catch (e) {
    if (s !== session) return;
    onStatus("offline");
  }
  onChange();
  if (migrate) await save({ full: true });
  else if (isDirty()) save();
}

function merge(remote) {
  const ids = new Set([...Object.keys(remote), ...Object.keys(cats)]);
  for (const id of ids) {
    const d = dirty[id] || {};
    if (d.del) continue; // deleted here; the delete is still to be sent
    const r = cleanCat(remote[id]);
    const l = cats[id];
    if (!r) {
      if (remote[id] && !d.created) {
        // A half-written category (an edit that raced a delete): finish the delete.
        delete cats[id];
        dirty[id] = { del: true };
      } else if (l && !d.created) {
        // Deleted on another phone.
        delete cats[id];
        delete dirty[id];
      }
      continue;
    }
    if (!l) { cats[id] = r; delete dirty[id]; continue; }
    delete d.created; // it exists on the server now
    if (r.metaSetAt > l.metaSetAt || (r.metaSetAt === l.metaSetAt && !d.meta)) {
      for (const k of META) l[k] = r[k];
      delete d.meta;
    }
    if (r.lastSetAt > l.lastSetAt || (r.lastSetAt === l.lastSetAt && !d.last)) {
      for (const k of LAST) l[k] = r[k];
      delete d.last;
    }
    if (Object.keys(d).length) dirty[id] = d; else delete dirty[id];
  }
}

// ---------- Save ----------
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

export async function save({ full = false } = {}) {
  if (saving) { saveAgain = true; return; }
  if (!isDirty() && !full) return;
  saving = true;
  const s = session;
  const sent = {}; // id → what was sent (null = delete)
  for (const [id, d] of Object.entries(dirty)) {
    if (d.del) { sent[id] = null; continue; }
    const c = cats[id];
    if (!c) continue;
    sent[id] = d.created ? { ...c }
      : { ...(d.meta ? pick(c, META) : {}), ...(d.last ? pick(c, LAST) : {}) };
  }
  onStatus("saving");
  try {
    let res = full ? { status: 404 } : await fetch(entryUrl(), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cats: sent }),
    });
    if (res.status === 404) {
      // No entry yet (PATCH can't create one), or replacing the old format.
      const all = {};
      for (const [id, c] of Object.entries(cats)) if (!dirty[id]?.del) all[id] = c;
      res = await fetch(entryUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ v: 2, cats: all }),
      });
      for (const [id, c] of Object.entries(all)) sent[id] = { ...c };
    }
    if (!res.ok) throw new Error(res.status);
    saveCount++;
    if (s === session) {
      // Clear only what hasn't changed again since this request left.
      for (const [id, v] of Object.entries(sent)) {
        const d = dirty[id];
        if (!d) continue;
        if (v === null) { delete dirty[id]; delete cats[id]; continue; }
        const c = cats[id];
        delete d.created;
        if (c && c.metaSetAt === v.metaSetAt) delete d.meta;
        if (c && c.lastSetAt === v.lastSetAt) delete d.last;
        if (!Object.keys(d).length) delete dirty[id];
      }
      writeLocal();
      onStatus(isDirty() ? "saving" : "saved");
    }
  } catch (e) {
    if (s === session) onStatus("offline");
    saveAgain = false; // retry later (back online / app reopened), not in a loop
  } finally {
    saving = false;
  }
  if (saveAgain && s === session) { saveAgain = false; save(); }
}

// ---------- Edits ----------
function touch(id, group) {
  dirty[id] = { ...dirty[id], [group]: true };
  writeLocal();
  onChange();
  save();
}

export function setLast(id, ms) {
  const c = cats[id];
  if (!c) return;
  c.last = ms;
  c.lastSetAt = Date.now();
  touch(id, "last");
}

function newId() {
  const a = "abcdefghijkmnpqrstuvwxyz23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => a[b % a.length]).join("");
}

export function add({ name, emoji, every, unit }) {
  const id = newId();
  const orders = list().map((c) => c.order);
  cats[id] = cleanCat({
    name, emoji, every, unit,
    order: orders.length ? Math.max(...orders) + 1 : 0,
    metaSetAt: Date.now(), last: null, lastSetAt: 0,
  });
  touch(id, "created");
  return id;
}

export function update(id, { name, emoji, every, unit }) {
  const c = cats[id];
  if (!c) return;
  Object.assign(c, cleanCat({ ...c, name, emoji, every, unit }), { metaSetAt: Date.now() });
  touch(id, "meta");
}

export function remove(id) {
  if (!cats[id]) return;
  if (dirty[id]?.created) { // never reached the server
    delete cats[id];
    delete dirty[id];
    writeLocal();
    onChange();
    return;
  }
  dirty[id] = { del: true };
  touch(id, "del");
}

// Swap a category with its neighbour (dir = -1 up, +1 down).
export function move(id, dir) {
  const items = list();
  const i = items.findIndex((c) => c.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return;
  const a = cats[items[i].id], b = cats[items[j].id];
  const now = Date.now();
  // Renumber everything so equal or missing orders can't block a move.
  items.forEach((c, k) => { cats[c.id].order = k; });
  [a.order, b.order] = [b.order, a.order];
  for (const c of items) {
    cats[c.id].metaSetAt = now;
    dirty[c.id] = { ...dirty[c.id], meta: true };
  }
  writeLocal();
  onChange();
  save();
}
