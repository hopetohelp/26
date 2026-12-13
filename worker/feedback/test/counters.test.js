import { beforeEach, expect, it } from "vitest";
import feedback from "../index.js";
import { fakeD1 } from "../../crowd/test/fakeD1.js";
import { sha256 } from "../../crowd/lib/crypto.js";

const origin = "https://hopetohelp.github.io";
const admin = "b".repeat(40);
const AUTO = "[כשל חיבור אוטומטי]";
let env;
const data = async () => (await feedback.fetch(new Request("https://w.example/admin/data", { headers: { origin, authorization: `Bearer ${admin}` } }), env)).json();
const note = (at, text) => env.DB.raw.prepare("INSERT INTO feedback (created_at, topic, text, day_key) VALUES (?, 'other', ?, 'k')").run(at, text);

beforeEach(async () => {
  env = { DB: fakeD1(new URL("../schema.sql", import.meta.url)), ALLOWED_ORIGIN: origin, CROWD: { fetch: async request => new Response(JSON.stringify(new URL(request.url).pathname === "/usage" ? { totalUsers: 0 } : { stats: {}, threads: [] })) } };
  await env.DB.prepare("INSERT INTO admin_keys (hash, created_at) VALUES (?, ?)").bind(await sha256(admin), "2026-10-01").run();
});

it("נפילות נספרות רק מאז סימון האיפוס, וההודעות הישנות נשמרות", async () => {
  const from = env.DB.raw.prepare("SELECT value FROM counter_marks WHERE name = 'failures_from'").get().value;
  note("2026-10-11T10:00:00.000Z", `${AUTO} לפני האיפוס`);
  note("2026-10-11T10:05:00.000Z", `${AUTO} לפני האיפוס 2`);
  note("2099-01-01T00:00:00.000Z", `${AUTO} אחרי האיפוס`);
  note("2099-01-01T00:00:00.000Z", "הערה רגילה של גולש");
  const r = await data();
  expect(r.failures).toEqual({ since: from, total: 1 });
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM feedback WHERE text LIKE ?").get(`${AUTO}%`).n).toBe(3);
});

it("איפוס נוסף = עדכון הסימון; בלי סימון סופרים מההתחלה", async () => {
  note("2026-10-11T10:00:00.000Z", `${AUTO} ישנה`);
  env.DB.raw.prepare("UPDATE counter_marks SET value = '2026-10-11T10:00:01.000Z' WHERE name = 'failures_from'").run();
  expect((await data()).failures.total).toBe(0);
  env.DB.raw.prepare("DELETE FROM counter_marks").run();
  expect((await data()).failures).toEqual({ since: null, total: 1 });
});

it("סך הכניסות מתעלם ממוני האבחון", async () => {
  env.DB.raw.prepare("INSERT INTO hits (day, page, count) VALUES ('2026-10-11', '/', 5), ('2026-10-11', 'diag:all-blocked', 7)").run();
  expect((await data()).totalVisits).toBe(5);
});

it("מוני האבחון בשורת הנפילות מוצגים בהפרש מתמונת המצב של האיפוס; ב-hits נשארים המלאים", async () => {
  const day = new Date().toISOString().slice(0, 10);
  env.DB.raw.prepare("INSERT INTO hits (day, page, count) VALUES (?, '/', 3), (?, 'diag:blind-sent', 1162), (?, 'diag:all-blocked', 4)").run(day, day, day);
  env.DB.raw.prepare("INSERT INTO counter_baseline (day, page, count) VALUES (?, 'diag:blind-sent', 1162), (?, 'diag:all-blocked', 4)").run(day, day);
  const before = (await data()).days.find((d) => d.day === day);
  expect([before.blindSaved, before.blocked, before.relaySaved]).toEqual([0, 0, 0]);
  env.DB.raw.prepare("UPDATE hits SET count = count + 2 WHERE page = 'diag:blind-sent'").run();
  expect((await data()).days.find((d) => d.day === day).blindSaved).toBe(2);
  expect(env.DB.raw.prepare("SELECT count FROM hits WHERE page = 'diag:blind-sent'").get().count).toBe(1164);
});

it("המונים הציבוריים זהים לניהול, אינם כוללים אבחון ואינם חושפים פרטי גולשים", async () => {
  env.DB.raw.prepare("INSERT INTO hits (day,page,count) VALUES ('2026-10-20','/',4), ('2026-10-21','/polls',3), ('2026-10-21','diag:all-ok',99)").run();
  env.DB.raw.prepare("INSERT INTO visitors_all VALUES ('secret-hash-a','2026-10-20','2026-10-21'), ('secret-hash-b','2026-10-21','2026-10-21')").run();
  const r = await feedback.fetch(new Request("https://w.example/usage", { headers: { origin } }), env);
  expect(r.status).toBe(200);
  expect(r.headers.get("access-control-allow-origin")).toBe(origin);
  expect(r.headers.get("cache-control")).toContain("max-age=60");
  const out = await r.json();
  expect(Object.keys(out).sort()).toEqual(["publishedAt", "totalUsers", "totalVisitors"]);
  expect(out).toMatchObject({ totalUsers: 0, totalVisitors: 2 });
  expect(Number.isFinite(Date.parse(out.publishedAt))).toBe(true);
  expect(await data()).toMatchObject({ totalVisitors: out.totalVisitors, totalVisits: 7 });
});

it("מאגר ריק הוא אפס אמיתי; כשל מאגר מחזיר אי-זמינות ולא אפס", async () => {
  const request = () => new Request("https://w.example/usage");
  expect(await (await feedback.fetch(request(), env)).json()).toMatchObject({ totalUsers: 0, totalVisitors: 0 });
  const broken = { ...env, DB: { prepare() { throw new Error("offline"); } } };
  const response = await feedback.fetch(request(), broken);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable" });
});

it("אותו דפדפן נספר פעם אחת ומשאיר את כל הצפיות; דפדפן נוסף מוסיף משתמש", async () => {
  const hit = (page, v) => feedback.fetch(new Request("https://w.example/hit", { method: "POST", body: JSON.stringify({ page, v }) }), env);
  await hit("/", "a".repeat(22));
  await hit("/polls", "a".repeat(22));
  await hit("/", "b".repeat(22));
  await hit("/", ""); // אחסון חסום: צפייה בלי משתמש ייחודי
  const response = await feedback.fetch(new Request("https://w.example/usage"), env);
  expect(await response.json()).toMatchObject({ totalUsers: 0, totalVisitors: 2 });
  expect(await data()).toMatchObject({ totalVisitors: 2, totalVisits: 4 });
});

it("חמשת המסכים שנוספו (מגמות, AI, אזור אישי, תמיכה, הערות) נספרים; כתובת לא מוכרת נדחית", async () => {
  const hit = (page) => feedback.fetch(new Request("https://w.example/hit", { method: "POST", body: JSON.stringify({ page, v: "c".repeat(22) }) }), env);
  for (const p of ["/trends", "/ai", "/account", "/support", "/feedback"]) expect((await hit(p)).status).toBe(200);
  expect((await hit("/feedback/secret-token")).status).toBe(400);
});

it("מספר החשבונות מגיע משרת ההתחברות, וכשל שלו אינו מוצג כאפס", async () => {
  env.CROWD.fetch = async () => new Response(JSON.stringify({ totalUsers: 17 }));
  const request = () => new Request("https://w.example/usage");
  expect(await (await feedback.fetch(request(), env)).json()).toMatchObject({ totalUsers: 17 });
  env.CROWD.fetch = async () => new Response("offline", { status: 503 });
  expect((await feedback.fetch(request(), env)).status).toBe(503);
});

it("סרטון הנתונים לגולש לא מחובר: גיבוב בלבד, כל דפדפן פעם אחת, 'כתב שם' רק עם 'הוסיף ניחוש'", async () => {
  const post = (b) => feedback.fetch(new Request("https://w.example/video", { method: "POST", headers: { origin }, body: JSON.stringify(b) }), env);
  const a = "a".repeat(22), b = "b".repeat(22);
  expect((await post({ v: a, mine: true, named: true })).status).toBe(200);
  await post({ v: a, mine: false });
  await post({ v: b, mine: false, named: true });
  expect((await post({ v: "short", mine: true })).status).toBe(400);
  expect((await data()).videoAnon).toEqual({ makers: 2, withGuess: 1, named: 1, videos: 3 });
  // המזהה עצמו לא נשמר
  expect(JSON.stringify(env.DB.raw.prepare("SELECT * FROM video_anon").all())).not.toContain(a);
});

it("דשבורד הסטטיסטיקה: כניסות עמוד, עם חשבון, דפדפנים חדשים ותמונות — בלי כפילות בין היומי לשעתי", async () => {
  const post = (path, body) => feedback.fetch(new Request("https://w.example" + path, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }), env);
  env.DB.raw.prepare("INSERT INTO hits (day, page, count) VALUES ('2026-10-20', '/', 10)").run();
  env.DB.raw.prepare("INSERT INTO visitors_all (vh, first_day, last_day) VALUES ('old', '2026-10-20', '2026-10-20')").run();
  const v = "a".repeat(20);
  await post("/hit", { page: "/", v, u: 1 });
  await post("/hit", { page: "/", v, u: 0 });
  await post("/diag", { kind: "img-guess" });
  await post("/diag", { kind: "img-changes" });
  const r = await (await feedback.fetch(new Request("https://w.example/admin/series", { headers: { origin, authorization: `Bearer ${admin}` } }), env)).json();
  const by = Object.fromEntries(r.series.map((x) => [x.key, x]));
  expect(by.pageHits.total).toBe(12);
  expect(by.pageHits.today).toBe(2);
  expect(by.pageHitsUser.total).toBe(1);
  expect(by.browsers.total).toBe(2);
  expect(by.browsers.today).toBe(1);
  expect(by.imgGuess.total).toBe(1);
  expect(by.imgChanges.total).toBe(1);
  expect(by.pageHits.points.at(-1)).toBe(12);
  // לכל מסך בנפרד: 10 ישנות (יומי) + 2 חדשות (שעתי), בלי כפילות
  expect(by["screen:/"].total).toBe(12);
  expect(by["screen:/"].today).toBe(2);
});

it("הטמעות: נשמרים רק המסך, הסוג ושם האתר, ומוצגים בנתוני הניהול", async () => {
  const hit = (b) => feedback.fetch(new Request("https://w.example/embed-hit", { method: "POST", headers: { origin: "https://26.hopetohelp.net" }, body: JSON.stringify(b) }), env);
  expect((await hit({ screen: "results-2026", kind: "view", host: "www.News.co.il" })).status).toBe(200);
  await hit({ screen: "results-2026", kind: "view", host: "news.co.il" });
  await hit({ screen: "changes", kind: "copy", host: "<script>" });
  expect((await hit({ screen: "changes-graphs", kind: "view", host: "news.co.il" })).status).toBe(200);
  expect((await hit({ screen: "polls", kind: "view" })).status).toBe(400);
  const r = await data();
  expect(r.embeds).toEqual(expect.arrayContaining([
    { screen: "results-2026", kind: "view", host: "news.co.il", n: 2 },
    { screen: "changes", kind: "copy", host: "unknown", n: 1 },
  ]));
  expect(r.totalVisits).toBe(0);
});

it("עמוד גרפי המעבר נספר ככניסה למסך", async () => {
  const hit = (page) => feedback.fetch(new Request("https://w.example/hit", { method: "POST", headers: { origin: "https://26.hopetohelp.net" }, body: JSON.stringify({ page }) }), env);
  expect((await hit("/flow-graphs")).status).toBe(200);
  expect((await hit("/not-a-screen")).status).toBe(400);
  expect(env.DB.raw.prepare("SELECT count FROM hits WHERE page = '/flow-graphs'").get().count).toBe(1);
});

it("המונה השמור (13.12.2026) מתעדכן בכל כניסה ודפדפן חדש, וזהה לספירה הישירה", async () => {
  const direct = () => env.DB.raw.prepare("SELECT (SELECT COUNT(*) FROM visitors_all) AS v, (SELECT COALESCE(SUM(count),0) FROM hits WHERE page NOT LIKE 'diag:%') AS h").get();
  const stored = () => env.DB.raw.prepare("SELECT visitors AS v, visits AS h FROM usage_totals WHERE id = 1").get();
  const hit = (day, page) => env.DB.raw.prepare("INSERT INTO hits (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1").run(day, page);
  const visitor = (vh, day) => env.DB.raw.prepare("INSERT INTO visitors_all (vh, first_day, last_day) VALUES (?, ?, ?) ON CONFLICT(vh) DO UPDATE SET last_day = excluded.last_day").run(vh, day, day);
  hit("2026-12-13", "/"); hit("2026-12-13", "/"); hit("2026-12-13", "/guess"); hit("2026-12-13", "diag:hit@x");
  visitor("a", "2026-12-13"); visitor("a", "2026-12-14"); visitor("b", "2026-12-14");
  env.DB.raw.prepare("DELETE FROM hits WHERE page = '/guess'").run();
  expect({ ...stored() }).toEqual({ ...direct() });
  expect({ ...stored() }).toEqual({ v: 2, h: 2 });
  expect((await data()).totalVisits).toBe(2);
});
