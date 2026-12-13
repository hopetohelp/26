/** אותו מספר חשבונות (כולל אורחים) שמופיע בכרטיס המשתמשים בניהול.
 * נקרא מהמונה השמור account_count (מתעדכן בטריגרים, schema.sql) — שורה אחת במקום ספירת כל החשבונות. בלי המונה — ספירה ישירה. */
export async function accountCount(db) {
  const row = await db.prepare("SELECT n FROM account_count WHERE id = 1").first().catch(() => null);
  if (row) return row.n;
  return (await db.prepare("SELECT COUNT(*) AS n FROM participants").first()).n;
}
