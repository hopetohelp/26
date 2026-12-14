// קלט הצבירה השעתית בחישוב מצטבר (14.12.2026, חיסכון בקריאות המאגר — הכרעת בעלים: "כל חישוב ישמור את כל הנתונים,
// ופעם בשעה יבדוק האם יש שינויים ואז יבדוק רק את השינויים").
//
// עד עכשיו כל ריצה שעתית קראה מחדש את כל המשתתפים, כל ההשערות וכל ההחלטות (כ־30 אלף שורות בכל שעה, גם כשלא השתנה דבר).
// עכשיו הקלט נשמר בטבלה agg_snapshot, וטריגרים במאגר רושמים ב-agg_changes כל שורה שהשתנתה בטבלאות המקור.
// בכל ריצה: קוראים את התמונה השמורה ואת יומן השינויים, קוראים מחדש רק את השורות שהשתנו, ושומרים רק את החלקים שהשתנו.
// התוצאה זהה בדיוק לקריאה מלאה (נבדק בבדיקות), ופעם ביממה הקלט נבנה מחדש מאפס כרשת ביטחון.

/** גרסת מבנה התמונה — שינוי במבנה ⇐ בנייה מחדש אוטומטית */
export const SNAPSHOT_VERSION = 1;
/** השערות בכל חלק שמור, לפי טווח מזהים (חלק = floor(id / CHUNK)) — שינוי בהשערה כותב מחדש רק את החלק שלה */
export const CHUNK = 400;
/** מעל כמות כזו של שינויים בבת אחת (למשל הסבה גורפת) — בנייה מלאה זולה ופשוטה יותר */
export const MAX_CHANGES = 2000;
/** בנייה מלאה לפחות פעם ביממה, גם בלי סיבה */
export const REBUILD_MS = 24 * 60 * 60_000;

const VERSIONS_SQL = "SELECT id, participant, unit, created_at, payload FROM versions";
const REVIEW_SQL = "SELECT version_id, decision FROM version_review";
const ACCEPTED_SQL = "SELECT version_id FROM version_accepted_v2";
const IDS = "(SELECT value FROM json_each(?))";

const vRow = (r) => [r.id, r.participant, r.unit, r.created_at, r.payload];
const vObj = (a) => ({ id: a[0], participant: a[1], unit: a[2], created_at: a[3], payload: a[4] });
const pRow = (r) => [r.id, r.review, r.google, r.verified];
const pObj = (a) => ({ id: a[0], review: a[1], google: a[2], verified: a[3] });

/**
 * הקלט של הצבירה, עדכני לרגע הקריאה.
 * participantsSql: השאילתה של המשתתפים (PARTICIPANTS_SQL ב-index.js), כדי שיהיה מקור אחד לדגלים.
 * ⇐ { participants: [{id, review, google, verified}], versions: [{id, participant, unit, created_at, payload}] (לפי id),
 *     review: [{version_id, decision}], accepted: [version_id], rebuilt: boolean, changes: number }
 */
export async function loadAggInputs(db, { participantsSql, now }) {
  let snap = null;
  try {
    snap = await readSnapshot(db);
  } catch {
    snap = null; // הטבלה עוד לא קיימת, או חלק פגום — בונים מחדש
  }
  if (!snap || snap.meta.v !== SNAPSHOT_VERSION || now - snap.meta.builtAt >= REBUILD_MS) return rebuild(db, participantsSql, now);

  const pending = await db.prepare("SELECT seq, kind, key FROM agg_changes WHERE seq > ? ORDER BY seq").bind(snap.meta.seq).all();
  const changes = pending.results || [];
  if (changes.length > MAX_CHANGES) return rebuild(db, participantsSql, now);
  if (!changes.length) return { ...expand(snap), rebuilt: false, changes: 0 };

  const vIds = new Set(), pIds = new Set(), dIds = new Set();
  for (const c of changes) {
    if (c.kind === "v") vIds.add(Number(c.key));
    else if (c.kind === "p") pIds.add(c.key);
    else if (c.kind === "d") dIds.add(Number(c.key));
  }
  const seq = changes[changes.length - 1].seq;
  const vList = JSON.stringify([...vIds]), pList = JSON.stringify([...pIds]), dList = JSON.stringify([...dIds]);
  const [vs, ps, rv, ac] = await db.batch([
    db.prepare(`${VERSIONS_SQL} WHERE id IN ${IDS}`).bind(vList),
    db.prepare(`${participantsSql} WHERE p.id IN ${IDS}`).bind(pList),
    db.prepare(`${REVIEW_SQL} WHERE version_id IN ${IDS}`).bind(dList),
    db.prepare(`${ACCEPTED_SQL} WHERE version_id IN ${IDS}`).bind(dList),
  ]);

  const dirty = new Set();
  // השערות: שורה שקיימת ⇐ מחליפה/נוספת; שורה שנעלמה ⇐ נמחקה
  const fresh = new Map((vs.results || []).map((r) => [r.id, r]));
  for (const id of vIds) {
    const part = `v:${Math.floor(id / CHUNK)}`;
    const chunk = (snap.parts[part] ??= []);
    const at = chunk.findIndex((a) => a[0] === id);
    const r = fresh.get(id);
    if (r) {
      if (at >= 0) chunk[at] = vRow(r);
      else chunk.push(vRow(r));
    } else if (at >= 0) chunk.splice(at, 1);
    dirty.add(part);
  }
  for (const part of dirty) snap.parts[part].sort((a, b) => a[0] - b[0]);

  // משתתפים: אותו סדר כמו בטבלה — קיים נשאר במקומו, חדש בסוף
  if (pIds.size) {
    const freshP = new Map((ps.results || []).map((r) => [r.id, r]));
    const list = snap.parts.p.filter((a) => !pIds.has(a[0]) || freshP.has(a[0])).map((a) => (freshP.has(a[0]) ? pRow(freshP.get(a[0])) : a));
    const known = new Set(list.map((a) => a[0]));
    for (const r of ps.results || []) if (!known.has(r.id)) list.push(pRow(r));
    snap.parts.p = list;
    dirty.add("p");
  }

  // החלטות: ידניות (version_review) ואישורים אוטומטיים (version_accepted_v2)
  if (dIds.size) {
    const review = new Map(snap.parts.d.review);
    const accepted = new Set(snap.parts.d.accepted);
    for (const id of dIds) { review.delete(id); accepted.delete(id); }
    for (const r of rv.results || []) review.set(r.version_id, r.decision);
    for (const r of ac.results || []) accepted.add(r.version_id);
    snap.parts.d = { review: [...review].sort((a, b) => a[0] - b[0]), accepted: [...accepted].sort((a, b) => a - b) };
    dirty.add("d");
  }

  snap.meta.seq = seq;
  await writeSnapshot(db, snap, dirty, seq);
  return { ...expand(snap), rebuilt: false, changes: changes.length };
}

/** בנייה מלאה: כל הקלט בטרנזקציה אחת, יחד עם נקודת היומן שעד אליה הוא עדכני */
async function rebuild(db, participantsSql, now) {
  const [mx, ps, vs, rv, ac] = await db.batch([
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM agg_changes"),
    db.prepare(participantsSql),
    db.prepare(`${VERSIONS_SQL} ORDER BY id`),
    db.prepare(`${REVIEW_SQL} ORDER BY version_id`),
    db.prepare(`${ACCEPTED_SQL} ORDER BY version_id`),
  ]);
  const seq = mx.results?.[0]?.seq ?? 0;
  const parts = { p: (ps.results || []).map(pRow), d: { review: (rv.results || []).map((r) => [r.version_id, r.decision]), accepted: (ac.results || []).map((r) => r.version_id) } };
  for (const r of vs.results || []) (parts[`v:${Math.floor(r.id / CHUNK)}`] ??= []).push(vRow(r));
  const snap = { meta: { v: SNAPSHOT_VERSION, seq, builtAt: now }, parts };
  await writeSnapshot(db, snap, null, seq);
  return { ...expand(snap), rebuilt: true, changes: 0 };
}

async function readSnapshot(db) {
  const { results } = await db.prepare("SELECT part, data FROM agg_snapshot").all();
  const rows = new Map((results || []).map((r) => [r.part, r.data]));
  if (!rows.has("meta") || !rows.has("p") || !rows.has("d")) return null;
  const meta = JSON.parse(rows.get("meta"));
  const parts = {};
  for (const [part, data] of rows) if (part !== "meta") parts[part] = JSON.parse(data);
  return { meta, parts };
}

/** dirty = null ⇐ כל החלקים (בנייה מלאה, כולל מחיקת חלקים ישנים). תמיד באותה טרנזקציה: החלקים, ה-meta וניקוי היומן */
async function writeSnapshot(db, snap, dirty, seq) {
  const put = (part, data) => db.prepare("INSERT INTO agg_snapshot (part, data) VALUES (?, ?) ON CONFLICT(part) DO UPDATE SET data = excluded.data").bind(part, JSON.stringify(data));
  const stmts = [];
  if (!dirty) stmts.push(db.prepare("DELETE FROM agg_snapshot"));
  for (const [part, data] of Object.entries(snap.parts)) {
    if (dirty && !dirty.has(part)) continue;
    if (part.startsWith("v:") && !data.length) stmts.push(db.prepare("DELETE FROM agg_snapshot WHERE part = ?").bind(part));
    else stmts.push(put(part, data));
  }
  stmts.push(put("meta", snap.meta));
  stmts.push(db.prepare("DELETE FROM agg_changes WHERE seq <= ?").bind(seq));
  await db.batch(stmts);
}

function expand(snap) {
  const chunks = Object.keys(snap.parts).filter((k) => k.startsWith("v:")).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  return {
    participants: snap.parts.p.map(pObj),
    versions: chunks.flatMap((k) => snap.parts[k].map(vObj)),
    review: snap.parts.d.review.map(([version_id, decision]) => ({ version_id, decision })),
    accepted: [...snap.parts.d.accepted],
  };
}

/**
 * אותם נתונים שהבדיקה של moderationState קוראת במאגר, מחושבים מהקלט השמור:
 * [משתתפים, ההשערה האחרונה (מנדטים) של כל משתתף, החלטות, הגושים האחרונים של כל משתתף, החלטות ידניות]
 */
export function moderationRows(inputs) {
  const lastSeats = new Map(), lastBlocs = new Map();
  for (const v of inputs.versions) {
    if (v.unit === "seats") lastSeats.set(v.participant, v);
    else if (v.unit === "blocs") lastBlocs.set(v.participant, v);
  }
  const reviewed = new Set(inputs.review.map((r) => r.version_id));
  const decisions = [...inputs.review, ...inputs.accepted.filter((id) => !reviewed.has(id)).map((version_id) => ({ version_id, decision: "approved" }))];
  return [
    { results: inputs.participants },
    { results: [...lastSeats.values()] },
    { results: decisions },
    { results: [...lastBlocs.values()].map((v) => ({ participant: v.participant, payload: v.payload })) },
    { results: inputs.review },
  ];
}
