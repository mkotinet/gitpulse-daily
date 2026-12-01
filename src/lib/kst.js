const KST_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/**
 * Extract date and time parts in Asia/Seoul (KST).
 */
export function getKSTTimeParts(date = new Date()) {
  const parts = KST_FORMATTER.formatToParts(date);
  const map = Object.create(null);
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const hourNum = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    hour: hourNum,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * Return YYYY-MM-DD formatted in KST.
 */
export function getKSTDateString(date = new Date()) {
  return getKSTTimeParts(date).date;
}

/**
 * Return full YYYY-MM-DD HH:mm:ss KST timestamp for audit logs.
 */
export function getKSTTimestampString(date = new Date()) {
  const p = getKSTTimeParts(date);
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  const ss = String(p.second).padStart(2, "0");
  return `${p.date} ${hh}:${mm}:${ss} KST`;
}

/**
 * Add signed calendar days to a YYYY-MM-DD KST date string.
 */
export function addDaysKST(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * 23:00~23:59 KST pre-collection targets the upcoming 00:00 KST edition date.
 */
export function getTargetEditionDateKST(date = new Date()) {
  const p = getKSTTimeParts(date);
  return p.hour >= 23 ? addDaysKST(p.date, 1) : p.date;
}
