/**
 * שרת הפידבק (Cloudflare Worker + D1). בלי מייל, בלי חשבון, ובלי שמירת IP.
 *
 * POST /            {topic, text, page, theme, website} ⇐ הערה חדשה. מחזיר {ok, token}: הקישור האישי של הגולש.
 * GET  /thread?t=   ⇐ ההערה והשיחה עליה (רק למי שמחזיק את הקישור).
 * POST /thread      {t, text, website} ⇐ תגובה של הגולש בשיחה.
 * POST /merge       {tokens} ⇐ איחוד השיחות שהגולש מחזיק בכל הקישורים שלהן. הקישורים נשארים תקפים.
 * GET|POST /ping   ⇐ בדיקת חיבור, בלי מאגר.
 * POST /relay      {d}   ⇐ ממסר שמירה כשהמסלולים הרגילים חסומים: מעביר לשרת ההשתתפות את הבקשה המקודדת ב-d.
 * POST /autoreport {log} ⇐ דיווח כשל חיבור אוטומטי (בלי אישור הגולש), עד 3 ליום מכל מקור.
 * POST /diag        {kind} ⇐ סיווג כשל חיבור (מונה ליום; hits.page = diag:<kind>).
 * GET  /usage       ⇐ מספר חשבונות וכניסות בלבד, ללא פרטי גולשים.
 * POST /hit         {page} ⇐ מונה כניסות: +1 לעמוד באותו יום, וגם ספירת גולשים שונים (מזהה אנונימי שמתחלף מדי יום).
 *                    המזהה היומי הוא גיבוב חד-כיווני של ה-IP, הדפדפן והתאריך: אי אפשר לשחזר ממנו כתובת או לקשור גולש בין ימים.
 *                    {v} = מזהה אקראי של הדפדפן (localStorage) לספירה מצטברת; נשמר רק גיבוב שלו, יחד עם יום ראשון ואחרון.
 *
 * - הקישור האישי: 128 ביט אקראיים. במאגר נשמר רק הגיבוב שלו, כך שגם מי שקורא את המאגר אינו יכול לפתוח שיחה.
 * - תשובות הצוות נכתבות ישירות במאגר (author = 'team'), לא דרך השרת — אין כאן נקודת כניסה לכתיבה בשם הצוות.
 * - הערה חדשה באותו נוסח בדיוק מאותו מקור באותו יום אינה נשמרת שוב (מחזירים {ok, duplicate}, בלי token).
 * - "website" הוא שדה מלכודת שגולש אמיתי לא רואה; מילוי שלו = רובוט, ומחזירים "הצלחה" בלי לשמור.
 * - להגבלת קצב נשמר רק גיבוב של ה-IP עם התאריך: עד 8 הודעות ביום מאותו מקור (הערות ותגובות יחד).
 * - טיוטות תשובה (drafts) נכתבות בסקירה המתוזמנת ישירות במאגר, ואינן מוצגות לגולש עד אישור במסך הניהול (הכרעת בעלים 12.10.2026).
 */
import { usageTotals } from "./lib/usage.js";
import { feedbackStatEvents } from "./lib/stats.js";
import { hourKey, statsBuckets, series as statSeries } from "../shared/stats.js";
import { allowedOrigin } from "../shared/origins.js";
import { sealChat, sealKey, sealPersonalKey, unsealChat, unsealPersonalKey } from "./lib/aiKey.js";
import { runAutoReplies } from "./lib/autoReply.js";
import { privateAsk } from "./lib/privateAsk.js";
// "design" נשאר לתאימות עם דפדפנים ישנים; במסך מוצג כ"רעיון לשיפור"
const TOPICS = new Set(["data", "idea", "design", "theory", "other"]);
const MAX_TEXT = 2000;
const MAX_PER_DAY = 8;
/** שאלות בצ'אט הפרטי (על חשבון המשתמש) לכל מקור ביום — רק כדי שהשרת לא ישמש מתווך בלי גבול */
const PRIVATE_PER_DAY = 100;
/** סיווגי "בדיקת חיבור" שהדפדפן שולח אחרי כשל (POST /diag): רק מונה ליום, בלי שום פרט על המשתמש. נשמרים ב-hits בשם diag:<סיווג>. */
/** דיווח כשל חיבור אוטומטי (POST /autoreport, בלי אישור הגולש — הכרעת בעלים 8.10.2026): נשמר כהערה עם התחילית הזו, עד 3 ליום מכל מקור, ולא נספר במכסת ההערות. */
const AUTO = "[כשל חיבור אוטומטי]";
const AUTO_PER_DAY = 3;
const DIAG_KINDS = new Set(["img-guess", "img-results", "img-changes", "all-ok", "all-blocked", "feedback-only", "direct-only", "gateway-only", "post-blocked", "password-blocked", "fallback-saved", "relay-saved", "blind-sent", "out-jdn"]);
/** בדיקת עומק אחרי חסימה: לאן כן מגיעים (probe-<יעד>-<תוצאה>) — מונה ליום בלבד */
/** מונים שנרשמים גם לפי שעה (UTC) לדשבורד הסטטיסטיקה: "diag:<kind>@YYYY-MM-DDTHH" */
const HOURLY_DIAG = new Set(["all-blocked", "relay-saved", "blind-sent", "img-guess", "img-results", "img-changes"]);
const PROBE_KIND = /^probe-(worker|crowd|site|gapi|gsi)-(ok|fail)$/;
/** נתיבי שרת ההשתתפות שמותר להעביר דרך הממסר (POST /relay) */
const RELAY_PATHS = new Set(["/dashboard", "/log", "/save", "/me", "/history", "/export", "/delete", "/link/rotate", "/auth/register", "/auth/guest", "/auth/claim", "/auth/google", "/prefs", "/auth/login", "/auth/logout", "/auth/password", "/auth/link", "/auth/recover", "/support", "/account/name", "/account/password", "/account/verify/send", "/account/verify/check", "/auth/verify-email", "/auth/forgot", "/auth/reset"]);
const EMBED_SCREENS = new Set(["results-2026", "changes", "changes-graphs"]);
/** שם האתר המארח בלבד, באותיות קטנות; כל דבר אחר ⇐ "unknown" */
export function embedHost(h) {
  const x = String(h || "").toLowerCase().replace(/^www\./, "");
  return /^[a-z0-9.-]{1,100}$/.test(x) && x.includes(".") ? x : "unknown";
}
const HIT_PAGES = new Set(["/", "/today", "/polls", "/changes", "/results", "/calculator", "/past", "/method", "/thread", "/guess", "/community", "/trends", "/ai", "/account", "/support", "/feedback", "/results-2026", "/flow-graphs", "/surveys", "/survey"]);

function cors(env, origin) {
  return {
    ...(allowedOrigin(env, origin) ? { "access-control-allow-origin": origin } : {}),
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

// גיבוב חתום (HMAC) עם סוד השרת IP_KEY: בלי הסוד אי אפשר לנחש את הכתובת בניסוי כל הכתובות האפשריות.
// בלי הסוד (פריסה ראשונה, בדיקות) — הגיבוב הישן.
async function dayKey(env, ip) {
  const day = new Date().toISOString().slice(0, 10);
  if (!env?.IP_KEY) return (await sha256(`${day}|${ip}|elections26`)).slice(0, 24);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.IP_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${day}|${ip}`))).slice(0, 24);
}

function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** הודעות היום מאותו מקור — הערות ותגובות יחד */
async function sentToday(env, key) {
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM feedback WHERE day_key = ?1 AND created_at >= ?2 AND text NOT LIKE ?3) + (SELECT COUNT(*) FROM messages WHERE day_key = ?1 AND created_at >= ?2) AS n",
  ).bind(key, day, AUTO + "%").first();
  return row?.n ?? 0;
}

async function findThread(env, token) {
  if (!token || typeof token !== "string" || token.length > 64) return null;
  const row = await env.DB.prepare("SELECT id, created_at, topic, text, status FROM feedback WHERE token_hash = ?")
    .bind(await sha256(token)).first();
  if (!row) return null;
  const group = await env.DB.prepare("SELECT root_id FROM feedback_threads WHERE feedback_id = ?").bind(row.id).first();
  if (!group || group.root_id === row.id) return row;
  return env.DB.prepare("SELECT id, created_at, topic, text, status FROM feedback WHERE id = ?").bind(group.root_id).first();
}

/** העתקה חוזרת בטוחה: ההודעות המקוריות נשמרות, וסטטוס מקומי חדש יותר אינו נדרס. */
async function importSupport(env, participant, thread) {
  if (!thread) return;
  await env.DB.prepare("INSERT OR IGNORE INTO support_threads (participant, created_at, updated_at, status) VALUES (?, ?, ?, ?)").bind(participant, thread.created_at, thread.updated_at, thread.status).run();
  const statements = [];
  for (const [index, message] of (thread.messages || []).entries()) {
    const key = await sha256(JSON.stringify([participant, index, message.created_at, message.author, message.text]));
    statements.push(env.DB.prepare("INSERT OR IGNORE INTO support_messages (participant, created_at, author, text, legacy_key) VALUES (?, ?, ?, ?, ?)").bind(participant, message.created_at, message.author, message.text, key));
  }
  for (let i = 0; i < statements.length; i += 50) await env.DB.batch(statements.slice(i, i + 50));
  await env.DB.prepare("UPDATE support_threads SET updated_at = ?, status = ? WHERE participant = ? AND updated_at < ?").bind(thread.updated_at, thread.status, participant, thread.updated_at).run();
}

/** פנייה שנפתחה בקישור (בלי חשבון) ⇐ ההודעות שלה עוברות לשיחת החשבון. המקור נשמר (הקישור הישן ממשיך לעבוד) ומוסתר ממסך הניהול. */
async function adoptThread(env, participant, token) {
  const root = await findThread(env, token);
  if (!root) return;
  const { results: members } = await env.DB.prepare("SELECT id, created_at, text FROM feedback WHERE id = ? OR id IN (SELECT feedback_id FROM feedback_threads WHERE root_id = ?)").bind(root.id, root.id).all();
  const ids = (members || []).map((m) => m.id);
  if (!ids.length) return;
  const { results: msgs } = await env.DB.prepare(`SELECT id, created_at, author, text FROM messages WHERE feedback_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
  const at = new Date().toISOString();
  const stmts = [env.DB.prepare("INSERT OR IGNORE INTO support_threads (participant, created_at, updated_at, status) VALUES (?, ?, ?, ?)").bind(participant, members[0].created_at, at, root.status === "new" ? "new" : "answered")];
  for (const m of members) {
    stmts.push(env.DB.prepare("INSERT OR IGNORE INTO support_messages (participant, created_at, author, text, legacy_key) VALUES (?, ?, 'visitor', ?, ?)").bind(participant, m.created_at, m.text, "fb:" + m.id));
    stmts.push(env.DB.prepare("INSERT OR IGNORE INTO feedback_adopted (feedback_id, participant, adopted_at) VALUES (?, ?, ?)").bind(m.id, participant, at));
  }
  for (const m of msgs || []) stmts.push(env.DB.prepare("INSERT OR IGNORE INTO support_messages (participant, created_at, author, text, legacy_key) VALUES (?, ?, ?, ?, ?)").bind(participant, m.created_at, m.author, m.text, "fbm:" + m.id));
  if (root.status === "new") stmts.push(env.DB.prepare("UPDATE support_threads SET status = 'new', updated_at = ? WHERE participant = ?").bind(at, participant));
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

async function supportThread(env, participant) {
  const thread = await env.DB.prepare("SELECT status, created_at, updated_at FROM support_threads WHERE participant = ?").bind(participant).first();
  if (!thread) return null;
  const { results } = await env.DB.prepare("SELECT m.author, m.text, m.created_at, v.via, (a.message_id IS NOT NULL) AS ai FROM support_messages m LEFT JOIN support_message_via v ON v.message_id = m.id LEFT JOIN team_ai a ON a.kind = 'support' AND a.message_id = m.id WHERE m.participant = ? ORDER BY m.created_at, m.id").bind(participant).all();
  return { ...thread, messages: (results || []).map(({ via, ai, ...m }) => ({ ...m, ...(via ? { via } : {}), ...(ai ? { ai: true } : {}) })) };
}

/** תשובת צוות בשיחה — משותף לתשובה ידנית ולאישור טיוטה. מחזיר false אם השיחה אינה קיימת. */
async function teamReply(env, kind, id, text, approved = false, ai = false) {
  const at = new Date().toISOString();
  // אישור טיוטה במסך הניהול: אישור חד-פעמי לעקוף את חסימת ההשהיה במאגר (טריגרים ב-schema.sql)
  const pass = (target) => approved ? [env.DB.prepare("INSERT OR IGNORE INTO held_pass (kind, target) VALUES (?, ?)").bind(kind, String(target))] : [];
  if (kind === "support") {
    const participant = String(id || "");
    if (!(await supportThread(env, participant))) return false;
    await env.DB.batch([
      ...pass(participant),
      env.DB.prepare("INSERT INTO support_messages (participant, created_at, author, text) VALUES (?, ?, 'team', ?)").bind(participant, at, text),
      env.DB.prepare("UPDATE support_threads SET updated_at = ?, status = 'answered' WHERE participant = ?").bind(at, participant),
      ...(ai ? [env.DB.prepare("INSERT OR IGNORE INTO team_ai (kind, message_id) SELECT 'support', MAX(id) FROM support_messages WHERE participant = ? AND author = 'team'").bind(participant)] : []),
    ]);
    return true;
  }
  const fid = Number(id);
  if (!Number.isInteger(fid) || !(await env.DB.prepare("SELECT 1 AS x FROM feedback WHERE id = ?").bind(fid).first())) return false;
  const root = (await env.DB.prepare("SELECT root_id FROM feedback_threads WHERE feedback_id = ?").bind(fid).first())?.root_id ?? fid;
  await env.DB.batch([
    ...pass(root),
    env.DB.prepare("INSERT INTO messages (feedback_id, created_at, author, text) VALUES (?, ?, 'team', ?)").bind(fid, at, text),
    env.DB.prepare("UPDATE feedback SET status = 'answered' WHERE id = ? OR id IN (SELECT feedback_id FROM feedback_threads WHERE root_id = ?)").bind(fid, fid),
    ...(ai ? [env.DB.prepare("INSERT OR IGNORE INTO team_ai (kind, message_id) SELECT 'feedback', MAX(id) FROM messages WHERE feedback_id = ? AND author = 'team'").bind(fid)] : []),
  ]);
  return true;
}

/** בעל החשבון לפי אסימון הסשן (דרך שרת ההשתתפות). null = לא מחובר · undefined = השרת לא זמין */
async function accountOf(env, token, origin) {
  if (typeof token !== "string" || !token || token.length > 256) return null;
  if (!env.CROWD) return undefined;
  try {
    const me = await env.CROWD.fetch(new Request("https://crowd.internal/support/access", { headers: { authorization: `Bearer ${token}`, origin: origin || "" } }));
    if (me.status === 401) return null;
    if (!me.ok) return undefined;
    const p = (await me.json())?.participant;
    return typeof p === "string" && p ? p : undefined;
  } catch { return undefined; }
}

/**
 * השיחות של רשימת משתתפים עם צוות האתר, למסך "ניהול קבוצה" (דרך שרת ההשתתפות בלבד): 40 האחרונות, עם הטיוטות וההשהיות שלהן.
 * המזהה (participant) חוזר רק לשרת ההשתתפות, שמחליף אותו בידית חד-פעמית לפני שהוא עונה לדפדפן.
 */
export async function groupSupport(env, participants) {
  const ids = JSON.stringify(Array.isArray(participants) ? participants.filter((p) => typeof p === "string").slice(0, 50_000) : []);
  const { results: threads } = await env.DB.prepare("SELECT participant, status, updated_at FROM support_threads WHERE participant IN (SELECT value FROM json_each(?1)) AND EXISTS (SELECT 1 FROM support_messages m WHERE m.participant = support_threads.participant AND m.author = 'visitor') ORDER BY updated_at DESC LIMIT 40").bind(ids).all();
  const out = [];
  for (const t of threads || []) {
    const { results } = await env.DB.prepare("SELECT author, text, created_at FROM support_messages WHERE participant = ? ORDER BY created_at, id").bind(t.participant).all();
    out.push({ participant: t.participant, status: t.status, updated_at: t.updated_at, messages: results || [] });
  }
  const shown = JSON.stringify(out.map((t) => t.participant));
  const { results: drafts } = await env.DB.prepare("SELECT id, kind, target, text, reason, created_at FROM drafts WHERE kind = 'support' AND target IN (SELECT value FROM json_each(?1)) ORDER BY created_at").bind(shown).all().catch(() => ({ results: [] }));
  const { results: held } = await env.DB.prepare("SELECT kind, target, reason, created_at FROM held WHERE kind = 'support' AND target IN (SELECT value FROM json_each(?1))").bind(shown).all().catch(() => ({ results: [] }));
  return { threads: out, drafts: drafts || [], held: held || [] };
}

/**
 * פעולת מנהל קבוצה בשיחה של חבר (הכרעת בעלים 25.10.2026) — אותן פעולות כמו בממשק הניהול: תשובה, אישור טיוטה, מחיקת טיוטה, אישור משתתף בהשהיה.
 * participant נקבע בשרת ההשתתפות (חבר בקבוצה של המנהל); כאן — רק שהטיוטה שייכת לשיחה הזו.
 */
export async function groupSupportAct(env, b) {
  const participant = typeof b?.participant === "string" ? b.participant : "";
  if (!participant) return { status: 400, body: { ok: false } };
  if (b.action === "reply") {
    const text = String(b.text || "").trim().slice(0, 4000);
    if (!text) return { status: 400, body: { ok: false, error: "empty" } };
    return (await teamReply(env, "support", participant, text)) ? { status: 200, body: { ok: true } } : { status: 404, body: { ok: false, error: "not found" } };
  }
  if (b.action === "release") {
    await env.DB.prepare("DELETE FROM held WHERE kind = 'support' AND target = ?").bind(participant).run();
    return { status: 200, body: { ok: true } };
  }
  if (b.action !== "approve" && b.action !== "delete") return { status: 400, body: { ok: false } };
  const draft = await env.DB.prepare("SELECT id, kind, target, text FROM drafts WHERE id = ? AND kind = 'support' AND target = ?").bind(Number(b.draft), participant).first();
  if (!draft) return { status: 404, body: { ok: false, error: "not found" } };
  if (b.action === "approve") {
    const text = String(b.text ?? draft.text).trim().slice(0, 4000);
    if (!text) return { status: 400, body: { ok: false, error: "empty" } };
    if (!(await teamReply(env, "support", participant, text, true))) return { status: 404, body: { ok: false, error: "not found" } };
  }
  await env.DB.prepare("DELETE FROM drafts WHERE id = ?").bind(draft.id).run();
  return { status: 200, body: { ok: true } };
}

/** ספירת הפניות של רשימת משתתפים: מי פנה לצוות, כמה הודעות (בסך הכול וב-7 הימים האחרונים), לפי נושא, וכמה השתמשו בצ'אט החכם */
export async function groupQuestions(env, participants, now) {
  const ids = JSON.stringify(Array.isArray(participants) ? participants.filter((p) => typeof p === "string").slice(0, 50_000) : []);
  const week = new Date(now - 7 * 864e5).toISOString();
  const [msgs, topics, ai] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(DISTINCT participant) AS askers, COUNT(*) AS messages, SUM(CASE WHEN created_at >= ?2 THEN 1 ELSE 0 END) AS week FROM support_messages WHERE author = 'visitor' AND participant IN (SELECT value FROM json_each(?1))").bind(ids, week),
    env.DB.prepare("SELECT f.topic, COUNT(*) AS n FROM feedback_adopted a JOIN feedback f ON f.id = a.feedback_id WHERE a.participant IN (SELECT value FROM json_each(?1)) GROUP BY f.topic").bind(ids),
    env.DB.prepare("SELECT COUNT(*) AS n FROM private_chats WHERE participant IN (SELECT value FROM json_each(?1))").bind(ids),
  ]);
  const m = msgs.results?.[0] ?? {};
  const byTopic = {};
  // שני סוגים בלבד (הכרעת בעלים 25.10.2026): שאלה או תאוריה, וכל השאר — תקלה או שיפור
  for (const r of topics.results || []) { const t = r.topic === "theory" ? "theory" : "data"; byTopic[t] = (byTopic[t] ?? 0) + r.n; }
  return { askers: m.askers ?? 0, messages: m.messages ?? 0, week: m.week ?? 0, byTopic, aiUsers: ai.results?.[0]?.n ?? 0 };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("origin");
    const headers = { ...cors(env, origin), "content-type": "application/json; charset=utf-8" };
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    // פניות חברי קבוצה (למסך "ניהול קבוצה" בשרת ההשתתפות): ספירה בלבד, בלי טקסט ובלי מזהה. רק דרך הקישור הפנימי בין השרתים —
    // בקשה מבחוץ לעולם אינה מגיעה בשם feedback.internal.
    if (url.pathname === "/internal/group-questions" && request.method === "POST") {
      if (url.hostname !== "feedback.internal") return reply({ error: "not_found" }, 404);
      let body;
      try { body = await request.json(); } catch { return reply({ error: "bad_request" }, 400); }
      return reply(await groupQuestions(env, body?.participants, Date.now()));
    }
    // שיחות חברי קבוצה עם צוות האתר — למנהל הקבוצה, לקריאה בלבד (הכרעת בעלים 24.10.2026). בלי מזהה משתתף; רק דרך הקישור הפנימי.
    if (url.pathname === "/internal/group-support" && request.method === "POST") {
      if (url.hostname !== "feedback.internal") return reply({ error: "not_found" }, 404);
      let body;
      try { body = await request.json(); } catch { return reply({ error: "bad_request" }, 400); }
      return reply(await groupSupport(env, body?.participants));
    }
    if (url.pathname === "/internal/group-support/act" && request.method === "POST") {
      if (url.hostname !== "feedback.internal") return reply({ error: "not_found" }, 404);
      let body;
      try { body = await request.json(); } catch { return reply({ error: "bad_request" }, 400); }
      const r = await groupSupportAct(env, body);
      return reply(r.body, r.status);
    }
    // מספרים מצטברים בלבד; ללא זיהוי גולשים וללא פתיחת ממשק הניהול.
    if (url.pathname === "/usage" && request.method === "GET") {
      try {
        const totals = await usageTotals(env.DB);
        const response = await env.CROWD.fetch(new Request("https://crowd.internal/usage"));
        if (!response.ok) throw new Error("accounts unavailable");
        const { totalUsers } = await response.json();
        if (!Number.isSafeInteger(totalUsers) || totalUsers < 0) throw new Error("invalid accounts count");
        return new Response(JSON.stringify({ totalUsers, totalVisitors: totals.totalVisitors, publishedAt: new Date().toISOString() }), {
          headers: { ...headers, "cache-control": "public, max-age=60" },
        });
      } catch { return reply({ error: "unavailable" }, 503); }
    }
    // תשובה אוטומטית מיידית לפנייה שהתקבלה (lib/autoReply.js; התקרה — שלוש בשעה); לא מעכבת את התגובה לגולש ואינה מפילה דבר
    const kick = () => ctx?.waitUntil?.(runAutoReplies(env, { teamReply }).catch(() => null));

    // ---- הצ'אט הפרטי (lib/privateAsk.js), הכרעת בעלים 18.10.2026: המפתח — שמור מוצפן בחשבון, או במכשיר בלבד ונשלח בגוף הבקשה.
    // לחשבון מחובר השיחה נשמרת מוצפנת (private_chats) ומוחזרת רק לו. privateAsk עצמו נשאר בלי מאגר.
    if ((url.pathname === "/private/ask" || url.pathname === "/private/key" || url.pathname === "/private/history") && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return reply({ ok: false, error: "bad_request" }, 400); }
      const participant = await accountOf(env, body?.token, origin);
      const deviceKey = url.pathname === "/private/ask" && typeof body?.key === "string";
      if (participant === undefined) return reply({ ok: false, error: "unavailable" }, 503);
      if (participant === null && !deviceKey) return reply({ ok: false, error: "unauthorized" }, 401);
      if (url.pathname === "/private/history") {
        if (body.clear === true) await env.DB.prepare("DELETE FROM private_chats WHERE participant = ?").bind(participant).run();
        const row = await env.DB.prepare("SELECT value FROM private_chats WHERE participant = ?").bind(participant).first();
        return reply({ ok: true, turns: row ? await unsealChat(env, row.value) : [] });
      }
      if (url.pathname === "/private/key") {
        if (body.key === null) await env.DB.prepare("DELETE FROM private_keys WHERE participant = ?").bind(participant).run();
        else if (body.key !== undefined) {
          const value = typeof body.key === "string" ? body.key.trim() : "";
          if (value.length < 20 || value.length > 400 || /\s/.test(value)) return reply({ ok: false, error: "bad_key" }, 400);
          const packed = await sealPersonalKey(env, value);
          if (!packed) return reply({ ok: false, error: "unavailable" }, 503);
          await env.DB.prepare("INSERT INTO private_keys (participant, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(participant) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(participant, packed, new Date().toISOString()).run();
        }
        const row = await env.DB.prepare("SELECT 1 AS x FROM private_keys WHERE participant = ?").bind(participant).first();
        return reply({ ok: true, has: !!row });
      }
      let key = deviceKey ? body.key : null;
      if (!deviceKey) {
        const row = await env.DB.prepare("SELECT value FROM private_keys WHERE participant = ?").bind(participant).first();
        key = row && await unsealPersonalKey(env, row.value);
        if (!key) return reply({ ok: false, error: "no_key" }, 400);
      }
      const day = new Date().toISOString().slice(0, 10);
      const used = await env.DB.prepare("INSERT INTO private_hits (day, day_key, count) VALUES (?, ?, 1) ON CONFLICT(day, day_key) DO UPDATE SET count = count + 1 RETURNING count")
        .bind(day, await dayKey(env, participant ? "p:" + participant : request.headers.get("cf-connecting-ip") || "unknown")).first();
      await env.DB.prepare("DELETE FROM private_hits WHERE day < ?").bind(day).run();
      if ((used?.count ?? 0) > PRIVATE_PER_DAY) return reply({ ok: false, error: "rate" }, 429);
      const out = await privateAsk({ key, messages: body.messages }, { models: { gemini: env.AI_MODEL_GEMINI, anthropic: env.AI_MODEL_ANTHROPIC } });
      // חשבון מחובר ⇐ השאלה והתשובה נוספות לשיחה השמורה, מוצפנת (עד 200 הודעות אחרונות)
      if (participant && out.body.ok) {
        const row = await env.DB.prepare("SELECT value FROM private_chats WHERE participant = ?").bind(participant).first();
        const question = body.messages[body.messages.length - 1].text.trim();
        const turns = [...(row ? await unsealChat(env, row.value) : []), { role: "user", text: question }, { role: "assistant", text: out.body.text }].slice(-200);
        const packed = await sealChat(env, turns);
        if (packed) await env.DB.prepare("INSERT INTO private_chats (participant, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(participant) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(participant, packed, new Date().toISOString()).run();
      }
      return reply(out.body, out.status);
    }

    // Keep the original authentication, origin and client-IP headers across the internal service binding.
    if (url.pathname.startsWith("/crowd/")) {
      if (!env.CROWD) return reply({ error: "offline" }, 503);
      url.pathname = url.pathname.slice("/crowd".length);
      return env.CROWD.fetch(new Request(url, request));
    }

    // אותה כתובת ואותה צורת בקשה כמו הערה רגילה, בלי כותרת זהות בדפדפן.
    let accountBody;
    if (url.pathname === "/" && request.method === "POST") {
      const candidate = await request.clone().json().catch(() => null);
      if (candidate?.kind === "account-support") accountBody = candidate;
    }
    // הסשן מאומת רק בבקשה פנימית, ואינו נשמר במאגר ההערות.
    if ((url.pathname === "/support" || url.pathname === "/support/purge" || accountBody) && request.method === "POST") {
      let body;
      try { body = accountBody ?? await request.json(); } catch { return reply({ error: "bad_json" }, 400); }
      if (!body || typeof body.token !== "string" || !body.token || body.token.length > 256) return reply({ error: "unauthorized" }, 401);
      if (!env.CROWD) return reply({ error: "offline" }, 503);
      const authHeaders = { authorization: `Bearer ${body.token}`, origin: origin || "" };
      let access;
      try {
        let auth = await env.CROWD.fetch(new Request("https://crowd.internal/support/access", { headers: authHeaders }));
        if (auth.status === 404) {
          // פריסת שרת ההערות יכולה להקדים את שרת החשבונות.
          const me = await env.CROWD.fetch(new Request("https://crowd.internal/me", { headers: authHeaders }));
          if (!me.ok) return reply({ error: me.status === 401 ? "unauthorized" : "account_unavailable" }, me.status);
          const owner = await me.json();
          auth = await env.CROWD.fetch(new Request("https://crowd.internal/support", { headers: authHeaders }));
          if (!auth.ok) return reply({ error: "account_unavailable" }, 503);
          access = { participant: owner.participant, ...(await auth.json()) };
        } else {
          if (!auth.ok) return reply({ error: auth.status === 401 ? "unauthorized" : "account_unavailable" }, auth.status);
          access = await auth.json();
        }
      } catch { return reply({ error: "account_unavailable" }, 503); }
      if (typeof access.participant !== "string" || !access.participant) return reply({ error: "account_unavailable" }, 503);
      const participant = access.participant;
      // מחיקת חשבון (נקרא משרת ההשתתפות, עם הסשן של בעל החשבון): כל השיחה, כולל פניות קודמות שאוחדו לתוכה
      if (url.pathname === "/support/purge") {
        const ids = ((await env.DB.prepare("SELECT feedback_id FROM feedback_adopted WHERE participant = ?").bind(participant).all()).results || []).map((r) => r.feedback_id);
        const list = ids.map(() => "?").join(",") || "NULL";
        await env.DB.batch([
          env.DB.prepare(`DELETE FROM messages WHERE feedback_id IN (${list})`).bind(...ids),
          env.DB.prepare(`DELETE FROM feedback_threads WHERE feedback_id IN (${list}) OR root_id IN (${list})`).bind(...ids, ...ids),
          env.DB.prepare("DELETE FROM feedback_adopted WHERE participant = ?").bind(participant),
          env.DB.prepare(`DELETE FROM feedback WHERE id IN (${list})`).bind(...ids),
          env.DB.prepare("DELETE FROM support_message_via WHERE message_id IN (SELECT id FROM support_messages WHERE participant = ?)").bind(participant),
          env.DB.prepare("DELETE FROM support_messages WHERE participant = ?").bind(participant),
          env.DB.prepare("DELETE FROM support_threads WHERE participant = ?").bind(participant),
          env.DB.prepare("DELETE FROM private_keys WHERE participant = ?").bind(participant),
          env.DB.prepare("DELETE FROM private_chats WHERE participant = ?").bind(participant),
        ]);
        return reply({ ok: true });
      }
      await importSupport(env, participant, access.thread);
      // שיחה שנפתחה בלי חשבון (הזיהוי שלה נשמר רק בדפדפן) ⇐ מאוחדת לשיחת החשבון בהרשמה (הכרעת בעלים 9.10.2026)
      if (Array.isArray(body.adopt)) for (const t of body.adopt.slice(0, 20)) await adoptThread(env, participant, t);
      if (body.text !== undefined) {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || text.length > MAX_TEXT || typeof body.op_id !== "string" || !/^[\w-]{16,64}$/.test(body.op_id)) return reply({ error: "bad_request" }, 400);
        if (body.website) return reply({ ok: true });
        const at = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare("INSERT OR IGNORE INTO support_threads (participant, created_at, updated_at, status) VALUES (?, ?, ?, 'new')").bind(participant, at, at),
          env.DB.prepare("INSERT OR IGNORE INTO support_messages (participant, created_at, author, text, op_id) VALUES (?, ?, 'visitor', ?, ?)").bind(participant, at, text, body.op_id),
          env.DB.prepare("UPDATE support_threads SET updated_at = ?, status = 'new' WHERE participant = ? AND changes() = 1").bind(at, participant),
        ]);
        // נכתב דרך עוזר AI ⇐ סימון במסך הניהול (שם העוזר משרת ההשתתפות, לא מהבקשה)
        if (typeof access.via === "string" && access.via)
          await env.DB.prepare("INSERT OR IGNORE INTO support_message_via (message_id, via) SELECT id, ? FROM support_messages WHERE participant = ? AND op_id = ?").bind(access.via.slice(0, 60), participant, body.op_id).run();
        kick();
      }
      return reply({ ok: true, thread: await supportThread(env, participant) });
    }

    // ---- מסכים מוסתרים (הכרעת בעלים 28.10.2026): לכל מסך off / admins / all; הקריאה פתוחה, השינוי רק למנהל (/admin/screens)
    if (request.method === "GET" && url.pathname === "/screens") {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE name = 'screens'").first();
      return reply({ ok: true, screens: row ? JSON.parse(row.value) : {} });
    }
    // ---- ממשק ניהול: מפתח ב-Authorization: Bearer; במאגר רק הגיבוב שלו (admin_keys). שיחות תמיכה, תשובות ומספרים.
    if (url.pathname.startsWith("/admin/")) {
      const key = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
      let ok = key.length >= 32 && (await env.DB.prepare("SELECT 1 AS x FROM admin_keys WHERE hash = ?").bind(await sha256(key)).first());
      // חשבון מנהל (הכרעת בעלים 9.10.2026): שרת ההשתתפות מאשר שהסשן שייך למנהל
      let agent = null;
      if (!ok && key.length >= 32 && env.CROWD) {
        const who = await env.CROWD.fetch(new Request("https://crowd.internal/admin/whoami", { headers: { "x-admin-key": key } })).then(async (r) => (r.ok ? await r.json().catch(() => ({})) : null), () => null);
        ok = !!who;
        agent = who?.agent ?? null;
      }
      if (!ok) return reply({ ok: false, error: "unauthorized" }, 401);
      // מנהל דרך עוזר AI (שרת ה-MCP; הכרעת בעלים 12.10.2026): קריאת הפניות, תשובה, טיוטות ושחרור השהיה — כמו במסך הניהול.
      // מפתח ה-AI — רק במסך הניהול עצמו (סוד לא עובר בשיחה עם עוזר).
      if (agent && url.pathname === "/admin/ai-key" && request.method !== "GET") return reply({ ok: false, error: "assistant_not_allowed" }, 403);
      const crowd = (path, init = {}) => env.CROWD ? env.CROWD.fetch(new Request("https://crowd.internal" + path, { ...init, headers: { "x-admin-key": key, "content-type": "application/json" } })).then((r) => r.json()).catch(() => null) : Promise.resolve(null);
      // דשבורד הסטטיסטיקה (הכרעת בעלים 28.10.2026): המונים של שרת ההערות + של שרת ההשתתפות, באותן שעות
      if (request.method === "GET" && url.pathname === "/admin/series") {
        const now = Date.now(), buckets = statsBuckets(now);
        const mine = Object.entries(await feedbackStatEvents(env.DB, AUTO)).map(([k, e]) => statSeries(k, e, buckets, now));
        const theirs = await crowd(`/admin/series?now=${now}`);
        // סרטונים: חשבונות (שרת ההשתתפות) + דפדפנים לא מחוברים (כאן) — סדרה אחת
        const by = new Map((theirs?.series || []).map((x) => [x.key, x]));
        const add = (a, b) => (b ? { key: a.key, total: a.total + b.total, today: a.today + b.today, points: a.points.map((v, i) => v + (b.points[i] ?? b.points[b.points.length - 1] ?? 0)) } : a);
        const merged = mine.map((x) => (x.key === "videoGuessAnon" ? add({ ...x, key: "videoGuess" }, by.get("videoGuess")) : x.key === "videoResultsAnon" ? add({ ...x, key: "videoResults" }, by.get("videoResults")) : x));
        for (const [k, x] of by) if (k !== "videoGuess" && k !== "videoResults") merged.push(x);
        return reply({ ok: true, buckets: buckets.map((t) => new Date(t).toISOString()), series: merged, crowd: !!theirs });
      }
      if (request.method === "GET" && url.pathname === "/admin/data") {
        const since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
        const { results: notes } = await env.DB.prepare("SELECT f.id, f.created_at, f.topic, f.text, f.page, f.status, COALESCE(ft.root_id, f.id) AS root FROM feedback f LEFT JOIN feedback_threads ft ON ft.feedback_id = f.id WHERE f.text NOT LIKE ?1 AND f.id NOT IN (SELECT feedback_id FROM feedback_adopted) ORDER BY f.created_at DESC LIMIT 300").bind(AUTO + "%").all();
        const { results: msgs } = await env.DB.prepare("SELECT feedback_id, author, text, created_at FROM messages WHERE feedback_id IN (SELECT id FROM feedback WHERE text NOT LIKE ?1 AND id NOT IN (SELECT feedback_id FROM feedback_adopted) ORDER BY created_at DESC LIMIT 300) ORDER BY created_at, id").bind(AUTO + "%").all();
        // נפילות נספרות רק מאז סימון האיפוס (counter_marks.failures_from); ההודעות עצמן נשמרות. בלי סימון — מהתחלה.
        // מוני האבחון (חסימה מלאה, עקיפה, בלי תשובה) — פחות תמונת המצב שנשמרה באיפוס (counter_baseline); הערכים בטבלת hits נשמרים.
        const mark = await env.DB.prepare("SELECT value FROM counter_marks WHERE name = 'failures_from'").first().catch(() => null);
        const failuresFrom = mark?.value || "";
        const { results: days } = await env.DB.prepare("SELECT d.day, (SELECT COALESCE(SUM(count),0) FROM hits h WHERE h.day = d.day AND h.page NOT LIKE 'diag:%') AS visits, (SELECT COUNT(DISTINCT vid) FROM visitors v WHERE v.day = d.day) AS users, (SELECT COUNT(DISTINCT vid) FROM visitors v WHERE v.day = d.day AND v.page = '/guess') AS guessUsers, (SELECT COUNT(DISTINCT vid) FROM visitors v WHERE v.day = d.day AND v.page = '/community') AS communityUsers, (SELECT COALESCE(SUM(count),0) FROM hits h WHERE h.day = d.day AND h.page = 'diag:out-jdn') AS jdnClicks, MAX(0, (SELECT COALESCE(SUM(count),0) FROM hits h WHERE h.day = d.day AND h.page = 'diag:all-blocked') - (SELECT COALESCE(SUM(count),0) FROM counter_baseline b WHERE b.day = d.day AND b.page = 'diag:all-blocked')) AS blocked, MAX(0, (SELECT COALESCE(SUM(count),0) FROM hits h WHERE h.day = d.day AND h.page = 'diag:blind-sent') - (SELECT COALESCE(SUM(count),0) FROM counter_baseline b WHERE b.day = d.day AND b.page = 'diag:blind-sent')) AS blindSaved, MAX(0, (SELECT COALESCE(SUM(count),0) FROM hits h WHERE h.day = d.day AND h.page = 'diag:relay-saved') - (SELECT COALESCE(SUM(count),0) FROM counter_baseline b WHERE b.day = d.day AND b.page = 'diag:relay-saved')) AS relaySaved, (SELECT COUNT(*) FROM feedback f WHERE substr(f.created_at,1,10) = d.day AND f.text LIKE ?2 AND f.created_at >= ?3) AS autoFailures FROM (SELECT DISTINCT day FROM hits WHERE day >= ?1) d ORDER BY d.day DESC").bind(since, AUTO + "%", failuresFrom).all();
        const usage = await usageTotals(env.DB);
        const { results: embedRows } = await env.DB.prepare("SELECT page, SUM(count) AS n FROM hits WHERE page LIKE 'diag:embed:%' GROUP BY page").all().catch(() => ({ results: [] }));
        const embeds = (embedRows || []).map((r) => { const m = /^diag:embed:([^:]+):(view|copy)@(.+)$/.exec(r.page); return m && { screen: m[1], kind: m[2], host: m[3], n: r.n }; }).filter(Boolean);
        const { results: jdnHours } = await env.DB.prepare("SELECT substr(page, 14) AS hour, SUM(count) AS clicks FROM hits WHERE page LIKE 'diag:out-jdn@%' GROUP BY page ORDER BY page DESC").all().catch(() => ({ results: [] }));
        // מאז 27/10 22:00 (הכרעת בעלים 28.10.2026), לכל סוג סרטון
        const anonEvents = (await env.DB.prepare("SELECT vh, kind, mine, named FROM video_anon_events WHERE at >= '2026-10-27T20:00:00.000Z'").all().catch(() => null))?.results ?? [];
        const videoAnonRecent = Object.fromEntries(["data", "results"].map((k) => { const rows = anonEvents.filter((r) => r.kind === k), by = new Map(); for (const r of rows) { const x = by.get(r.vh) ?? { mine: 0, named: 0 }; by.set(r.vh, { mine: Math.max(x.mine, r.mine), named: Math.max(x.named, r.named) }); } const v = [...by.values()]; return [k, { makers: v.length, withGuess: v.filter((x) => x.mine).length, named: v.filter((x) => x.named).length, videos: rows.length }]; }));
        const videoAnon = await env.DB.prepare("SELECT COUNT(*) AS makers, COALESCE(SUM(mine),0) AS withGuess, COALESCE(SUM(named),0) AS named, COALESCE(SUM(videos),0) AS videos FROM video_anon").first().catch(() => null);
        const failuresAll = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE text LIKE ?1 AND created_at >= ?2").bind(AUTO + "%", failuresFrom).first();
        const threads = {};
        for (const n of notes || []) (threads[n.root] ??= { id: n.root, items: [] }).items.push({ kind: "note", id: n.id, author: "visitor", text: n.text, created_at: n.created_at, topic: n.topic, page: n.page, status: n.status });
        for (const m of msgs || []) {
          const root = (notes || []).find((n) => n.id === m.feedback_id)?.root ?? m.feedback_id;
          (threads[root] ??= { id: root, items: [] }).items.push({ kind: "message", author: m.author, text: m.text, created_at: m.created_at });
        }
        const list = Object.values(threads).map((t) => {
          t.items.sort((a, b) => a.created_at.localeCompare(b.created_at));
          const last = t.items[t.items.length - 1];
          return { ...t, updated_at: last.created_at, waiting: last.author === "visitor" };
        }).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        // fresh=1 = כפתור הרענון: מספרי החשבונות מחושבים מחדש מיד (בלי זה — השמורים, עד שעה)
        const legacy = await crowd(url.searchParams.get("fresh") === "1" ? "/admin/support?fresh=1" : "/admin/support");
        for (const thread of legacy?.threads || []) await importSupport(env, thread.participant, thread);
        const { results: accountThreads } = await env.DB.prepare("SELECT participant, status, created_at, updated_at FROM support_threads ORDER BY updated_at DESC").all();
        const local = [];
        for (const thread of accountThreads || []) local.push({ participant: thread.participant, ...(await supportThread(env, thread.participant)) });
        const { results: drafts } = await env.DB.prepare("SELECT id, kind, target, text, reason, created_at FROM drafts ORDER BY created_at").all().catch(() => ({ results: [] }));
        // ריצה אחרונה של הסשן המרוכז: הסשן רושם את עצמו בסוף כל ריצה (docs/נוהל-הערות.md)
        const agentRun = await env.DB.prepare("SELECT value FROM settings WHERE name = 'agent_last_run'").first().catch(() => null);
        const { results: heldRows } = await env.DB.prepare("SELECT kind, target, reason, created_at FROM held").all().catch(() => ({ results: [] }));
        return reply({ ok: true, agentLastRun: agentRun?.value ?? null, held: heldRows || [], drafts: drafts || [], days: days || [], jdnHours: jdnHours || [], embeds, totalVisitors: usage.totalVisitors, totalVisits: usage.totalVisits, videoAnon: videoAnon ?? { makers: 0, withGuess: 0, named: 0, videos: 0 }, videoAnonRecent, failures: { since: failuresFrom || null, total: failuresAll?.n ?? 0 }, feedback: list, support: { stats: legacy?.stats ?? {}, threads: local }, accountStatsAvailable: !!legacy?.stats });
      }
      // דשבורד ההשערות (בלי מזהים), אישור השערות חריגות ורשימות הקבוצות — נשמרים בשרת ההשתתפות; כאן רק העברה עם מפתח הניהול
      if (url.pathname === "/admin/guesses" || url.pathname === "/admin/guesses/decide" || url.pathname === "/admin/blocs" || /^\/admin\/groups(\/(import|upload|upload\/continue|delete|managers|stats|link|link-stats|link-members|image))?$/.test(url.pathname)) {
        if (!env.CROWD) return reply({ ok: false, error: "offline" }, 503);
        const res = await env.CROWD.fetch(new Request("https://crowd.internal" + url.pathname, { method: request.method, headers: { "x-admin-key": key, "content-type": "application/json" }, body: request.method === "POST" ? await request.text() : undefined }));
        return new Response(await res.text(), { status: res.status, headers });
      }
      if (request.method === "POST" && url.pathname === "/admin/reply") {
        let b = {};
        try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
        const text = String(b.text || "").trim().slice(0, 4000);
        if (!text) return reply({ ok: false, error: "empty" }, 400);
        if (b.kind === "support") return (await teamReply(env, "support", b.id, text)) ? reply({ ok: true }) : reply({ ok: false, error: "not found" }, 404);
        if (!Number.isInteger(Number(b.id))) return reply({ ok: false }, 400);
        await teamReply(env, "feedback", b.id, text);
        return reply({ ok: true });
      }
      // ---- טיוטות: אישור (בנוסח שנערך, אם נערך) מפרסם כתשובת צוות ומוחק את הטיוטה; מחיקה בלבד — בלי פרסום
      if (request.method === "POST" && (url.pathname === "/admin/draft/approve" || url.pathname === "/admin/draft/delete")) {
        let b = {};
        try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
        const draft = await env.DB.prepare("SELECT id, kind, target, text FROM drafts WHERE id = ?").bind(Number(b.id)).first();
        if (!draft) return reply({ ok: false, error: "not found" }, 404);
        if (url.pathname === "/admin/draft/approve") {
          const text = String(b.text ?? draft.text).trim().slice(0, 4000);
          if (!text) return reply({ ok: false, error: "empty" }, 400);
          if (!(await teamReply(env, draft.kind, draft.target, text, true, true))) return reply({ ok: false, error: "not found" }, 404);
        }
        await env.DB.prepare("DELETE FROM drafts WHERE id = ?").bind(draft.id).run();
        return reply({ ok: true });
      }
      // ---- אישור משתתף בהשהיה: מכאן תשובות אליו שוב יכולות להתפרסם מיד
      if (request.method === "POST" && url.pathname === "/admin/release") {
        let b = {};
        try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
        await env.DB.prepare("DELETE FROM held WHERE kind = ? AND target = ?").bind(String(b.kind || ""), String(b.target ?? "")).run();
        return reply({ ok: true });
      }
      if (url.pathname === "/admin/screens") {
        if (request.method === "POST") {
          if (agent) return reply({ ok: false, error: "assistant_not_allowed" }, 403);
          let b = {};
          try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
          const screens = b && typeof b.screens === "object" && !Array.isArray(b.screens) ? b.screens : null;
          if (!screens || Object.keys(screens).length > 20 || Object.entries(screens).some(([k, v]) => !/^[a-z0-9-]{1,30}$/.test(k) || !["off", "admins", "all"].includes(v))) return reply({ ok: false, error: "bad_screens" }, 400);
          await env.DB.prepare("INSERT INTO settings (name, value, updated_at) VALUES ('screens', ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(JSON.stringify(screens), new Date().toISOString()).run();
        }
        const row = await env.DB.prepare("SELECT value FROM settings WHERE name = 'screens'").first();
        return reply({ ok: true, screens: row ? JSON.parse(row.value) : {} });
      }
      // ---- מפתח AI: נשמר מוצפן, ולעולם אינו מוחזר. GET = האם מוגדר (ממסך הניהול או כסוד השרת AI_API_KEY)
      if (url.pathname === "/admin/ai-key") {
        if (request.method === "POST") {
          let b = {};
          try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
          const at = new Date().toISOString();
          if (b.mode !== undefined && b.key === undefined) {
            // מצב תשובות אוטומטיות: auto = מפרסם כשהכול עומד בנוהל · drafts = הכול טיוטה לאישור (מתג עצירה)
            if (b.mode !== "auto" && b.mode !== "drafts") return reply({ ok: false, error: "bad_mode" }, 400);
            await env.DB.prepare("INSERT INTO settings (name, value, updated_at) VALUES ('ai_mode', ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(b.mode, at).run();
          } else {
            if (b.key === null) {
              await env.DB.prepare("DELETE FROM settings WHERE name = 'ai_key'").run();
            } else {
              const value = String(b.key || "").trim();
              if (value.length < 20 || value.length > 400 || /\s/.test(value)) return reply({ ok: false, error: "bad_key" }, 400);
              const packed = await sealKey(env, value);
              if (!packed) return reply({ ok: false, error: "no_secret" }, 503);
              await env.DB.prepare("INSERT INTO settings (name, value, updated_at) VALUES ('ai_key', ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(packed, at).run();
            }
            // מפתח חדש או נמחק ⇐ הבדיקה הקודמת אינה תקפה; הריצה הבאה בודקת מחדש
            await env.DB.prepare("DELETE FROM settings WHERE name = 'ai_status'").run();
          }
        }
        const { results: rows } = await env.DB.prepare("SELECT name, value, updated_at FROM settings WHERE name IN ('ai_key', 'ai_status', 'ai_mode')").all();
        const by = Object.fromEntries((rows || []).map((r) => [r.name, r]));
        let status = null;
        try { status = by.ai_status ? JSON.parse(by.ai_status.value) : null; } catch { /* סטטוס פגום — כמו שאין */ }
        return reply({ ok: true, admin: by.ai_key ? { updated_at: by.ai_key.updated_at } : null, server: !!env.AI_API_KEY, mode: by.ai_mode?.value === "drafts" ? "drafts" : "auto", status });
      }
      return reply({ ok: false }, 404);
    }

    // ---- בדיקת חיבור (בלי מאגר)
    if (url.pathname === "/ping") return reply({ ok: true });

    // ---- קריאת שיחה
    if (request.method === "GET" && url.pathname === "/thread") {
      const fb = await findThread(env, url.searchParams.get("t"));
      if (!fb) return reply({ ok: false, error: "not found" }, 404);
      const members = "SELECT feedback_id FROM feedback_threads WHERE root_id = ?1 UNION SELECT ?1";
      const { results: notes } = await env.DB.prepare(`SELECT id, created_at, topic, text, status FROM feedback WHERE id IN (${members}) ORDER BY created_at, id`).bind(fb.id).all();
      const { results: rows } = await env.DB.prepare(`SELECT m.author, m.text, m.created_at, (a.message_id IS NOT NULL) AS ai FROM messages m LEFT JOIN team_ai a ON a.kind = 'feedback' AND a.message_id = m.id WHERE m.feedback_id IN (${members}) ORDER BY m.created_at, m.id`).bind(fb.id).all();
      const results = (rows || []).map(({ ai, ...m }) => (ai ? { ...m, ai: true } : m));
      const first = notes[0] ?? fb;
      const messages = [...notes.slice(1).map((n) => ({ author: "visitor", text: n.text, created_at: n.created_at })), ...(results || [])]
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      return reply({ ok: true, topic: first.topic, text: first.text, created_at: first.created_at, status: fb.status, messages });
    }
    if (request.method !== "POST") return reply({ ok: false }, 405);

    // ---- סיווג כשל חיבור: מונה בלבד
    if (url.pathname === "/diag") {
      let kind = "";
      try {
        kind = String((await request.json()).kind || "");
      } catch {
        return reply({ ok: false }, 400);
      }
      if (!DIAG_KINDS.has(kind) && !PROBE_KIND.test(kind)) return reply({ ok: false }, 400);
      const day = new Date().toISOString().slice(0, 10);
      await env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, "diag:" + kind).run();
      if (HOURLY_DIAG.has(kind)) await env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, `diag:${kind}@${hourKey(Date.now())}`).run();
      // לחיצות JDN גם לפי שעה בשעון ישראל (בקשת בעלים 27.10.2026): "diag:out-jdn@YYYY-MM-DD HH"
      if (kind === "out-jdn") {
        const hour = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).format(new Date());
        await env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, "diag:out-jdn@" + hour).run();
      }
      return reply({ ok: true });
    }

    // ---- סרטון נוצר אצל גולש לא מחובר (הכרעת בעלים 26.10.2026): רק גיבוב מזהה הדפדפן, מונה ושני סימונים
    if (url.pathname === "/video" && request.method === "POST") {
      let b;
      try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
      const v = String(b?.v || "");
      if (!/^[A-Za-z0-9_-]{16,32}$/.test(v)) return reply({ ok: false }, 400);
      const vh = (await sha256(`${v}|elections26-v`)).slice(0, 24), day = new Date().toISOString().slice(0, 10);
      const mine = b.mine === true ? 1 : 0, named = mine && b.named === true ? 1 : 0;
      const kind = b.kind === "results" ? "results" : "data";
      await env.DB.prepare("INSERT INTO video_anon_events (vh, kind, mine, named, at) VALUES (?, ?, ?, ?, ?)").bind(vh, kind, mine, named, new Date().toISOString()).run();
      // המונה המצטבר (מאז 26/10) — סרטון הנתונים בלבד, כמו קודם
      if (kind === "results") return reply({ ok: true });
      await env.DB.prepare("INSERT INTO video_anon (vh, videos, mine, named, first_day, last_day) VALUES (?, 1, ?, ?, ?, ?) ON CONFLICT(vh) DO UPDATE SET videos = MIN(videos + 1, 1000), mine = MAX(mine, excluded.mine), named = MAX(named, excluded.named), last_day = excluded.last_day")
        .bind(vh, mine, named, day, day).run();
      return reply({ ok: true });
    }

    // ---- הטמעות (הכרעת בעלים 28.10.2026): צפייה בחלון מוטמע או העתקת קוד ההטמעה, לפי מסך ושם האתר המארח בלבד (בלי כתובת העמוד ובלי זהות)
    if (url.pathname === "/embed-hit") {
      let b;
      try { b = await request.json(); } catch { return reply({ ok: false }, 400); }
      const screen = String(b?.screen || ""), kind = String(b?.kind || "");
      if (!EMBED_SCREENS.has(screen) || !["view", "copy"].includes(kind)) return reply({ ok: false }, 400);
      const host = embedHost(b?.host);
      const day = new Date().toISOString().slice(0, 10);
      await env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, `diag:embed:${screen}:${kind}@${host}`).run();
      return reply({ ok: true });
    }

    // ---- מונה כניסות: רק עמודים מוכרים, ונשמר רק המספר ליום ולעמוד
    if (url.pathname === "/hit") {
      let page = "";
      let v = "";
      let b0 = {};
      try {
        const b = await request.json();
        b0 = b;
        page = String(b.page || "");
        v = String(b.v || "");
      } catch {
        return reply({ ok: false }, 400);
      }
      if (!HIT_PAGES.has(page)) return reply({ ok: false }, 400);
      const day = new Date().toISOString().slice(0, 10);
      // דשבורד הסטטיסטיקה (28.10.2026): כניסות עמוד גם לפי שעה, ובנפרד — כניסות עם חשבון (u = יש בדפדפן חשבון באתר). מונה בלבד
      const hk = hourKey(Date.now()), withAccount = b0.u === 1;
      const vid = await dayKey(env, `${request.headers.get("cf-connecting-ip") || "unknown"}|${request.headers.get("user-agent") || ""}`);
      const stmts = [
        env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, page),
        env.DB.prepare("INSERT OR IGNORE INTO visitors (day, vid, page) VALUES (?, ?, ?)").bind(day, vid, page),
        env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, "diag:hit@" + hk),
        // כניסות לכל מסך בנפרד, לפי שעה (הכרעת בעלים 28.10.2026): "diag:hp:<מסך>@<שעה>"
        env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, `diag:hp:${page}@${hk}`),
      ];
      if (withAccount) stmts.push(env.DB.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").bind(day, "diag:hit-u@" + hk));
      if (/^[A-Za-z0-9_-]{16,32}$/.test(v)) {
        const vh = (await sha256(`${v}|elections26-v`)).slice(0, 24);
        stmts.push(
          // דפדפן חדש — גם בשעתו (לפני הרישום ב-visitors_all, כדי שדפדפן ותיק לא ייספר כחדש)
          env.DB.prepare("INSERT OR IGNORE INTO browser_first (vh, at) SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM visitors_all WHERE vh = ?1)").bind(vh, new Date().toISOString()),
          env.DB.prepare("INSERT INTO visitors_all (vh, first_day, last_day) VALUES (?, ?, ?) ON CONFLICT(vh) DO UPDATE SET last_day = excluded.last_day")
            .bind(vh, day, day),
        );
      }
      await env.DB.batch(stmts);
      return reply({ ok: true });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return reply({ ok: false, error: "bad json" }, 400);
    }
    if (body.website) return reply({ ok: true }); // מלכודת
    // כל אסימון מוכיח בעלות בשיחה שלו; אין שימוש ב-IP או בדמיון בטקסט לאיחוד.
    if (url.pathname === "/merge") {
      if (!Array.isArray(body.tokens) || body.tokens.length < 2 || body.tokens.length > 20 || body.tokens.some((t) => typeof t !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(t)))
        return reply({ ok: false, error: "bad tokens" }, 400);
      const tokens = [...new Set(body.tokens)];
      const hashes = await Promise.all(tokens.map(sha256));
      const placeholders = hashes.map(() => "?").join(",");
      const found = await env.DB.prepare(`SELECT id FROM feedback WHERE token_hash IN (${placeholders})`).bind(...hashes).all();
      if (found.results.length !== hashes.length) return reply({ ok: false, error: "not found" }, 404);
      // הפתרון של הקבוצות נעשה בתוך האצווה האטומית, גם כששתי בקשות איחוד חופפות.
      const roots = `SELECT ft.root_id FROM feedback_threads ft JOIN feedback f ON f.id = ft.feedback_id WHERE f.token_hash IN (${placeholders})`;
      await env.DB.batch([
        env.DB.prepare(`INSERT OR IGNORE INTO feedback_threads (feedback_id, root_id) SELECT id, id FROM feedback WHERE token_hash IN (${placeholders})`).bind(...hashes),
        env.DB.prepare(`UPDATE feedback SET status = CASE WHEN EXISTS (SELECT 1 FROM feedback WHERE id IN (${roots}) AND status = 'new') THEN 'new' WHEN NOT EXISTS (SELECT 1 FROM feedback WHERE id IN (${roots}) AND status != 'closed') THEN 'closed' ELSE 'answered' END WHERE id = (SELECT MIN(root_id) FROM (${roots}))`).bind(...hashes, ...hashes, ...hashes),
        env.DB.prepare(`UPDATE feedback_threads SET root_id = (SELECT MIN(root_id) FROM (${roots})) WHERE root_id IN (${roots})`).bind(...hashes, ...hashes),
      ]);
      return reply({ ok: true, token: tokens[0] });
    }
    // ---- ממסר שמירה: כששני המסלולים לשרת ההשתתפות נכשלו ברשת, הדפדפן שולח את אותה בקשה כאן, באותה צורה כמו דיווח כשל
    //      (הכרעת בעלים 8.10.2026). d = base64 של {path, method, token, body}; מועבר לשרת ההשתתפות כבקשה רגילה, עם אותם כללים.
    if (url.pathname === "/relay") {
      if (!env.CROWD) return reply({ error: "offline" }, 503);
      let r;
      try {
        r = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(String(body.d || "")), (c) => c.charCodeAt(0))));
      } catch {
        return reply({ error: "bad relay" }, 400);
      }
      if (typeof r.path !== "string" || !RELAY_PATHS.has(r.path.split("?")[0]) || !["GET", "POST"].includes(r.method)) return reply({ error: "bad relay" }, 400);
      const headers = { "cf-connecting-ip": request.headers.get("cf-connecting-ip") || "", origin: request.headers.get("origin") || "" };
      if (typeof r.token === "string" && r.token) headers.authorization = `Bearer ${r.token}`;
      if (r.body !== undefined) headers["content-type"] = "application/json";
      const res = await env.CROWD.fetch(new Request(new URL(r.path, "https://crowd.internal"), { method: r.method, headers, body: r.body === undefined ? undefined : JSON.stringify(r.body) }));
      return new Response(await res.text(), { status: res.status, headers: { ...cors(env, request.headers.get("origin")), "content-type": "application/json" } });
    }
    // ---- דיווח כשל חיבור אוטומטי: לוג טכני בלבד (הדפדפן כבר הסיר אסימונים, סיסמאות וכתובות אישיות)
    if (url.pathname === "/autoreport") {
      const log = typeof body.log === "string" ? body.log.slice(0, 16000) : "";
      if (!log) return reply({ ok: false, error: "empty" }, 400);
      const akey = await dayKey(env, request.headers.get("cf-connecting-ip") || "unknown");
      const day = new Date().toISOString().slice(0, 10);
      const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE day_key = ? AND created_at >= ? AND text LIKE ?").bind(akey, day, AUTO + "%").first();
      if ((sent?.n ?? 0) >= AUTO_PER_DAY) return reply({ ok: true, dropped: true });
      await env.DB.prepare("INSERT INTO feedback (created_at, topic, text, page, theme, day_key, token_hash, status) VALUES (?, 'other', ?, 'auto', '', ?, ?, 'new')")
        .bind(new Date().toISOString(), `${AUTO}\n${log}`, akey, await sha256(newToken()))
        .run();
      return reply({ ok: true });
    }
    const note = String(body.text || "").trim().slice(0, MAX_TEXT);
    if (!note) return reply({ ok: false, error: "empty" }, 400);
    // הלוג נפרד ממגבלת ההערה: אין חיתוך שקט של פרטי התקלה.
    if (body.diagnostic !== undefined && (typeof body.diagnostic !== "string" || body.diagnostic.length > 16000))
      return reply({ ok: false, error: "diagnostic too large" }, 413);
    const text = body.diagnostic ? `${note}\n\n--- לוג התקלה ---\n${body.diagnostic}` : note;
    const key = await dayKey(env, request.headers.get("cf-connecting-ip") || "unknown");
    const now = new Date().toISOString();

    // ---- הערה חדשה זהה שכבר נשלחה היום מאותו מקור: מחזירים "הצלחה" בלי לשמור (הגולש כבר קיבל קישור על הראשונה)
    if (url.pathname !== "/thread") {
      const dup = await env.DB.prepare("SELECT 1 AS d FROM feedback WHERE day_key = ? AND text = ? LIMIT 1").bind(key, text).first();
      if (dup) return reply({ ok: true, duplicate: true });
    }
    if ((await sentToday(env, key)) >= MAX_PER_DAY) return reply({ ok: false, error: "rate" }, 429);

    // ---- תגובת הגולש בשיחה
    if (url.pathname === "/thread") {
      const fb = await findThread(env, body.t);
      if (!fb) return reply({ ok: false, error: "not found" }, 404);
      // אותה תגובה בדיוק כמו האחרונה של הגולש בשיחה: לא נשמרת שוב
      const last = await env.DB.prepare("SELECT text FROM messages WHERE feedback_id = ? AND author = 'visitor' ORDER BY id DESC LIMIT 1").bind(fb.id).first();
      if ((last?.text ?? fb.text) === text) return reply({ ok: true, duplicate: true });
      await env.DB.batch([
        env.DB.prepare("INSERT INTO messages (feedback_id, created_at, author, text, day_key) VALUES (?, ?, 'visitor', ?, ?)")
          .bind(fb.id, now, text, key),
        env.DB.prepare("UPDATE feedback SET status = 'new' WHERE id = ?").bind(fb.id),
      ]);
      kick();
      return reply({ ok: true });
    }

    // ---- הערה חדשה
    const topic = TOPICS.has(body.topic) ? body.topic : "other";
    const token = newToken();
    await env.DB.prepare(
      "INSERT INTO feedback (created_at, topic, text, page, theme, day_key, token_hash, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'new')",
    )
      .bind(now, topic, text, String(body.page || "").slice(0, 120), String(body.theme || "").slice(0, 20), key, await sha256(token))
      .run();
    kick();
    return reply({ ok: true, token });
  },

  // תשובות אוטומטיות לשאלות ותאוריות (lib/autoReply.js; הכרעת בעלים 14.10.2026). כל כשל נשמר כסטטוס במסך הניהול ואינו מפיל דבר.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runAutoReplies(env, { teamReply }).catch(() => null));
  },
};
