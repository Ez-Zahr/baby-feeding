// Arabic text formatting for times, durations and intervals.

const MONTHS = ["يناير","فبراير","مارس","أبريل","مايو","يونيو",
  "يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];

export const UNIT_MS = { h: 3600000, d: 86400000, w: 604800000 };

const pad2 = (n) => String(n).padStart(2, "0");

// "02:30 م"
export function formatTime(ms) {
  const d = new Date(ms);
  const h = d.getHours();
  return `${pad2(h % 12 || 12)}:${pad2(d.getMinutes())} ${h >= 12 ? "م" : "ص"}`;
}

const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

// "02:30 م" today, "أمس 02:30 م", "غدًا 02:30 م", otherwise "13 ديسمبر، 02:30 م"
export function formatWhen(ms, now = Date.now()) {
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / 86400000);
  const t = formatTime(ms);
  if (days === 0) return t;
  if (days === -1) return `أمس ${t}`;
  if (days === 1) return `غدًا ${t}`;
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}، ${t}`;
}

// Full date and time, e.g. for confirmations: "13 ديسمبر، 02:30 م"
export function formatDate(ms) {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}، ${formatTime(ms)}`;
}

function daysWord(n) {
  if (n === 1) return "يوم";
  if (n === 2) return "يومين";
  if (n <= 10) return `${n} أيام`;
  return `${n} يومًا`;
}

// "15 د", "2 س 05 د", "3 أيام و4 س"
export function formatDuration(ms) {
  const totalMin = Math.floor(Math.abs(ms) / 60000);
  const days = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (days > 0) return h > 0 ? `${daysWord(days)} و${h} س` : daysWord(days);
  if (h > 0) return `${h} س ${pad2(m)} د`;
  return `${m} د`;
}

const UNIT_WORDS = {
  h: ["ساعة", "ساعتين", "ساعات", "ساعة"],
  d: ["يوم", "يومين", "أيام", "يومًا"],
  w: ["أسبوع", "أسبوعين", "أسابيع", "أسبوعًا"],
};

// "كل ساعة", "كل يومين", "كل 3 ساعات", "كل 12 ساعة"
export function formatEvery(n, unit) {
  const [one, two, few, many] = UNIT_WORDS[unit] || UNIT_WORDS.h;
  if (n === 1) return `كل ${one}`;
  if (n === 2) return `كل ${two}`;
  if (n <= 10) return `كل ${n} ${few}`;
  return `كل ${n} ${many}`;
}

// Local time in the format <input type="datetime-local"> expects.
export function toLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
