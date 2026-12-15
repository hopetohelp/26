// קלט הצבירה השעתית בחישוב מצטבר (14.12.2026, חיסכון בקריאות המאגר — הכרעת בעלים: "כל חישוב ישמור את כל הנתונים,
// ופעם בשעה יבדוק האם יש שינויים ואז יבדוק רק את השינויים").
//
// עד עכשיו כל ריצה שעתית קראה מחדש את כל המשתתפים, כל ההשערות וכל ההחלטות (כ־30 אלף שורות בכל שעה, גם כשלא השתנה דבר).
// עכשיו הקלט נשמר בטבלה agg_snapshot, וטריגרים במאגר רושמים ב-agg_changes כל שורה שהשתנתה בטבלאות המקור.
// בכל ריצה: קוראים את התמונה השמורה ואת יומן השינויים, קוראים מחדש רק את השורות שהשתנו, ושומרים רק את החלקים שהשתנו.
// התוצאה זהה בדיוק לקריאה מלאה (נבדק בבדיקות), ופעם ביממה הקלט נבנה מחדש מאפס כרשת ביטחון.
//
// 15.12.2026 (הכרעת בעלים: "לבנות"): גם הסטטיסטיקה החיה ודפי הניהול קוראים מאותה תמונה, במקום לקרוא את כל הטבלאות בכל חישוב.
// לכן כמה קוראים יכולים לעבוד במקביל (הריצה השעתית ובקשות של גולשים). הכללים:
// · התמונה ויומן השינויים נקראים באותה טרנזקציה, כך שהקלט בזיכרון תמיד עקבי.
// · השמירה מותנית: ה-meta מקבל אסימון כתיבה חדש רק אם הוא עדיין זהה למה שנקרא, וכל שאר הכתיבות מותנות באסימון החדש.
//   מי שהקדימו אותו — התוצאה שלו נכונה, רק לא נשמרת. כך אף כותב לא דורס תמונה חדשה יותר ולא מוחק שינויים שלא נקלטו.
// · חברי הקבוצות (חלק g) נשמרים גם הם, ונקראים מחדש בשלמותם רק כשמשהו שמשפיע על חברות השתנה (המונה agg_flags.g).

/** גרסת מבנה התמונה — שינוי במבנה ⇐ בנייה מחדש אוטומטית */
export const SNAPSHOT_VERSION = 2;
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
const gRow = (r) => [r.group_id, r.participant];
const gObj = (a) => ({ group_id: a[0], participant: a[1] });

/**
 * הקלט של הצבירה, עדכני לרגע הקריאה.
 * participantsSql: השאילתה של המשתתפים (PARTICIPANTS_SQL ב-index.js), כדי שיהיה מקור אחד לדגלים.
 * groupsSql (רשות): השאילתה של חברי הקבוצות (GROUP_MEMBERS_SQL) — רק מי שצריך את החברות מבקש אותה.
 * ⇐ { participants: [{id, review, google, verified}], versions: [{id, participant, unit, created_at, payload}] (לפי id),
 *     review: [{version_id, decision}], accepted: [version_id], groups: [{group_id, participant}] | null,
 *     rebuilt: boolean, changes: number, saved: boolean }
 */
export async function loadAggInputs(db, { participantsSql, groupsSql = null, now }) {
  let state = await safeRead(db);
  const due = !usable(state) || now - state.snap.meta.builtAt >= REBUILD_MS || state.changes.length > MAX_CHANGES;
  if (due) {
    // בנייה מלאה אחת בכל פעם (15.12.2026): אחרי פריסה ארבע בקשות בנו את התמונה במקביל, כל אחת כ־15 אלף שורות
    const until = await claimRebuild(db, now);
    if (until !== null) {
      try {
        return await rebuild(db, { participantsSql, groupsSql, now, oldMeta: state?.metaRaw ?? null });
      } finally {
        await releaseRebuild(db, until);
      }
    }
    // בקשה אחרת בונה עכשיו. יש תמונה תקינה (רק ישנה) ⇐ ממשיכים ממנה בחישוב המצטבר, שהוא מדויק בכל מקרה.
    // אין תמונה ⇐ מחכים לבנייה של הבקשה האחרת, ורק אם היא לא הסתיימה בונים לבד (כמו קודם)
    for (const ms of REBUILD_WAIT_MS) {
      if (usable(state)) break;
      await sleep(ms);
      state = await safeRead(db);
    }
    if (!usable(state)) return rebuild(db, { participantsSql, groupsSql, now, oldMeta: state?.metaRaw ?? null });
  }
  const snap = state.snap;

  const changes = state.changes;
  const groupsStale = !!groupsSql && (snap.meta.g !== state.flagG || !snap.parts.g);
  if (!changes.length && !groupsStale) return { ...expand(snap, !!groupsSql), rebuilt: false, changes: 0, saved: false };

  const vIds = new Set(), pIds = new Set(), dIds = new Set();
  for (const c of changes) {
    if (c.kind === "v") vIds.add(Number(c.key));
    else if (c.kind === "p") pIds.add(c.key);
    else if (c.kind === "d") dIds.add(Number(c.key));
  }
  const vList = JSON.stringify([...vIds]), pList = JSON.stringify([...pIds]), dList = JSON.stringify([...dIds]);
  const reads = [];
  if (changes.length) reads.push(
    db.prepare(`${VERSIONS_SQL} WHERE id IN ${IDS}`).bind(vList),
    db.prepare(`${participantsSql} WHERE p.id IN ${IDS}`).bind(pList),
    db.prepare(`${REVIEW_SQL} WHERE version_id IN ${IDS}`).bind(dList),
    db.prepare(`${ACCEPTED_SQL} WHERE version_id IN ${IDS}`).bind(dList),
  );
  // המונה נקרא שוב יחד עם החברות: החברות עדכנית לפחות כמו המונה שנשמר איתה
  if (groupsStale) reads.push(db.prepare(FLAG_G_SQL), db.prepare(groupsSql));
  const got = await db.batch(reads);
  const [vs, ps, rv, ac] = changes.length ? got : [];

  const dirty = new Set();
  // השערות: שורה שקיימת ⇐ מחליפה/נוספת; שורה שנעלמה ⇐ נמחקה
  const fresh = new Map((vs?.results || []).map((r) => [r.id, r]));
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

  if (groupsStale) {
    const n = got.length;
    snap.meta.g = got[n - 2].results?.[0]?.n ?? 0;
    snap.parts.g = (got[n - 1].results || []).map(gRow);
    dirty.add("g");
  }

  const seq = changes.length ? changes[changes.length - 1].seq : snap.meta.seq;
  snap.meta.seq = seq;
  const saved = await writeSnapshot(db, snap, dirty, seq, state.metaRaw);
  return { ...expand(snap, !!groupsSql), rebuilt: false, changes: changes.length, saved };
}

const FLAG_G_SQL = "SELECT COALESCE((SELECT n FROM agg_flags WHERE name = 'g'), 0) AS n";

/** נעילת הבנייה המלאה: שורה ב-agg_flags (name = 'rb') עם הזמן שעד אליו היא תפוסה. נעילה שלא שוחררה (קריסה) פגה מעצמה */
export const REBUILD_LOCK_MS = 60_000;
/** כמה לחכות לבנייה של בקשה אחרת כשאין תמונה בכלל (בערך 5 שניות בסך הכול) */
export const REBUILD_WAIT_MS = [700, 1500, 3000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usable = (state) => !!state?.snap && state.snap.meta.v === SNAPSHOT_VERSION;

async function safeRead(db) {
  try {
    return await readState(db);
  } catch {
    return null; // הטבלאות עוד לא קיימות, או חלק פגום — בונים מחדש
  }
}

/** ⇐ הזמן שעד אליו הנעילה שלנו, או null כשבקשה אחרת מחזיקה בה */
async function claimRebuild(db, now) {
  const until = now + REBUILD_LOCK_MS;
  try {
    const [r] = await db.batch([
      db.prepare("INSERT INTO agg_flags (name, n) VALUES ('rb', ?1) ON CONFLICT(name) DO UPDATE SET n = excluded.n WHERE agg_flags.n < ?2").bind(until, now),
    ]);
    return (r?.meta?.changes ?? 0) > 0 ? until : null;
  } catch {
    return until; // בלי טבלת הדגלים — בונים כמו קודם
  }
}
async function releaseRebuild(db, until) {
  try {
    await db.batch([db.prepare("UPDATE agg_flags SET n = 0 WHERE name = 'rb' AND n = ?").bind(until)]);
  } catch {
    // הנעילה תפוג מעצמה
  }
}

/** בנייה מלאה: כל הקלט בטרנזקציה אחת, יחד עם נקודת היומן שעד אליה הוא עדכני */
async function rebuild(db, { participantsSql, groupsSql, now, oldMeta }) {
  const reads = [
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM agg_changes"),
    db.prepare(participantsSql),
    db.prepare(`${VERSIONS_SQL} ORDER BY id`),
    db.prepare(`${REVIEW_SQL} ORDER BY version_id`),
    db.prepare(`${ACCEPTED_SQL} ORDER BY version_id`),
  ];
  if (groupsSql) reads.push(db.prepare(FLAG_G_SQL), db.prepare(groupsSql));
  const [mx, ps, vs, rv, ac, fg, gs] = await db.batch(reads);
  const seq = mx.results?.[0]?.seq ?? 0;
  const parts = { p: (ps.results || []).map(pRow), d: { review: (rv.results || []).map((r) => [r.version_id, r.decision]), accepted: (ac.results || []).map((r) => r.version_id) } };
  for (const r of vs.results || []) (parts[`v:${Math.floor(r.id / CHUNK)}`] ??= []).push(vRow(r));
  const meta = { v: SNAPSHOT_VERSION, seq, builtAt: now, g: null };
  if (groupsSql) {
    meta.g = fg.results?.[0]?.n ?? 0;
    parts.g = (gs.results || []).map(gRow);
  }
  const snap = { meta, parts };
  const saved = await writeSnapshot(db, snap, null, seq, oldMeta);
  return { ...expand(snap, !!groupsSql), rebuilt: true, changes: 0, saved };
}

/** התמונה, השינויים שאחריה והמונה של חברי הקבוצות — בטרנזקציה אחת */
async function readState(db) {
  const [snapRows, pending, flag] = await db.batch([
    db.prepare("SELECT part, data FROM agg_snapshot"),
    db.prepare("SELECT seq, kind, key FROM agg_changes WHERE seq > COALESCE((SELECT json_extract(data, '$.seq') FROM agg_snapshot WHERE part = 'meta'), 0) ORDER BY seq"),
    db.prepare(FLAG_G_SQL),
  ]);
  const rows = new Map((snapRows.results || []).map((r) => [r.part, r.data]));
  const metaRaw = rows.get("meta") ?? null;
  const state = { snap: null, metaRaw, changes: pending.results || [], flagG: flag.results?.[0]?.n ?? 0 };
  if (!metaRaw || !rows.has("p") || !rows.has("d")) return state;
  const meta = JSON.parse(metaRaw);
  const parts = {};
  for (const [part, data] of rows) if (part !== "meta") parts[part] = JSON.parse(data);
  state.snap = { meta, parts };
  return state;
}

/**
 * dirty = null ⇐ כל החלקים (בנייה מלאה, כולל מחיקת חלקים ישנים). תמיד באותה טרנזקציה: ה-meta, החלקים וניקוי היומן.
 * oldMeta = ה-meta כפי שנקרא (או null כשלא היה). הכתיבה מתבצעת רק אם הוא עדיין זהה ⇐ true כשנשמר.
 */
async function writeSnapshot(db, snap, dirty, seq, oldMeta) {
  snap.meta.w = crypto.randomUUID();
  const metaRaw = JSON.stringify(snap.meta);
  const mine = "(SELECT data FROM agg_snapshot WHERE part = 'meta') = ?";
  const stmts = [
    oldMeta === null
      ? db.prepare("INSERT INTO agg_snapshot (part, data) SELECT 'meta', ? WHERE NOT EXISTS (SELECT 1 FROM agg_snapshot WHERE part = 'meta')").bind(metaRaw)
      : db.prepare("UPDATE agg_snapshot SET data = ? WHERE part = 'meta' AND data = ?").bind(metaRaw, oldMeta),
  ];
  const put = (part, data) =>
    db.prepare(`INSERT INTO agg_snapshot (part, data) SELECT ?, ? WHERE ${mine} ON CONFLICT(part) DO UPDATE SET data = excluded.data`).bind(part, JSON.stringify(data), metaRaw);
  if (!dirty) stmts.push(db.prepare(`DELETE FROM agg_snapshot WHERE part <> 'meta' AND ${mine}`).bind(metaRaw));
  for (const [part, data] of Object.entries(snap.parts)) {
    if (dirty && !dirty.has(part)) continue;
    if (part.startsWith("v:") && !data.length) stmts.push(db.prepare(`DELETE FROM agg_snapshot WHERE part = ? AND ${mine}`).bind(part, metaRaw));
    else stmts.push(put(part, data));
  }
  stmts.push(db.prepare(`DELETE FROM agg_changes WHERE seq <= ? AND ${mine}`).bind(seq, metaRaw));
  const out = await db.batch(stmts);
  return (out[0]?.meta?.changes ?? 0) > 0;
}

function expand(snap, withGroups = false) {
  const chunks = Object.keys(snap.parts).filter((k) => k.startsWith("v:")).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  return {
    participants: snap.parts.p.map(pObj),
    versions: chunks.flatMap((k) => snap.parts[k].map(vObj)),
    review: snap.parts.d.review.map(([version_id, decision]) => ({ version_id, decision })),
    accepted: [...snap.parts.d.accepted],
    groups: withGroups ? (snap.parts.g || []).map(gObj) : null,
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
