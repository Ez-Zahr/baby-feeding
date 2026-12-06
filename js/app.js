import * as store from "./store.js";
import {
  UNIT_MS, formatWhen, formatDate, formatDuration, formatEvery, toLocalInput,
} from "./format.js";

const SOON_MIN_MS = 15 * 60000;

const EMOJIS = ["🍼", "💊", "☀️", "💧", "🧷", "🛁", "😴", "🩺", "🌡️", "⭐"];

const $ = (id) => document.getElementById(id);
const el = {
  sync: $("sync"), refresh: $("refresh"), list: $("list"), empty: $("empty"),
  addBtn: $("addBtn"), emptyAdd: $("emptyAdd"),
  sessionBtn: $("sessionBtn"), sessionDialog: $("sessionDialog"),
  sessionForm: $("sessionForm"), sessionInput: $("sessionInput"),
  sessionError: $("sessionError"), generate: $("generate"),
  share: $("share"), cancelSession: $("cancelSession"),
  catDialog: $("catDialog"), catForm: $("catForm"), catTitle: $("catTitle"),
  emojiInput: $("emojiInput"), emojiChoices: $("emojiChoices"),
  nameInput: $("nameInput"), everyInput: $("everyInput"), unitInput: $("unitInput"),
  catError: $("catError"), catEditOnly: $("catEditOnly"), moveUp: $("moveUp"),
  moveDown: $("moveDown"), deleteCat: $("deleteCat"), cancelCat: $("cancelCat"),
  timeDialog: $("timeDialog"), timeForm: $("timeForm"), timeTitle: $("timeTitle"),
  timeInput: $("timeInput"), timeError: $("timeError"), cancelTime: $("cancelTime"),
};

// ---------- Category cards ----------
const cards = new Map(); // id → card element
let tickTimer = null;

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function makeCard(id) {
  const card = h("article", "cat");
  card.dataset.id = id;
  // Icon + name: tapping it opens the edit dialog.
  const head = h("button", "cat-head");
  head.type = "button";
  head.addEventListener("click", () => openCatDialog(id));
  const icon = h("span", "cat-icon");
  icon.setAttribute("aria-hidden", "true");
  const title = h("span", "cat-title");
  const nameRow = h("span", "cat-name-row");
  const name = h("span", "cat-name");
  const more = h("span", "cat-more", "⋯");
  more.setAttribute("aria-hidden", "true");
  nameRow.append(name, more);
  const every = h("span", "cat-every");
  title.append(nameRow, every);
  head.append(icon, title);
  const lines = h("div", "cat-lines");
  const last = h("p", "cat-line cat-last");
  const next = h("p", "cat-line cat-next");
  lines.append(last, next);
  const actions = h("div", "cat-actions");
  // RTL: the first button sits on the right, the second on the left.
  const done = h("button", "cat-done", "✓ الآن");
  done.type = "button";
  done.addEventListener("click", () => doneNow(id));
  const time = h("button", "cat-time", "🕒");
  time.type = "button";
  time.setAttribute("aria-label", "تسجيل بوقت آخر");
  time.addEventListener("click", () => openTimeDialog(id));
  actions.append(done, time);
  card.append(head, actions, lines);
  card._el = { head, icon, name, every, last, next, done };
  return card;
}

function updateCard(card, c, now) {
  const e = card._el;
  e.icon.textContent = c.emoji || c.name.slice(0, 1);
  e.name.textContent = c.name;
  e.every.textContent = formatEvery(c.every, c.unit);
  e.done.setAttribute("aria-label", `تسجيل ${c.name} الآن`);
  e.head.setAttribute("aria-label", `تعديل ${c.name}`);

  if (!c.last) {
    card.dataset.state = "none";
    e.last.textContent = "لم يُسجَّل بعد";
    e.next.textContent = "";
    e.next.hidden = true;
    return;
  }
  e.next.hidden = false;
  const since = now - c.last;
  const period = c.every * UNIT_MS[c.unit];
  const next = c.last + period;
  const left = next - now;
  e.last.textContent = `آخر مرة ${formatWhen(c.last, now)} · ` +
    (since < 60000 ? "الآن" : `منذ ${formatDuration(since)}`);
  if (left <= 0) {
    card.dataset.state = "late";
    e.next.textContent = `التالي ${formatWhen(next, now)} · متأخر ${formatDuration(left)}`;
  } else {
    card.dataset.state = left <= Math.max(SOON_MIN_MS, period * 0.1) ? "soon" : "ok";
    e.next.textContent = `التالي ${formatWhen(next, now)} · بعد ${formatDuration(left)}`;
  }
}

function render() {
  const items = store.list();
  const now = Date.now();
  const seen = new Set();
  for (const c of items) {
    let card = cards.get(c.id);
    if (!card) { card = makeCard(c.id); cards.set(c.id, card); }
    updateCard(card, c, now);
    el.list.append(card); // appending in order also reorders
    seen.add(c.id);
  }
  for (const [id, card] of cards) {
    if (!seen.has(id)) { card.remove(); cards.delete(id); }
  }
  el.empty.hidden = items.length > 0 || !store.getSession();
  el.addBtn.hidden = items.length === 0;
  scheduleTick(items, now);
}

// Times are shown in whole minutes counted from each `last`, so the screen
// only changes on those minute boundaries: sleep until the nearest one.
function scheduleTick(items, now) {
  clearTimeout(tickTimer);
  let wait = Infinity;
  for (const c of items) {
    if (c.last) wait = Math.min(wait, 60000 - ((now - c.last) % 60000));
  }
  if (wait !== Infinity) tickTimer = setTimeout(render, wait + 50);
}

// ---------- Sync status ----------
const STATUS = {
  loading: ["جارٍ التحميل…"], synced: ["تمت المزامنة"], saving: ["جارٍ الحفظ…"],
  saved: ["تم الحفظ"],
};
function showStatus(s) {
  const [text, isError] = s === "offline"
    ? [store.isDirty() ? "غير متصل · محفوظ على الجهاز" : "غير متصل", true]
    : STATUS[s] || [""];
  el.sync.textContent = text;
  el.sync.classList.toggle("error", !!isError);
}

store.setHandlers({ onChange: render, onStatus: showStatus });

// ---------- Actions ----------
function doneNow(id) {
  const c = store.list().find((x) => x.id === id);
  if (!c) return;
  // Guard against accidental double taps
  const since = Date.now() - (c.last || 0);
  if (c.last && since < (c.every * UNIT_MS[c.unit]) / 2 &&
      !confirm(`سُجّل «${c.name}» ${since < 60000 ? "قبل لحظات" : `قبل ${formatDuration(since)}`}. هل تريد تسجيل مرة جديدة؟`)) {
    return;
  }
  store.setLast(id, Date.now());
}

// ---------- Time dialog ----------
let timeFor = null;

function openTimeDialog(id) {
  const c = store.list().find((x) => x.id === id);
  if (!c) return;
  timeFor = id;
  const now = Date.now();
  el.timeTitle.textContent = `وقت «${c.name}»`;
  el.timeInput.value = toLocalInput(now);
  el.timeInput.max = toLocalInput(now);
  el.timeError.textContent = "";
  el.timeDialog.showModal();
}

el.cancelTime.addEventListener("click", () => el.timeDialog.close());
el.timeForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const c = store.list().find((x) => x.id === timeFor);
  if (!c) { el.timeDialog.close(); return; }
  const ms = new Date(el.timeInput.value).getTime(); // parsed as local time
  if (!el.timeInput.value || Number.isNaN(ms)) {
    el.timeError.textContent = "اختر التاريخ والوقت.";
    return;
  }
  if (ms > Date.now() + 60000) {
    el.timeError.textContent = "لا يمكن اختيار وقت في المستقبل.";
    return;
  }
  if (c.last && ms < c.last &&
      !confirm(`آخر مرة مسجّلة أحدث (${formatDate(c.last)}). هل تريد استبدالها بهذا الوقت؟`)) {
    return;
  }
  el.timeDialog.close();
  store.setLast(c.id, ms);
});

// ---------- Category dialog (add / edit) ----------
let editing = null; // id, or null when adding

function fillCatForm({ emoji = "", name = "", every = 1, unit = "h" }) {
  el.emojiInput.value = emoji;
  el.nameInput.value = name;
  el.everyInput.value = every;
  el.unitInput.value = unit;
}

function openCatDialog(id = null) {
  editing = id;
  const c = id && store.list().find((x) => x.id === id);
  el.catTitle.textContent = c ? "تعديل" : "إضافة متابعة";
  el.catEditOnly.hidden = !c;
  el.catError.textContent = "";
  fillCatForm(c || {});
  if (c) {
    const items = store.list();
    const i = items.findIndex((x) => x.id === id);
    el.moveUp.disabled = i <= 0;
    el.moveDown.disabled = i >= items.length - 1;
  }
  el.catDialog.showModal();
}

for (const emoji of EMOJIS) {
  const b = h("button", "chip emoji-chip", emoji);
  b.type = "button";
  b.addEventListener("click", () => { el.emojiInput.value = emoji; });
  el.emojiChoices.append(b);
}

el.addBtn.addEventListener("click", () => openCatDialog());
el.emptyAdd.addEventListener("click", () => openCatDialog());
el.cancelCat.addEventListener("click", () => el.catDialog.close());
el.catForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = el.nameInput.value.trim().replace(/\s+/g, " ");
  const every = Math.round(Number(el.everyInput.value));
  if (!name) { el.catError.textContent = "اكتب اسمًا."; return; }
  if (!(every >= 1 && every <= 99)) { el.catError.textContent = "التكرار من 1 إلى 99."; return; }
  const data = { name, emoji: el.emojiInput.value.trim(), every, unit: el.unitInput.value };
  el.catDialog.close();
  if (editing) store.update(editing, data); else store.add(data);
});
el.moveUp.addEventListener("click", () => { store.move(editing, -1); el.catDialog.close(); });
el.moveDown.addEventListener("click", () => { store.move(editing, 1); el.catDialog.close(); });
el.deleteCat.addEventListener("click", () => {
  const c = store.list().find((x) => x.id === editing);
  if (c && confirm(`حذف «${c.name}»؟ سيُحذف من كل الأجهزة.`)) {
    el.catDialog.close();
    store.remove(editing);
  }
});

// ---------- Session ----------
// Letters (any script), digits and dashes; spaces become dashes.
function normalizeSession(v) {
  return String(v || "").trim().toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}

function generateSession() {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"; // no look-alikes
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const s = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

function shareLink() {
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  u.searchParams.set("s", store.getSession());
  return u.toString();
}

function openSessionDialog(first = false) {
  el.sessionInput.value = store.getSession() || "";
  el.sessionError.textContent = "";
  el.cancelSession.hidden = first;
  el.share.hidden = first || !store.getSession();
  el.sessionDialog.dataset.first = first ? "1" : "";
  el.sessionDialog.showModal();
}

function useSession(s) {
  try { localStorage.setItem("session", s); } catch (e) {}
  el.sessionBtn.textContent = s;
  store.useSession(s);
}

el.sessionBtn.addEventListener("click", () => openSessionDialog(false));
el.generate.addEventListener("click", () => {
  el.sessionInput.value = generateSession();
  el.sessionError.textContent = "";
});
el.cancelSession.addEventListener("click", () => el.sessionDialog.close());
// The first-run dialog can't be dismissed without choosing a session.
el.sessionDialog.addEventListener("cancel", (e) => {
  if (el.sessionDialog.dataset.first) e.preventDefault();
});
el.sessionForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const s = normalizeSession(el.sessionInput.value);
  if (s.length < 4) {
    el.sessionError.textContent = "الاسم قصير جدًا (4 أحرف على الأقل).";
    return;
  }
  el.sessionDialog.close();
  if (s !== store.getSession()) useSession(s);
});
el.share.addEventListener("click", async () => {
  const url = shareLink();
  try {
    if (navigator.share) {
      await navigator.share({ title: document.title, url });
    } else {
      await navigator.clipboard.writeText(url);
      el.sessionError.textContent = "تم نسخ الرابط.";
    }
  } catch (e) {}
});

// ---------- Lifecycle ----------
el.refresh.addEventListener("click", () => store.load());
// Reload when the app comes back on screen; other phones may have saved.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && store.getSession()) store.load();
});
// Send changes that were saved on this phone while offline.
window.addEventListener("online", () => {
  if (store.getSession() && store.isDirty()) store.save();
});

(function start() {
  // A shared link (?s=name) joins that session, then is removed from the URL.
  const params = new URLSearchParams(location.search);
  const fromLink = normalizeSession(params.get("s"));
  if (params.has("s")) history.replaceState(null, "", location.pathname);

  let stored = null;
  try { stored = localStorage.getItem("session"); } catch (e) {}

  if (fromLink.length >= 4) useSession(fromLink);
  else if (stored) useSession(stored);
  else { render(); openSessionDialog(true); }
})();

// ---------- Service worker: caches the app's own files for offline use ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(() => {});
}
