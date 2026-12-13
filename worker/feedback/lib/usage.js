/** מקור אחד למונים הציבוריים ולניהול. totalVisitors = דפדפנים ייחודיים (״נכנסו״, גם בבית); totalVisits = צפיות בעמודים (בניהול בלבד).
 * נקרא מהשורה השמורה usage_totals (מתעדכנת בטריגרים, schema.sql) — קריאה של שורה אחת במקום ספירת הטבלאות. בלי השורה — ספירה ישירה. */
export async function usageTotals(db) {
  const row = await db.prepare("SELECT visitors AS totalVisitors, visits AS totalVisits FROM usage_totals WHERE id = 1").first().catch(() => null);
  if (row) return row;
  return db.prepare("SELECT (SELECT COUNT(*) FROM visitors_all) AS totalVisitors, (SELECT COALESCE(SUM(count),0) FROM hits WHERE page NOT LIKE 'diag:%') AS totalVisits").first();
}
