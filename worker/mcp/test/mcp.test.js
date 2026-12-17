// שרת ה-MCP מקצה לקצה: שרת ההשתתפות האמיתי (worker/crowd) מעל מאגר מזויף, ושרת ה-MCP מעל מאגר משלו.
// הנתונים הציבוריים — קובצי הנתונים הפתוחים, נבנים כאן מאותו קטלוג שהאתר מפרסם (src/lib/openData.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import crowdWorker, { resetDashboardCache } from "../../crowd/index.js";
import feedbackWorker from "../../feedback/index.js";
import { sha256 } from "../../crowd/lib/crypto.js";
import { fakeD1 } from "../../crowd/test/fakeD1.js";
import { seats as seatsPayload } from "../../crowd/test/helpers.js";
import mcp from "../index.js";
import { resetSiteCache } from "../lib/site.js";
import { resetSettingsCache } from "../lib/stats.js";
import { pkceChallenge } from "../lib/oauth.js";
import { validateAnswer, hasNumber } from "../lib/answer.js";
import { TOOLS } from "../lib/tools.js";
import { CARD_HTML } from "../lib/card.generated.js";
import { buildCardHtml } from "../card/template.mjs";
import { OPEN_FILES, buildFile, buildIndex, wrapExternal } from "../../../src/lib/openData.ts";
import { seatsFromPct } from "../../../src/lib/lawSeats.ts";

const SITE = "https://26.hopetohelp.net/";
const ISSUER = "https://mcp.example";
const SITE_FILES = new Map(OPEN_FILES.filter((f) => f.build).map((f) => [f.path, buildFile(f)]));
SITE_FILES.set("data/index.json", buildIndex(ISSUER));
SITE_FILES.set("dashboard.json", wrapExternal(OPEN_FILES.find((f) => f.path === "dashboard.json"), { publishedAt: "2026-10-05T09:00:00Z", participants: 0, open: false }));

let crowdEnv, feedbackEnv, env, t;
beforeEach(() => {
  resetDashboardCache();
  resetSiteCache();
  resetSettingsCache();
  t = Date.parse("2026-10-05T10:05:00Z");
  crowdEnv = { DB: fakeD1(), ALLOWED_ORIGIN: "https://hopetohelp.github.io", SITE_URL: SITE, IP_KEY: "ip-secret", DATA_KEY: "data-secret", NOW: () => t };
  feedbackEnv = { DB: fakeD1(new URL("../../feedback/schema.sql", import.meta.url)), ALLOWED_ORIGIN: "https://hopetohelp.github.io", IP_KEY: "fb-secret", CROWD: { fetch: (r) => crowdWorker.fetch(r, crowdEnv) } };
  crowdEnv.FEEDBACK = { fetch: (r) => feedbackWorker.fetch(r, feedbackEnv) };
  env = {
    DB: fakeD1(new URL("../schema.sql", import.meta.url)),
    SITE_URL: SITE, ALLOWED_ORIGIN: "https://hopetohelp.github.io", ISSUER,
    IP_KEY: "mcp-ip-secret", DATA_KEY: "mcp-data-secret", NOW: () => t,
    CROWD: { fetch: (req) => crowdWorker.fetch(req, crowdEnv) },
    FEEDBACK: { fetch: (req) => feedbackWorker.fetch(req, feedbackEnv) },
  };
  vi.stubGlobal("fetch", async (url) => {
    const path = String(url).replace(SITE, "");
    if (!SITE_FILES.has(path)) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(SITE_FILES.get(path)), { headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const req = (path, { method, body, headers = {}, form } = {}) =>
  mcp.fetch(new Request(ISSUER + path, {
    method: method ?? (body === undefined && form === undefined ? "GET" : "POST"),
    headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", "cf-connecting-ip": "9.9.9.9", ...headers },
    body: form ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  }), env);
const crowd = (path, { body, token } = {}) =>
  crowdWorker.fetch(new Request("https://c.example" + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin: "https://hopetohelp.github.io", "cf-connecting-ip": "5.5.5.5", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }), crowdEnv).then(async (r) => ({ status: r.status, data: await r.json() }));
let rid = 1;
const rpc = async (path, method, params, token) => {
  const r = await req(path, { body: { jsonrpc: "2.0", id: rid++, method, params }, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: r.status, data: r.status === 202 ? null : await r.json(), headers: r.headers };
};
const call = (path, name, args, token) => rpc(path, "tools/call", { name, arguments: args }, token);

/** משתמש באתר + חיבור עוזר מלא (הרשמה, אישור במסך באתר, PKCE) ⇐ {access, refresh, web} */
async function connect({ admin = false } = {}) {
  const reg = await crowd("/auth/register", { body: { email: `u${Math.random().toString(36).slice(2)}@example.com`, password: "a long pass phrase" } });
  const web = reg.data.token;
  if (admin) {
    const p = crowdEnv.DB.raw.prepare("SELECT participant FROM sessions WHERE token_hash = ?").get(await sha256(web)).participant;
    crowdEnv.DB.raw.prepare("INSERT INTO admins (participant, added_at) VALUES (?, ?)").run(p, "2026-10-01T00:00:00Z");
  }
  const client = await (await req("/register", { body: { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } })).json();
  const verifier = "v".repeat(50);
  const challenge = await pkceChallenge(verifier);
  const auth = await req(`/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz`);
  expect(auth.status).toBe(302);
  const loc = auth.headers.get("location");
  expect(loc.startsWith(`${SITE}#/connect?r=`)).toBe(true);
  const r = decodeURIComponent(loc.split("r=")[1]);
  // מסך "חיבור עוזר AI" באתר: מי מבקש ⇐ כניסת עוזר משרת ההשתתפות ⇐ אישור
  const info = await (await req(`/authorize/info?r=${encodeURIComponent(r)}`)).json();
  expect(info.client).toBe("Claude");
  const del = await crowd("/auth/delegate", { token: web, body: { client: info.client } });
  const ok = await (await req("/authorize/approve", { body: { r, agent: del.data.token, expiresAt: del.data.expiresAt }, headers: { origin: "https://hopetohelp.github.io" } })).json();
  const back = new URL(ok.redirect);
  expect(back.origin + back.pathname).toBe("https://claude.ai/api/mcp/auth_callback");
  expect(back.searchParams.get("state")).toBe("xyz");
  const tok = await (await req("/token", { form: { grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: client.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_verifier: verifier } })).json();
  expect(tok.token_type).toBe("Bearer");
  return { access: tok.access_token, refresh: tok.refresh_token, web, clientId: client.client_id };
}

describe("גילוי והתחברות (OAuth)", () => {
  it("מסמכי הגילוי, ו-401 עם הפניה אליהם בלי אסימון", async () => {
    const as = await (await req("/.well-known/oauth-authorization-server")).json();
    expect(as).toMatchObject({ issuer: ISSUER, code_challenge_methods_supported: ["S256"], registration_endpoint: `${ISSUER}/register` });
    const pr = await (await req("/.well-known/oauth-protected-resource/mcp")).json();
    expect(pr).toMatchObject({ resource: `${ISSUER}/mcp`, authorization_servers: [ISSUER] });
    const r = await rpc("/mcp", "initialize", {});
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("הזרימה המלאה: אישור במסך באתר, PKCE, רענון האסימון; קוד חד-פעמי; מאמת שגוי נדחה", async () => {
    const { access, refresh, clientId } = await connect();
    expect((await rpc("/mcp", "initialize", { protocolVersion: "2025-06-18" }, access)).data.result.protocolVersion).toBe("2025-06-18");
    const again = await (await req("/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId } })).json();
    expect(again.access_token).toBeTruthy();
    // האסימון הישן לרענון אינו עובד פעם שנייה
    expect((await req("/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId } })).status).toBe(400);
    expect((await rpc("/mcp", "ping", {}, again.access_token)).data.result).toEqual({});
  });

  it("החיבור מתארך בכל שימוש, ומתנתק לבד רק אחרי 30 יום בלי שימוש (הכרעת בעלים 12.10.2026)", async () => {
    const { refresh, clientId } = await connect();
    const DAY = 86400000;
    let rt = refresh;
    const use = async () => {
      const tok = await (await req("/token", { form: { grant_type: "refresh_token", refresh_token: rt, client_id: clientId } })).json();
      rt = tok.refresh_token;
      return call("/mcp", "account_read", { view: "account" }, tok.access_token);
    };
    // שימוש כל 20 יום — 60 יום אחרי החיבור עדיין עובד, גם הנתונים האישיים
    for (let i = 0; i < 3; i++) { t += 20 * DAY; expect((await use()).data.result.isError).toBe(false); }
    // 31 יום בלי שימוש ⇐ מתנתק
    t += 31 * DAY;
    expect((await req("/token", { form: { grant_type: "refresh_token", refresh_token: rt, client_id: clientId } })).status).toBe(400);
  });

  it("כתובת חזרה שאינה של הלקוח — דף שגיאה, לא הפניה; לקוח עם http חיצוני — נדחה ברישום", async () => {
    const bad = await req("/register", { body: { client_name: "x", redirect_uris: ["http://evil.example/cb"] } });
    expect(bad.status).toBe(400);
    const client = await (await req("/register", { body: { client_name: "x", redirect_uris: ["https://ok.example/cb"] } })).json();
    const r = await req(`/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`);
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
    expect(await r.text()).toContain("החיבור לא הצליח");
  });

  it("ניתוק באתר ⇐ העוזר מקבל 401 והחיבור נמחק", async () => {
    const { access, web } = await connect();
    expect((await call("/mcp", "account_read", { view: "account" }, access)).status).toBe(200);
    const list = (await crowd("/account/connections", { token: web })).data.connections;
    expect(list[0].client).toBe("Claude");
    await crowd("/account/connections/revoke", { token: web, body: { id: list[0].id } });
    expect((await call("/mcp", "account_read", { view: "account" }, access)).status).toBe(401);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM grants").get().n).toBe(0);
  });
});

describe("הכלים", () => {
  it("/public: רק הכלים הציבוריים; כלי אישי ⇐ needs_login", async () => {
    const names = (await rpc("/public", "tools/list", {})).data.result.tools.map((x) => x.name);
    expect(names).toEqual(["polls_read", "results_read", "site_read", "calculator_read", "show_answer"]);
    expect(names).toContain("show_answer");
    expect(names).not.toContain("account_read");
    expect(names.some((n) => n.startsWith("admin_"))).toBe(false);
    const r = await call("/public", "account_read", { view: "account" });
    expect(r.data.result.isError).toBe(true);
    expect(r.data.result.structuredContent.error.code).toBe("needs_login");
  });

  it("נתונים ציבוריים — מקובצי הנתונים הפתוחים, עם about (תאריך, מקור, קישור)", async () => {
    const r = await call("/public", "polls_read", { view: "average" });
    const d = r.data.result.structuredContent;
    expect(d.about.method).toContain("#/method#means");
    expect(d.averages["polls.mean"].seats).toEqual(SITE_FILES.get("data/average.json").products["polls.mean"].seats);
    const polls = (await call("/public", "polls_read", { view: "polls", limit: 3 })).data.result.structuredContent;
    expect(polls.polls.length).toBeLessThanOrEqual(3);
    expect(polls.about.updatedAt).toBeTruthy();
  });

  it("מחשבון המנדטים — אותו מנוע ואותם נתונים כמו באתר", async () => {
    const shares = { likud: 22, yashar: 20, together: 11, democrats: 8, yb: 7, shas: 7, utj: 6.5, otzma: 6, rzp: 4, joint: 5, raam: 3.5 };
    const r = (await call("/public", "calculator_read", { view: "seats", shares })).data.result.structuredContent;
    const site = seatsFromPct(Object.keys(SITE_FILES.get("data/law.json").lists.reduce((a, l) => ({ ...a, [l.id]: 1 }), {})), shares);
    expect(r.seats).toEqual(site.r.seats);
    expect(r.params.threshold).toBe(3.25);
    expect(Object.values(r.seats).reduce((a, b) => a + b, 0)).toBe(120);
  });

  it("משתמש מחובר: קורא וכותב באזור האישי שלו בלבד; פעולה חסומה לעוזר ⇐ הודעה ברורה", async () => {
    const { access } = await connect();
    const names = (await rpc("/mcp", "tools/list", {}, access)).data.result.tools.map((x) => x.name);
    expect(names).toEqual(["polls_read", "results_read", "site_read", "calculator_read", "account_read", "account_write", "team_read", "team_write", "show_answer"]);
    expect(names.some((n) => n.startsWith("admin_"))).toBe(false);
    for (const forbidden of ["change_password", "delete_account", "admin_delete_group"]) expect(names).not.toContain(forbidden);
    const save = await call("/mcp", "account_write", { action: "save_guess", unit: "seats", payload: seatsPayload(60) }, access);
    expect(save.data.result.isError).toBe(false);
    const guess = (await call("/mcp", "account_read", { view: "guess" }, access)).data.result.structuredContent;
    expect(guess.latest.seats.payload.seats).toBeTruthy();
    const hist = (await call("/mcp", "account_read", { view: "history", unit: "seats" }, access)).data.result.structuredContent;
    expect(hist.versions).toHaveLength(1);
    const account = (await call("/mcp", "account_read", { view: "account" }, access)).data.result.structuredContent;
    expect(account.participant).toBeUndefined();
    // כלי מנהל — לא למשתמש רגיל
    expect((await call("/mcp", "admin_read", { view: "guesses" }, access)).data.result.structuredContent.error.code).toBe("forbidden");
  });

  it("מנהל האתר: כלי מסך הניהול גלויים ועובדים; מחיקת קבוצה — אין כלי", async () => {
    const { access } = await connect({ admin: true });
    const names = (await rpc("/mcp", "tools/list", {}, access)).data.result.tools.map((x) => x.name);
    expect(names).toContain("admin_read");
    expect(names).toContain("admin_write");
    expect(names).not.toContain("admin_delete_group");
    expect((await call("/mcp", "admin_read", { view: "guesses" }, access)).data.result.isError).toBe(false);
    const imp = await call("/mcp", "admin_write", { action: "import_group", group: "grp-a", name: "קבוצה", emails: ["a@example.com"], mode: "replace" }, access);
    expect(imp.data.result.isError).toBe(false);
  });

  it("סימוני הכלים: קריאה בלבד, כתיבה, ומחיקה שמבקשת אישור", () => {
    const by = Object.fromEntries(TOOLS.map((x) => [x.name, x]));
    expect(by.account_write.ops.get("clear_history").kind).toBe("destructive");
    expect(by.account_write.ops.get("save_guess").kind).toBe("write");
    expect(by.account_write.kind).toBe("destructive"); // המחמיר מבין הפעולות
    expect(by.team_write.kind).toBe("write");
    expect(by.polls_read.kind).toBe("read");
    for (const x of TOOLS) expect(x.description.length, x.name).toBeGreaterThan(40);
  });

  it("הגבלת קצב בכתובת הציבורית ⇐ 429; תיעוד השימוש בלי פרטים מזהים", async () => {
    let last;
    for (let i = 0; i < 61; i++) last = await call("/public", "site_read", { view: "overview" });
    expect(last.status).toBe(429);
    const cols = env.DB.raw.prepare("PRAGMA table_info(usage)").all().map((c) => c.name);
    expect(cols).toEqual(["day", "tool", "mode", "client", "outcome", "n"]);
    expect(env.DB.raw.prepare("SELECT SUM(n) AS n FROM usage WHERE tool = 'site_read.overview'").get().n).toBe(60);
  });
});

describe("שיחה עם צוות האתר (שלב 3)", () => {
  it("הודעה לצוות: נכנסת לשיחה של המשתמש עם סוג הפנייה, ומסומנת במסך הניהול כנכתבה דרך העוזר", async () => {
    const { access, web } = await connect();
    const sent = await call("/mcp", "team_write", { action: "send_message", topic: "theory", text: "למה הממוצע שונה מהסקר האחרון?" }, access);
    expect(sent.data.result.isError).toBe(false);
    const conv = (await call("/mcp", "team_read", { view: "conversation" }, access)).data.result.structuredContent;
    expect(conv.thread.messages.at(-1).text).toBe("[שיפור או שאלה] למה הממוצע שונה מהסקר האחרון?");
    // מסך הניהול: אותה שיחה, עם שם העוזר
    const KEY = "k".repeat(40);
    await feedbackEnv.DB.prepare("INSERT INTO admin_keys (hash, created_at) VALUES (?, ?)").bind(await sha256(KEY), "x").run();
    const admin = await (await feedbackWorker.fetch(new Request("https://f.example/admin/data", { headers: { authorization: `Bearer ${KEY}` } }), feedbackEnv)).json();
    const msg = admin.support.threads.flatMap((th) => th.messages).find((m) => m.text.includes("הממוצע"));
    expect(msg.via).toBe("Claude");
    // הודעה מהדפדפן — בלי סימון
    await feedbackWorker.fetch(new Request("https://f.example/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "account-support", token: web, text: "[אחר] מהדפדפן", op_id: "web-op-0000000001", website: "" }) }), feedbackEnv);
    const again = (await call("/mcp", "team_read", { view: "conversation" }, access)).data.result.structuredContent;
    expect(again.thread.messages.find((m) => m.text === "[אחר] מהדפדפן").via).toBeUndefined();
  });

  it("השהיה ונוהל ההערות חלים כמו שהם: תשובת צוות למשתתף בהשהיה הופכת לטיוטה", async () => {
    const { access } = await connect();
    await call("/mcp", "team_write", { action: "send_message", topic: "theory", text: "שאלה" }, access);
    const p = crowdEnv.DB.raw.prepare("SELECT participant FROM agent_sessions").get().participant;
    feedbackEnv.DB.raw.prepare("INSERT INTO held (kind, target, created_at, reason) VALUES ('support', ?, '2026-10-05', 'בדיקה')").run(p);
    feedbackEnv.DB.raw.prepare("INSERT INTO support_messages (participant, created_at, author, text) VALUES (?, ?, 'team', 'תשובה')").run(p, "2026-10-05T10:06:00Z");
    expect(feedbackEnv.DB.raw.prepare("SELECT COUNT(*) AS n FROM drafts WHERE target = ?").get(p).n).toBe(1);
    const conv = (await call("/mcp", "team_read", { view: "conversation" }, access)).data.result.structuredContent;
    expect(conv.thread.messages.some((m) => m.author === "team")).toBe(false);
  });

  it("מנהל דרך העוזר: קורא פניות, עונה, מאשר טיוטה ומשחרר השהיה — כמו במסך הניהול; מפתח ה-AI נשאר רק במסך", async () => {
    const user = await connect();
    await call("/mcp", "team_write", { action: "send_message", topic: "theory", text: "שאלה למנהל" }, user.access);
    const p = crowdEnv.DB.raw.prepare("SELECT participant FROM agent_sessions").get().participant;
    const { access, web: adminWeb } = await connect({ admin: true });
    const res = await call("/mcp", "admin_read", { view: "conversations" }, access);
    const conv = res.data.result.structuredContent;
    expect(res.data.result.isError, res.data.result.content[0].text).toBe(false);
    expect(conv.support.find((th) => th.participant === p).messages.at(-1).text).toContain("שאלה למנהל");
    expect((await call("/mcp", "admin_write", { action: "reply", kind: "support", id: p, text: "תשובת הצוות" }, access)).data.result.isError).toBe(false);
    expect((await call("/mcp", "team_read", { view: "conversation" }, user.access)).data.result.structuredContent.thread.messages.at(-1).text).toBe("תשובת הצוות");
    // השהיה ⇐ התשובה נשמרת כטיוטה; אישור הטיוטה מפרסם אותה; שחרור ההשהיה
    feedbackEnv.DB.raw.prepare("INSERT INTO held (kind, target, created_at, reason) VALUES ('support', ?, '2026-10-05', 'בדיקה')").run(p);
    await call("/mcp", "admin_write", { action: "reply", kind: "support", id: p, text: "תשובה בהשהיה" }, access);
    const draft = (await call("/mcp", "admin_read", { view: "conversations" }, access)).data.result.structuredContent.drafts[0];
    expect(draft.text).toBe("תשובה בהשהיה");
    expect((await call("/mcp", "admin_write", { action: "approve_draft", id: draft.id }, access)).data.result.isError).toBe(false);
    expect((await call("/mcp", "team_read", { view: "conversation" }, user.access)).data.result.structuredContent.thread.messages.at(-1).text).toBe("תשובה בהשהיה");
    expect((await call("/mcp", "admin_write", { action: "release_hold", kind: "support", target: p }, access)).data.result.isError).toBe(false);
    expect(feedbackEnv.DB.raw.prepare("SELECT COUNT(*) AS n FROM held").get().n).toBe(0);
    // משתמש רגיל — הכלים אינם שלו
    expect((await call("/mcp", "admin_write", { action: "reply", kind: "support", id: p, text: "x" }, user.access)).data.result.structuredContent.error.code).toBe("forbidden");
    // מפתח ה-AI — לא דרך עוזר (גם לא בפנייה ישירה לשרת ההערות עם כניסת העוזר)
    const agentToken = (await crowd("/auth/delegate", { token: adminWeb, body: { client: "Claude" } })).data.token;
    const aiKey = await feedbackWorker.fetch(new Request("https://f.example/admin/ai-key", { method: "POST", headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json" }, body: JSON.stringify({ key: "sk-test" }) }), feedbackEnv);
    expect(aiKey.status).toBe(403);
  });

  it("בכתובת הציבורית — אין שיחה", async () => {
    const r = await call("/public", "team_write", { action: "send_message", topic: "other", text: "x" });
    expect(r.data.result.structuredContent.error.code).toBe("needs_login");
  });
});

describe("כרטיס התשובה (show_answer)", () => {
  const urlFor = (a) => (["model", "current", "engine"].includes(a) ? `${SITE}#/method#${a}` : null);
  const good = {
    title: "מפלגות הממשלה היוצאת בממוצע המודל",
    sections: [
      { kind: "numbers", items: [{ label: "מפלגות הממשלה היוצאת", value: "53 מנדטים", kind: "סיכום סקרים", asOf: "11.10.2026", method: "model" }] },
      { kind: "text", heading: "מה זה אומר", text: "חסרים להן 8 מנדטים לרוב.", source: { kind: "חישוב לפי החוק", asOf: "11.10.2026", method: "engine" } },
    ],
    suggested_questions: ["מה טווח התרחישים?"],
  };
  it("תשובה תקינה עוברת, עם הקישור המלא לכל מקור", () => {
    const r = validateAnswer(good, urlFor);
    expect(r.ok).toBe(true);
    expect(r.answer.sections[0].items[0].source.url).toBe(`${SITE}#/method#model`);
  });
  it("עוגן שאינו במילון, פריט מספר בלי מקור, המילה האסורה, תחזית מי ינצח, אנגלית — נדחים; עובדה ידועה בטקסט — בלי שורת מקור", () => {
    const bad = (patch) => validateAnswer({ ...good, ...patch }, urlFor);
    // הכרעת בעלים 12.10.2026: לא בכל מקום צריך שורת תאריך ו"איך זה חושב?"
    expect(bad({ sections: [{ kind: "text", text: "חסרים להן 8 מנדטים לרוב של 61." }] }).ok).toBe(true);
    expect(bad({ sections: [{ kind: "numbers", items: [{ label: "הליכוד", value: "23" }] }] }).problems.join()).toContain("חובה");
    expect(bad({ sections: [{ kind: "numbers", items: [{ ...good.sections[0].items[0], method: "nope" }] }] }).ok).toBe(false);
    expect(bad({ summary: "ההסתברות גבוהה" }).problems.join()).toContain("אסורה");
    expect(bad({ summary: "הסיכוי שלו גבוה" }).ok).toBe(false);
    expect(bad({ summary: "הליכוד ינצח בבחירות" }).problems.join()).toContain("מי ינצח");
    expect(bad({ summary: "This whole answer is in English" }).problems.join()).toContain("בעברית");
  });
  it("תיבת מספר: רק הנתון המרכזי, והטווח או ההקשר בשורה נפרדת; כותרת אינה סוג הנתון (הכרעת בעלים 12.10.2026)", () => {
    const item = good.sections[0].items[0];
    const one = (it, heading) => validateAnswer({ ...good, sections: [{ kind: "numbers", ...(heading ? { heading } : {}), items: [it] }] }, urlFor);
    expect(one({ ...item, value: "53 מנדטים; חסרים 8 לרוב" }).problems.join()).toContain("detail");
    expect(one({ ...item, value: "51.7; טווח הסקרים 47–63" }).ok).toBe(false);
    const ok = one({ ...item, value: "53 מנדטים", detail: "חסרים 8 לרוב" });
    expect(ok.ok).toBe(true);
    expect(ok.answer.sections[0].items[0].detail).toBe("חסרים 8 לרוב");
    expect(one(item, "סיכום סקרים — נכון ל-12.10.2026").problems.join()).toContain("לא סוג הנתון");
    expect(one(item, "מנדטים לפי גושים").ok).toBe(true);
  });
  it("זיהוי מקור אינו מחייב ממוצע משני נוסף", () => {
    const one = validateAnswer({ ...good, summary: "לפי ממוצע הסקרים, 53 מנדטים." }, urlFor);
    expect(one.ok).toBe(true);
    expect(validateAnswer({ ...good, summary: "לפי ממוצע הסקרים: ממוצע המודל 53, ממוצע פשוט 54." }, urlFor).ok).toBe(true);
  });
  it("get_poll_average משווה את שני המוצרים הגלויים ושומר את המודל למחקר מפורש", async () => {
    const res = (await call("/public", "polls_read", { view: "average", compare: true })).data.result;
    expect(res.isError).toBe(false);
    expect(res.content.at(-1).text).toContain("show_answer");
    const d = res.structuredContent;
    const file = SITE_FILES.get("data/average.json");
    expect(d.averages["model.mean"]).toBeUndefined();
    expect(d.averages["polls.mean"].seats.likud).toBe(file.latestPerPollster.summary.find((r) => r.id === "likud").mean);
    expect(d.averages["polls.adjusted"].rows[0].label).toBe("ממוצע מותאם");
    expect(Object.keys((await call("/public", "polls_read", { view: "average" })).data.result.structuredContent.averages)).toEqual(["polls.mean"]);
  });
  it("תאריכים ושנים אינם מספר מחושב; אחוז כן", () => {
    expect(hasNumber("נכון ל-11.10.2026 ובבחירות 2022, הכנסת ה-26")).toBe(false);
    expect(hasNumber("3.25%")).toBe(true);
  });
  it("דרך השרת: נדחית עם כל הבעיות, ותקינה חוזרת לכרטיס; הכרטיס מוצהר ככלי עם ממשק", async () => {
    const list = (await rpc("/public", "tools/list", {})).data.result.tools.find((x) => x.name === "show_answer");
    expect(list._meta.ui.resourceUri).toMatch(/^ui:\/\/elections26\/answer-card\?v=/);
    const metric = (await call("/public", "polls_read", { view: "metric", ids: ["likud"], selection: { product: "model.mean" } })).data.result.structuredContent;
    const card = { title: "מנדטים לליכוד", sections: [{ kind: "numbers", items: [{ label: "הליכוד", evidence: metric.evidence }] }], suggested_questions: ["מה אומרים הסקרים?"] };
    const rej = await call("/public", "show_answer", { ...card, summary: "הסתברות" });
    expect(rej.data.result.isError).toBe(true);
    expect(rej.data.result.content[0].text).toContain("התשובה נדחתה");
    const ok = await call("/public", "show_answer", card);
    expect(ok.data.result.structuredContent.answer.title).toBe(card.title);
    const res = await rpc("/public", "resources/read", { uri: list._meta.ui.resourceUri });
    expect(res.data.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
  });
  it("אינדקס בלי anchors (בנייה ישנה) — עוגני המילון עדיין תקפים", async () => {
    const { anchors: _a, ...old } = SITE_FILES.get("data/index.json");
    SITE_FILES.set("data/index.json", old);
    try {
      const metric = (await call("/public", "polls_read", { view: "metric", ids: ["likud"] })).data.result.structuredContent;
      const card = { title: "מנדטים לליכוד", sections: [{ kind: "numbers", items: [{ label: "הליכוד", evidence: metric.evidence }] }], suggested_questions: ["מה אומרים הסקרים?"] };
      expect((await call("/public", "show_answer", card)).data.result.isError).toBe(false);
    } finally { SITE_FILES.set("data/index.json", buildIndex(ISSUER)); }
  });
  it("הכרטיס הנגזר מעודכן לטוקנים של האתר, בלי innerHTML ובלי רשת", () => {
    const r = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
    const html = buildCardHtml({ indexCss: r("../../../src/index.css"), cardCss: r("../card/card.css"), cardJs: r("../card/card.js"), site: SITE });
    expect(html, "הריצו: node worker/mcp/card/build.mjs").toBe(CARD_HTML);
    expect(r("../card/card.js")).not.toMatch(/innerHTML|fetch\(|XMLHttpRequest/);
    expect(CARD_HTML).toContain('lang="he" dir="rtl"');
    expect(CARD_HTML).toContain("prefers-color-scheme: dark");
    expect(r("../card/card.css")).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});

describe("דשבורד למנהל וכפתור הכיבוי של הכתובת הציבורית", () => {
  const adminHeaders = (token) => ({ authorization: `Bearer ${token}`, origin: "https://hopetohelp.github.io" });
  it("סופר חיבורים, שיחות, קריאות וכתיבות לכל כתובת — בלי מזהים", async () => {
    await rpc("/public", "initialize", {});
    await call("/public", "polls_read", { view: "polls" });
    await call("/public", "site_read", { view: "overview" });
    const { access, web } = await connect();
    await call("/mcp", "account_read", { view: "account" }, access);
    await call("/mcp", "account_write", { action: "save_guess", unit: "seats", payload: seatsPayload(60) }, access);
    t += 31 * 60 * 1000; // הפסקה של חצי שעה ⇐ שיחה חדשה
    await call("/mcp", "account_read", { view: "guess" }, access);
    // משתמש רגיל — אין דשבורד
    expect((await req("/admin/stats", { headers: adminHeaders(web) })).status).toBe(401);
    const admin = await connect({ admin: true });
    const r = await req("/admin/stats", { headers: adminHeaders(admin.web) });
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("https://hopetohelp.github.io");
    const d = await r.json();
    expect(d.totals.public).toEqual({ connections: 1, sessions: 1, reads: 2, writes: 0 });
    expect(d.totals.mcp).toEqual({ connections: 1, sessions: 2, reads: 2, writes: 1 });
    expect(d.publicEnabled).toBe(true);
    expect(d.activeConnections).toBe(2);
    expect(d.tools.find((x) => x.tool === "polls_read.polls").n).toBe(1);
    const cols = env.DB.raw.prepare("PRAGMA table_info(stats)").all().map((c) => c.name);
    expect(cols).toEqual(["day", "mode", "metric", "n"]);
    // כניסת עוזר של מנהל אינה פותחת את הדשבורד (רק המנהל באתר)
    const agentToken = (await crowd("/auth/delegate", { token: admin.web, body: { client: "Claude" } })).data.token;
    expect((await req("/admin/stats", { headers: adminHeaders(agentToken) })).status).toBe(403);
  });

  it("כיבוי הכתובת בלי התחברות: /public מחזיר שגיאה ברורה, /mcp ממשיך לעבוד; הדלקה מחזירה", async () => {
    const admin = await connect({ admin: true });
    const { access, web } = await connect();
    expect((await req("/admin/settings", { body: { publicEnabled: false }, headers: adminHeaders(web) })).status).toBe(401);
    expect((await req("/admin/settings", { body: { publicEnabled: false }, headers: adminHeaders(admin.web) })).status).toBe(200);
    const off = await call("/public", "polls_read", { view: "polls" });
    expect(off.status).toBe(403);
    expect(off.data.error.data.code).toBe("public_disabled");
    expect((await call("/mcp", "polls_read", { view: "polls" }, access)).data.result.isError).toBe(false);
    expect((await (await req("/admin/stats", { headers: adminHeaders(admin.web) })).json()).publicEnabled).toBe(false);
    await req("/admin/settings", { body: { publicEnabled: true }, headers: adminHeaders(admin.web) });
    expect((await call("/public", "polls_read", { view: "polls" })).data.result.isError).toBe(false);
    expect((await req("/admin/settings", { body: { publicEnabled: "כן" }, headers: adminHeaders(admin.web) })).status).toBe(400);
  });
});

describe("שליפה וראיות מול אותו ספק באתר", () => {
  it("התוצאה זהה בדיוק לפרסום; ערך מומצא או ראיה בגרסה אחרת אינם עוברים", async () => {
    const metric = (await call("/public", "polls_read", { view: "metric", ids: ["likud"], selection: { product: "polls.mean" } })).data.result.structuredContent;
    const actual = SITE_FILES.get("data/average.json").products["polls.mean"].rows.find(r => r.subject.ids[0] === "likud");
    expect(metric.value).toBe(actual.value);
    expect(metric.snapshotId).toBe(actual.snapshotId);
    const card = evidence => ({ title: "מנדטים לליכוד", sections: [{ kind: "numbers", items: [{ label: "הליכוד", evidence }] }], suggested_questions: ["מה אומרים הסקרים?"] });
    const good = (await call("/public", "show_answer", card(metric.evidence))).data.result;
    expect(good.isError).toBe(false);
    expect(good.structuredContent.answer.sections[0].items[0].value).toBe(`${Math.round(metric.value * 10) / 10} מנדטים`);
    const invented = card(metric.evidence); invented.sections[0].items[0].value = "999";
    expect((await call("/public", "show_answer", invented)).data.result.isError).toBe(true);
    expect((await call("/public", "show_answer", card({ ...metric.evidence, snapshotId: "polls-old" }))).data.result.isError).toBe(true);
    const unsupported = (await call("/public", "polls_read", { view: "metric", ids: ["likud"], selection: { product: "model.mean" }, screen: "community" })).data.result.structuredContent;
    expect(unsupported).toMatchObject({ status: "unsupported", value: null });
  });
  it("גרסאות אינדקס ונתונים שונות אינן מחוברות", async () => {
    const original = SITE_FILES.get("data/index.json");
    SITE_FILES.set("data/index.json", { ...original, snapshotId: "polls-old" });
    try { expect((await call("/public", "polls_read", { view: "metric", ids: ["likud"] })).data.result.structuredContent.error.code).toBe("snapshot_mismatch"); }
    finally { SITE_FILES.set("data/index.json", original); }
  });
  it("תוצאות רשמיות מקבלות ראיה; ממוצע מותאם עם חסר מוצג כערך רגיל", async () => {
    const official = (await call("/public", "polls_read", { view: "metric", metricId: "official.results.seats", election: "k25", ids: ["מחל"] })).data.result.structuredContent;
    expect(official.value).toBe(32);
    const card = { title: "תוצאות הליכוד", sections: [{ kind: "numbers", items: [{ label: "הליכוד", evidence: official.evidence }] }], suggested_questions: ["מה אומרים הסקרים?"] };
    expect((await call("/public", "show_answer", card)).data.result.isError).toBe(false);
    const adjusted = (await call("/public", "polls_read", { view: "metric", ids: ["likud"], selection: { product: "polls.adjusted" } })).data.result.structuredContent;
    expect(adjusted.status).toBe("available");
    expect(typeof adjusted.value).toBe("number");
  });
});

describe('נתונים חדשים דרך MCP וראיות לכרטיס', () => {
  it('טבלת יישוב מסוננת והמספר בכרטיס נשלף מאותו מקור', async () => {
    const response = (await call('/public', 'results_read', { view: 'localities', election: 'k20', query: 'ירושלים' })).data.result;
    expect(response.isError).toBe(false);
    const row = response.structuredContent.rows.find(r => r.name === 'ירושלים');
    expect(row).toBeDefined();
    const metric = (await call('/public', 'polls_read', { view: 'metric', metricId: 'official.locality.votes', election: 'k20', ids: [row.code, 'מחל'] })).data.result.structuredContent;
    expect(metric.value).toBe(row.votes['מחל']);
    const card = (await call('/public', 'show_answer', { title: 'הצבעה בירושלים', sections: [{ kind: 'numbers', items: [{ label: 'קולות לליכוד', evidence: metric.evidence }] }], suggested_questions: ['מה היו התוצאות הארציות?'] })).data.result;
    expect(card.isError).toBe(false);
  });
  it('טעות סקר היסטורי נשמרת בנקודות אחוז עם ראיה', async () => {
    const metric = (await call('/public', 'polls_read', { view: 'metric', metricId: 'accuracy.lastPoll.maxPartyPp', election: 'k20', ids: ['k20-2015-03-13-0'] })).data.result.structuredContent;
    expect(metric.value).toBeCloseTo(8 / 120 * 100);
    expect(metric.unit).toContain('מושבי הכנסת');
  });
  it('סינון מכונים עובר דרך אותו ספק ונשמר בראיה', async () => {
    const published = SITE_FILES.get('data/average.json');
    // סקר יחיד שחלוקת המושבים שלו נופלת על תיקו מדויק מוחזר כ"סתירה" (תיקו אינו מוכרע בסתר) — הבדיקה בוחרת מכון שהתוצאה שלו אינה תיקו
    let firm = null, metric = null;
    for (const entry of published.latestPerPollster.polls) {
      const candidate = published.providerInput.polls.find(p => p.id === entry.id).firm;
      const result = (await call('/public', 'polls_read', { view: 'metric', selection: { product: 'polls.adjusted', firms: [candidate] }, ids: ['likud'] })).data.result.structuredContent;
      if (result.status === 'available') { firm = candidate; metric = result; break; }
    }
    expect(firm).not.toBeNull();
    expect(metric.evidence.selection.firms).toEqual([firm]);
    expect(metric.status).toBe('available');
    const bad = (await call('/public', 'polls_read', { view: 'metric', selection: { product: 'polls.mean', firms: ['unknown'] }, ids: ['likud'] })).data.result;
    expect(bad.isError).toBe(true);
  });
});

describe("מנהל קבוצה (audience: manager, הכרעת בעלים 25.10.2026)", () => {
  const participantOf = async (web) => crowdEnv.DB.raw.prepare("SELECT participant FROM sessions WHERE token_hash = ?").get(await sha256(web)).participant;
  const verify = (p) => crowdEnv.DB.raw.prepare("UPDATE emails SET verified = 1 WHERE participant = ?").run(p);
  let ipN = 0;
  const crowdAs = async (path, { body, token, admin } = {}) => {
    const r = await crowdWorker.fetch(new Request("https://c.example" + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin: "https://hopetohelp.github.io", "cf-connecting-ip": `10.7.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(admin ? { "x-admin-key": admin } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }), crowdEnv);
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  /** קבוצה grp-m עם n חברים (מאומתים, כל אחד עם ניחוש), ומנהל מחובר דרך העוזר ⇐ {mgr, members, admin} */
  async function groupWithManager(n = 50) {
    const adminWeb = (await crowdAs("/auth/register", { body: { email: "site-admin@example.com", password: "a long pass phrase" } })).data.token;
    crowdEnv.DB.raw.prepare("INSERT INTO admins (participant, added_at) VALUES (?, ?)").run(await participantOf(adminWeb), "2026-10-01T00:00:00Z");
    const members = [];
    for (let i = 0; i < n; i++) {
      const web = (await crowdAs("/auth/register", { body: { email: `m${i}@example.com`, password: "a long pass phrase" } })).data.token;
      const p = await participantOf(web);
      verify(p);
      expect((await crowdAs("/save", { token: web, body: { unit: "seats", op_id: "op-" + String(i).padStart(8, "0"), registry: "r", payload: seatsPayload(60) } })).status).toBe(200);
      members.push({ web, p });
    }
    expect((await crowdAs("/admin/groups/import", { admin: adminWeb, body: { group: "grp-m", name: "קבוצת בדיקה", emails: members.map((_, i) => `m${i}@example.com`), mode: "replace" } })).status).toBe(200);
    const mgr = await connect();
    const mp = await participantOf(mgr.web);
    verify(mp);
    const email = (await crowdAs("/me", { token: mgr.web })).data.emails[0].email;
    expect((await crowdAs("/admin/groups/managers", { admin: adminWeb, body: { group: "grp-m", email } })).status).toBe(200);
    return { mgr, members, adminWeb };
  }
  const names = async (access) => (await rpc("/mcp", "tools/list", {}, access)).data.result.tools.map((x) => x.name);
  const ok = (r) => { expect(r.data.result.isError, r.data.result.content[0].text).toBe(false); return r.data.result.structuredContent; };
  const err = (r) => r.data.result.structuredContent.error?.code;

  it("הכלים מוצגים רק למנהל קבוצה; כל כלי בודק שהקבוצה בניהולו; אין כלי לשינוי הקישור", async () => {
    const { mgr } = await groupWithManager(1);
    const user = await connect();
    const site = await connect({ admin: true });
    const mine = await names(mgr.access);
    for (const n of ["group_read", "group_write"]) expect(mine, n).toContain(n);
    const tl = (await rpc("/mcp", "tools/list", {}, mgr.access)).data.result.tools;
    expect(tl.find((x) => x.name === "group_read").inputSchema.properties.view.enum).toEqual(["series", "insights", "guesses", "conversations", "compare", "link_members"]);
    expect(tl.find((x) => x.name === "group_write").inputSchema.properties.action.enum).toEqual(["import_members", "decide_guess", "reply", "approve_draft", "delete_draft", "release_hold", "set_compare", "set_link_members"]);
    expect(mine.some((n) => n.startsWith("admin_"))).toBe(false);
    expect(mine.some((n) => /link/.test(n) && !/link_members/.test(n))).toBe(false);
    expect((await names(user.access)).some((n) => n.startsWith("group_"))).toBe(false);
    expect((await names(site.access)).some((n) => n.startsWith("group_"))).toBe(false);
    expect((await rpc("/public", "tools/list", {})).data.result.tools.some((x) => x.name.startsWith("group_"))).toBe(false);
    // משתמש שאינו מנהל ⇐ forbidden; מנהל, קבוצה אחרת ⇐ not_manager; בכתובת הציבורית ⇐ needs_login
    expect(err(await call("/mcp", "group_read", { view: "guesses", group: "grp-m" }, user.access))).toBe("forbidden");
    expect(err(await call("/mcp", "group_read", { view: "guesses", group: "other" }, mgr.access))).toBe("not_manager");
    expect(err(await call("/mcp", "group_write", { action: "set_compare", group: "other", compare: "crowd" }, mgr.access))).toBe("not_manager");
    expect(err(await call("/public", "group_read", { view: "series", group: "grp-m" }))).toBe("needs_login");
    // מתחת ל-50 חברים — כלום
    expect(ok(await call("/mcp", "group_read", { view: "guesses", group: "grp-m" }, mgr.access))).toMatchObject({ belowMin: true, min: 50 });
    expect(ok(await call("/mcp", "group_read", { view: "conversations", group: "grp-m" }, mgr.access))).toMatchObject({ belowMin: true });
    const lm = ok(await call("/mcp", "group_read", { view: "link_members", group: "grp-m" }, mgr.access));
    expect(lm.all.count).toBeNull();
    // שינוי הקישור — חסום גם בפנייה ישירה עם כניסת העוזר
    const agent = (await crowdAs("/auth/delegate", { token: mgr.web, body: { client: "Claude" } })).data.token;
    expect((await crowdAs("/group/link", { token: agent, body: { group: "grp-m", slug: "new-name" } })).data).toEqual({ error: "assistant_not_allowed" });
  });

  it("סימוני הכלים: כל כלי כתיבה של מנהל קבוצה אומר שהוא משנה נתונים, ומקבל group", () => {
    const tools = TOOLS.filter((x) => x.audience === "manager");
    expect(tools.map((x) => x.name)).toEqual(["group_read", "group_write"]);
    for (const x of tools) {
      for (const op of x.ops.values()) expect(op.inputSchema.required, `${x.name}.${op.op}`).toContain("group");
      if (x.kind !== "read") expect(x.description.startsWith("CHANGES DATA"), x.name).toBe(true);
    }
    expect(tools.find((x) => x.name === "group_write").ops.get("delete_draft").kind).toBe("destructive");
    expect(tools.find((x) => x.name === "group_write").kind).toBe("destructive");
  });

  it("מ-50 חברים: קריאה וכתיבה כמו במסך — ניחושים בלי מזהים, פניות, טיוטות, השהיה, השוואה ומתגים", async () => {
    const { mgr, members } = await groupWithManager(50);
    // ניחושים: רק חברי הקבוצה (והמנהל שנספר כחבר), בלי מזהה ובלי נתוני פעילות
    const g = ok(await call("/mcp", "group_read", { view: "guesses", group: "grp-m" }, mgr.access));
    expect(g.rows.length).toBeGreaterThanOrEqual(50);
    const text = JSON.stringify(g);
    for (const m of members.slice(0, 5)) expect(text).not.toContain(m.p);
    for (const r of g.rows) for (const k of ["participant", "registered", "lastLogin", "logins", "verified"]) expect(r[k]).toBeUndefined();
    expect(ok(await call("/mcp", "group_write", { action: "decide_guess", group: "grp-m", salt: g.salt, handle: g.rows[0].handle, decision: "rejected" }, mgr.access))).toEqual({ ok: true });
    // גרפים ותמונת הקבוצה
    ok(await call("/mcp", "group_read", { view: "series", group: "grp-m" }, mgr.access));
    ok(await call("/mcp", "group_read", { view: "insights", group: "grp-m" }, mgr.access));
    // השוואה
    expect(ok(await call("/mcp", "group_read", { view: "compare", group: "grp-m" }, mgr.access)).compare).toBe("polls");
    expect(ok(await call("/mcp", "group_write", { action: "set_compare", group: "grp-m", compare: "crowd" }, mgr.access)).compare).toBe("crowd");
    // מתגי הקישור
    expect(ok(await call("/mcp", "group_write", { action: "set_link_members", group: "grp-m", flag: "all", on: true }, mgr.access)).all.on).toBe(true);
    expect(ok(await call("/mcp", "group_read", { view: "link_members", group: "grp-m" }, mgr.access)).all.on).toBe(true);
    // פניות: חבר כתב לצוות ⇐ המנהל רואה בידית, עונה; השהיה ⇐ טיוטה, אישור, מחיקה, שחרור
    const p = members[0].p;
    feedbackEnv.DB.raw.prepare("INSERT INTO support_threads (participant, created_at, updated_at, status) VALUES (?, ?, ?, 'new')").run(p, "2026-10-05T10:00:00Z", "2026-10-05T10:00:00Z");
    feedbackEnv.DB.raw.prepare("INSERT INTO support_messages (participant, created_at, author, text) VALUES (?, ?, 'visitor', 'שאלה של חבר')").run(p, "2026-10-05T10:00:00Z");
    let c = ok(await call("/mcp", "group_read", { view: "conversations", group: "grp-m" }, mgr.access));
    expect(JSON.stringify(c)).not.toContain(p);
    const h = c.threads[0].participant;
    expect(c.threads[0].messages.at(-1).text).toBe("שאלה של חבר");
    ok(await call("/mcp", "group_write", { action: "reply", group: "grp-m", salt: c.salt, handle: h, text: "תשובת מנהל הקבוצה" }, mgr.access));
    expect(feedbackEnv.DB.raw.prepare("SELECT text FROM support_messages WHERE participant = ? ORDER BY id DESC").get(p).text).toBe("תשובת מנהל הקבוצה");
    feedbackEnv.DB.raw.prepare("INSERT INTO held (kind, target, created_at, reason) VALUES ('support', ?, '2026-10-05', 'בדיקה')").run(p);
    ok(await call("/mcp", "group_write", { action: "reply", group: "grp-m", salt: c.salt, handle: h, text: "טיוטה ראשונה" }, mgr.access));
    ok(await call("/mcp", "group_write", { action: "reply", group: "grp-m", salt: c.salt, handle: h, text: "טיוטה שנייה" }, mgr.access));
    c = ok(await call("/mcp", "group_read", { view: "conversations", group: "grp-m" }, mgr.access));
    expect(c.drafts.map((d) => d.text)).toEqual(["טיוטה ראשונה", "טיוטה שנייה"]);
    expect(c.held).toHaveLength(1);
    const [d1, d2] = c.drafts;
    ok(await call("/mcp", "group_write", { action: "approve_draft", group: "grp-m", salt: c.salt, handle: d1.target, draft: d1.id }, mgr.access));
    ok(await call("/mcp", "group_write", { action: "delete_draft", group: "grp-m", salt: c.salt, handle: d2.target, draft: d2.id }, mgr.access));
    ok(await call("/mcp", "group_write", { action: "release_hold", group: "grp-m", salt: c.salt, handle: c.held[0].target }, mgr.access));
    expect(feedbackEnv.DB.raw.prepare("SELECT COUNT(*) AS n FROM drafts").get().n).toBe(0);
    expect(feedbackEnv.DB.raw.prepare("SELECT COUNT(*) AS n FROM held").get().n).toBe(0);
    expect(feedbackEnv.DB.raw.prepare("SELECT text FROM support_messages WHERE participant = ? ORDER BY id DESC").get(p).text).toBe("טיוטה ראשונה");
    // ידית שגויה ⇐ השרת דוחה
    expect(err(await call("/mcp", "group_write", { action: "reply", group: "grp-m", salt: c.salt, handle: "f".repeat(32), text: "x" }, mgr.access))).toBe("not_found");
  });
});

describe("שני כלים לכל תחום (shared-skills, שלב 3.1)", () => {
  it("כלי קריאה מסומן קריאה בלבד, כלי כתיבה מרכז את הפעולות ב-action; אין כלי לכל פעולה", () => {
    expect(TOOLS.map((x) => x.name)).toEqual(["polls_read", "results_read", "site_read", "calculator_read", "account_read", "account_write", "team_read", "team_write", "admin_read", "admin_write", "group_read", "group_write", "show_answer"]);
    for (const x of TOOLS.filter((t) => t.ops)) {
      const write = x.name.endsWith("_write");
      expect(x.selector, x.name).toBe(write ? "action" : "view");
      expect(x.inputSchema.required, x.name).toEqual([x.selector]);
      expect(x.inputSchema.properties[x.selector].enum, x.name).toEqual([...x.ops.keys()]);
      for (const op of x.ops.values()) {
        expect(op.kind === "read", `${x.name}.${op.op}`).toBe(!write);
        expect(x.description, `${x.name}.${op.op}`).toContain(`- ${op.op} — `);
      }
      expect(x.kind === "read").toBe(!write);
    }
  });

  it("view/action חסר או לא מוכר ⇐ invalid_input לפני כל בדיקה אחרת; שם ישן ⇐ אין כלי כזה", async () => {
    const code = (r) => r.data.result.structuredContent.error.code;
    expect(code(await call("/public", "polls_read", {}))).toBe("invalid_input");
    expect(code(await call("/public", "polls_read", { view: "nope" }))).toBe("invalid_input");
    expect(code(await call("/public", "account_write", { action: "nope" }))).toBe("invalid_input");
    expect(code(await call("/public", "account_write", { action: "save_guess", unit: "seats", payload: {} }))).toBe("needs_login");
    for (const old of ["get_polls", "calculate_seats", "save_my_guess", "admin_get_guesses", "group_get_series"]) expect(code(await call("/public", old, {}))).toBe("unknown_tool");
  });

  it("הקלט נבדק לפי הסכמה של הפעולה עצמה: שדה חובה, שדה של פעולה אחרת, סוג", async () => {
    const text = (r) => { expect(r.data.result.isError).toBe(true); return r.data.result.content[0].text; };
    expect(text(await call("/public", "results_read", { view: "localities" }))).toContain("election: חובה");
    expect(text(await call("/public", "results_read", { view: "past_results", city_code: "5000" }))).toContain("שדה לא מוכר");
    expect(text(await call("/public", "results_read", { view: "past_results", knesset: 19 }))).toContain("לפחות 20");
    expect((await call("/public", "results_read", { view: "past_results", knesset: 25 })).data.result.isError).toBe(false);
  });

  it("רשימת חברי קבוצה עברה לניהול הקבוצה: משתמש שאינו מנהל אינו רואה אותה, וההרשאה נשארת אצל שרת ההשתתפות", async () => {
    const { access } = await connect();
    const names = (await rpc("/mcp", "tools/list", {}, access)).data.result.tools.map((x) => x.name);
    expect(names).not.toContain("group_write");
    expect((await call("/mcp", "group_write", { action: "import_members", group: "g", emails: [], mode: "add" }, access)).data.result.structuredContent.error.code).toBe("forbidden");
  });
});
