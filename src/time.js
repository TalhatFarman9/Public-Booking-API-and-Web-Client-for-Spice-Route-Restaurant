// The restaurant runs on Asia/Karachi (UTC+5, no daylight saving).
const OFFSET_MS = 5 * 3600e3;
const todayKarachi = () => new Date(Date.now() + OFFSET_MS).toISOString().slice(0, 10);
const addDays = (dateStr, n) => new Date(Date.parse(dateStr + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:00`);
const isoFromDb = s => new Date(s.replace(' ', 'T') + 'Z').toISOString();   // SQLite datetime('now') is UTC
const validDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
};
module.exports = { todayKarachi, addDays, at, isoFromDb, validDate };
