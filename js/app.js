// ---------------------------------------------------------------------------
// Storage: each tracking session lives in its own MantleDB namespace,
// NS_PREFIX + <session name>. The session name is chosen (or generated) on
// first launch and kept in localStorage; phones that use the same name share
// the same data. Anyone who knows a name can read and edit its data, so
// generated names are long and random.
// ---------------------------------------------------------------------------
const MANTLE_BASE = "https://mantledb.sh/v2";
const NS_PREFIX = "baby-feeding-"; // internal, keep stable across rebrands
const ENTRY = "state";

const DEFAULT_INTERVAL = 3; // hours
const MIN_INTERVAL = 1;
const MAX_INTERVAL = 12;
const SOON_MS = 15 * 60000; // highlight when next feeding is within 15 min
const SAVE_DEBOUNCE_MS = 800;

const LS_SESSION = "session";
const lsStateKey = (s) => `state:${s}`;

const MONTHS = ["يناير","فبراير","مارس","أبريل","مايو","يونيو",
  "يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];

// State: { lastFed: <ms | null>, fedSetAt: <ms | null>, interval: <hours>,
//          dirty: { lastFed?, interval? } }
// `fedSetAt` is when lastFed was last edited (differs from lastFed when a
// past time is entered); when phones disagree, the later edit wins.
// `dirty` marks fields changed on this phone and not yet saved to the server.
let session = null;
let state = null;
let editSeq = 0;        // bumps on every local edit; lets load() spot stale replies
let saving = false;
let saveAgain = false;
let saveTimer = null;
let tickTimer = null;

const $ = (id) => document.getElementById(id);
const el = {
  sync: $("sync"), lastFed: $("lastFed"), lastFedAgo: $("lastFedAgo"),
  nextCard: $("nextCard"), nextFeed: $("nextFeed"), countdown: $("countdown"),
  interval: $("interval"), intervalUnit: $("intervalUnit"), minus: $("minus"),
  plus: $("plus"), fedBtn: $("fedBtn"), refresh: $("refresh"),
  sessionBtn: $("sessionBtn"), sessionDialog: $("sessionDialog"),
  sessionForm: $("sessionForm"), sessionInput: $("sessionInput"),
  sessionError: $("sessionError"), generate: $("generate"),
  share: $("share"), cancelSession: $("cancelSession"),
  customBtn: $("customBtn"), customDialog: $("customDialog"),
  customForm: $("customForm"), customInput: $("customInput"),
  customError: $("customError"), cancelCustom: $("cancelCustom"),
};

// ---------- Formatting ----------
// "29 أكتوبر، 02:30 م"
function formatDate(ms) {
  const d = new Date(ms);
  let h = d.getHours();
  const ampm = h >= 12 ? "م" : "ص";
  h = h % 12 || 12;
  const hh = String(h).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]}، ${hh}:${mm} ${ampm}`;
}

// "2 س 05 د" / "15 د"
function formatDuration(ms) {
  const totalMin = Math.floor(Math.abs(ms) / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} د`;
  return `${h} س ${String(m).padStart(2, "0")} د`;
}

// Arabic plural for hours: 1 ساعة، 2 ساعتان، 3–10 ساعات، 11+ ساعة
function hoursWord(n) {
  if (n === 1) return "ساعة";
  if (n === 2) return "ساعتان";
  if (n >= 3 && n <= 10) return "ساعات";
  return "ساعة";
}

// ---------- Rendering ----------
function render() {
  el.interval.textContent = state.interval;
  el.intervalUnit.textContent = hoursWord(state.interval);
  el.minus.disabled = state.interval <= MIN_INTERVAL;
  el.plus.disabled = state.interval >= MAX_INTERVAL;

  if (!state.lastFed) {
    el.lastFed.textContent = "—";
    el.lastFedAgo.textContent = "لم تُسجَّل أي رضعة بعد";
    el.nextFeed.textContent = "—";
    el.countdown.innerHTML = "&nbsp;";
    el.nextCard.className = "card";
    return;
  }

  const now = Date.now();
  const since = now - state.lastFed;
  el.lastFed.textContent = formatDate(state.lastFed);
  el.lastFedAgo.textContent = since < 60000 ? "الآن" : `منذ ${formatDuration(since)}`;

  const next = state.lastFed + state.interval * 3600000;
  const left = next - now;
  el.nextFeed.textContent = formatDate(next);

  if (left <= 0) {
    el.countdown.textContent = `متأخرة بـ ${formatDuration(left)}`;
    el.nextCard.className = "card late";
  } else {
    el.countdown.textContent = `بعد ${formatDuration(left)}`;
    el.nextCard.className = left <= SOON_MS ? "card soon" : "card ok";
  }
}

// The display only shows whole minutes counted from lastFed (and the next
// feeding is a whole number of hours after it), so every visible change
// happens on a minute boundary measured from lastFed. Render, then sleep
// until the next such boundary instead of re-rendering every second.
function tick() {
  clearTimeout(tickTimer);
  render();
  if (!state.lastFed) return;
  const intoMinute = (Date.now() - state.lastFed) % 60000;
  tickTimer = setTimeout(tick, 60000 - intoMinute + 50);
}

function setSync(text, isError = false) {
  el.sync.textContent = text;
  el.sync.classList.toggle("error", isError);
}

// ---------- Local cache ----------
function readLocal(s) {
  try {
    const v = JSON.parse(localStorage.getItem(lsStateKey(s)));
    if (v && typeof v === "object") {
      const lastFed = typeof v.lastFed === "number" ? v.lastFed : null;
      return {
        lastFed,
        fedSetAt: typeof v.fedSetAt === "number" ? v.fedSetAt : lastFed,
        interval: clampInterval(v.interval ?? DEFAULT_INTERVAL),
        dirty: v.dirty && typeof v.dirty === "object" ? v.dirty : {},
      };
    }
  } catch (e) {}
  return { lastFed: null, fedSetAt: null, interval: DEFAULT_INTERVAL, dirty: {} };
}

function writeLocal() {
  try { localStorage.setItem(lsStateKey(session), JSON.stringify(state)); } catch (e) {}
}

const isDirty = () => Object.keys(state.dirty).length > 0;

// ---------- MantleDB ----------
const entryUrl = () =>
  `${MANTLE_BASE}/${encodeURIComponent(NS_PREFIX + session)}/${ENTRY}`;

async function load() {
  const s = session;
  const seqAtStart = editSeq;
  setSync("جارٍ التحميل…");
  try {
    const res = await fetch(entryUrl(), { cache: "no-store" });
    if (s !== session) return; // session switched meanwhile
    if (res.status === 404) {
      setSync(isDirty() ? "جارٍ الحفظ…" : "لا توجد بيانات بعد");
    } else {
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      if (s !== session) return;
      // The later edit wins: this keeps an unsaved local change, takes a
      // newer change from another phone, and ignores a reply that predates
      // an edit made here while the request was in flight.
      const remoteFed = typeof data.lastFed === "number" ? data.lastFed : null;
      const remoteSetAt = typeof data.fedSetAt === "number" ? data.fedSetAt : remoteFed;
      if (remoteFed && (!state.fedSetAt || remoteSetAt > state.fedSetAt ||
          (remoteSetAt === state.fedSetAt && !state.dirty.lastFed))) {
        state.lastFed = remoteFed;
        state.fedSetAt = remoteSetAt;
        delete state.dirty.lastFed;
      }
      // Keep a local interval change that is unsaved, or was made while
      // this request was in flight (the reply may predate it).
      if (!state.dirty.interval && editSeq === seqAtStart) {
        state.interval = clampInterval(data.interval ?? DEFAULT_INTERVAL);
      }
      writeLocal();
      setSync("تمت المزامنة");
    }
  } catch (e) {
    if (s !== session) return;
    setSync(isDirty() ? "غير متصل · محفوظ على الجهاز" : "غير متصل", true);
  }
  tick();
  if (isDirty()) flush();
}

// Send only the fields changed on this phone (PATCH merges them into the
// stored entry, leaving the other field as another phone left it).
async function save() {
  if (saving) { saveAgain = true; return; }
  if (!isDirty()) return;
  saving = true;
  const s = session;
  const sent = {};
  for (const k of Object.keys(state.dirty)) sent[k] = state[k];
  if (state.dirty.lastFed) sent.fedSetAt = state.fedSetAt;
  setSync("جارٍ الحفظ…");
  try {
    let res = await fetch(entryUrl(), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sent),
    });
    if (res.status === 404) {
      // Entry doesn't exist yet: PATCH can't create it, so write it whole.
      Object.assign(sent, {
        lastFed: state.lastFed, fedSetAt: state.fedSetAt, interval: state.interval,
      });
      res = await fetch(entryUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sent),
      });
    }
    if (!res.ok) throw new Error(res.status);
    if (s === session) {
      // Clear only fields that haven't changed again since this request left.
      for (const k of Object.keys(sent)) {
        if (state.dirty[k] && state[k] === sent[k] &&
            (k !== "lastFed" || state.fedSetAt === sent.fedSetAt)) {
          delete state.dirty[k];
        }
      }
      writeLocal();
      setSync(isDirty() ? "جارٍ الحفظ…" : "تم الحفظ");
    }
  } catch (e) {
    if (s === session) setSync("غير متصل · محفوظ على الجهاز", true);
    saveAgain = false; // retry later (back online / app reopened), not in a loop
  } finally {
    saving = false;
  }
  if (saveAgain && s === session) { saveAgain = false; save(); }
}

function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  save();
}

function clampInterval(v) {
  const n = Math.round(Number(v)) || DEFAULT_INTERVAL;
  return Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n));
}

// ---------- Actions ----------
el.fedBtn.addEventListener("click", () => {
  // Guard against accidental double taps
  if (state.lastFed && Date.now() - state.lastFed < 2 * 60 * 60000) {
    if (!confirm("سُجّلت رضعة قبل أقل من ساعتين. هل تريد تسجيل رضعة جديدة؟")) return;
  }
  setLastFed(Date.now());
});

function setLastFed(ms) {
  editSeq++;
  state.lastFed = ms;
  state.fedSetAt = Date.now();
  state.dirty.lastFed = true;
  writeLocal();
  tick();
  flush();
}

// ---------- Feeding at a chosen time ----------
const pad2 = (n) => String(n).padStart(2, "0");
// Local time in the format <input type="datetime-local"> expects.
function toLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

el.customBtn.addEventListener("click", () => {
  const now = Date.now();
  el.customInput.value = toLocalInput(now);
  el.customInput.max = toLocalInput(now);
  el.customError.textContent = "";
  el.customDialog.showModal();
});
el.cancelCustom.addEventListener("click", () => el.customDialog.close());
el.customForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const ms = new Date(el.customInput.value).getTime(); // parsed as local time
  if (!el.customInput.value || Number.isNaN(ms)) {
    el.customError.textContent = "اختر التاريخ والوقت.";
    return;
  }
  if (ms > Date.now() + 60000) {
    el.customError.textContent = "لا يمكن اختيار وقت في المستقبل.";
    return;
  }
  if (state.lastFed && ms < state.lastFed &&
      !confirm(`آخر رضعة مسجّلة أحدث (${formatDate(state.lastFed)}). هل تريد استبدالها بهذا الوقت؟`)) {
    return;
  }
  el.customDialog.close();
  setLastFed(ms);
});

function changeInterval(delta) {
  const v = clampInterval(state.interval + delta);
  if (v === state.interval) return;
  editSeq++;
  state.interval = v;
  state.dirty.interval = true;
  writeLocal();
  tick();
  // Debounce so several quick taps produce one save
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, SAVE_DEBOUNCE_MS);
}
el.minus.addEventListener("click", () => changeInterval(-1));
el.plus.addEventListener("click", () => changeInterval(1));
el.refresh.addEventListener("click", () => load());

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

const shareLink = () => {
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  u.searchParams.set("s", session);
  return u.toString();
};

function openSessionDialog(first = false) {
  el.sessionInput.value = session || "";
  el.sessionError.textContent = "";
  el.cancelSession.hidden = first;
  el.share.hidden = first || !session;
  el.sessionDialog.dataset.first = first ? "1" : "";
  el.sessionDialog.showModal();
}

function useSession(s) {
  clearTimeout(saveTimer);
  saveTimer = null;
  session = s;
  try { localStorage.setItem(LS_SESSION, s); } catch (e) {}
  state = readLocal(s);
  el.sessionBtn.textContent = s;
  tick();
  load();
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
  if (s !== session) useSession(s);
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
// Reload when the app comes back on screen; other phones may have saved.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && session) load();
});
// Push changes that were saved on this phone while offline.
window.addEventListener("online", () => { if (session && isDirty()) flush(); });

(function start() {
  // A shared link (?s=name) joins that session, then is removed from the URL.
  const params = new URLSearchParams(location.search);
  const fromLink = normalizeSession(params.get("s"));
  if (params.has("s")) history.replaceState(null, "", location.pathname);

  let stored = null;
  try { stored = localStorage.getItem(LS_SESSION); } catch (e) {}

  if (fromLink.length >= 4) useSession(fromLink);
  else if (stored) useSession(stored);
  else {
    state = readLocal("");
    render();
    setSync("");
    openSessionDialog(true);
  }
})();

// ---------- Service worker: caches the app's own files for offline use ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(() => {});
}
