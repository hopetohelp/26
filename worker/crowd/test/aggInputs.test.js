// חישוב מצטבר של העדכון השעתי (הכרעת בעלים 14.12.2026): תמונה שמורה + רק מה שהשתנה מאז הריצה הקודמת.
// הבדיקה: אותם נתונים ושינויים בשני מאגרים. במאגר A החישוב מצטבר; במאגר B התמונה נבנית מחדש בכל ריצה.
// התוצאה צריכה להיות זהה בכל שעה, ובמאגר A יומן השינויים מתרוקן והתמונה לא נבנית מחדש.
import { describe, it, expect } from "vitest";
import { runAggregation, resetDashboardCache } from "../index.js";
import { fakeD1 } from "./fakeD1.js";
import { seats, IDS } from "./helpers.js";
import { loadAggInputs } from "../lib/aggInputs.js";

const HOUR = 3600_000;
const iso = (t) => new Date(t).toISOString();

function pair() {
  const A = fakeD1();
  const B = fakeD1();
  const both = (sql, ...args) => { A.raw.prepare(sql).run(...args); B.raw.prepare(sql).run(...args); };
  return { A, B, both };
}

function scenario(both) {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let pid = 0;
  let op = 0;
  const ids = [];
  const lists = IDS.slice(0, 6);
  const person = (t) => {
    const id = "p" + pid++;
    const google = rnd() < 0.2;
    both("INSERT INTO participants (id, created_at, review) VALUES (?, ?, 0)", id, iso(t));
    both("INSERT INTO emails (hash, participant, enc, source, verified, created_at) VALUES (?, ?, 'e', ?, ?, ?)", "h" + id, id, google ? "google" : "password", rnd() < 0.8 ? 1 : 0, iso(t));
    if (google) both("INSERT INTO credentials (participant, kind, google_sub, created_at) VALUES (?, 'google', ?, ?)", id, "g" + id, iso(t));
    ids.push(id);
    return id;
  };
  const save = (id, t, unit = ["seats", "seats", "vote", "blocs"][Math.floor(rnd() * 4)]) => {
    const payload =
      unit === "seats" ? seats(Math.floor(4 + rnd() * 112))
      : unit === "vote" ? { v2022: rnd() < 0.5 ? "מחל" : "פה", v2026: lists[Math.floor(rnd() * lists.length)] }
      : { mode: "custom", blocs: [{ id: "x", name: "גוש", lists: [lists[0], lists[1 + Math.floor(rnd() * 5)]], target: null }] };
    both("INSERT INTO versions (participant, unit, created_at, op_id, registry, payload) VALUES (?, ?, ?, ?, 'r', ?)", id, unit, iso(t), "op" + op++, JSON.stringify(payload));
  };
  const pick = () => ids[Math.floor(rnd() * ids.length)];
  return { rnd, person, save, pick, ids };
}

const dump = (db) => JSON.stringify({
  accepted: db.raw.prepare("SELECT * FROM version_accepted_v2 ORDER BY version_id").all(),
  review: db.raw.prepare("SELECT id, review FROM participants ORDER BY id").all(),
  aggregates: db.raw.prepare("SELECT aggregation_id, published_at, section, json, contributors, snapshot FROM aggregates ORDER BY id").all(),
});

describe("incremental hourly aggregation", () => {
  it("matches a full rebuild every hour while only reading the changes", async () => {
    const { A, B, both } = pair();
    const s = scenario(both);
    let t = Date.parse("2026-10-05T10:00:00Z");
    for (let i = 0; i < 50; i++) {
      const id = s.person(t - 24 * HOUR + i * 60_000);
      s.save(id, t - 24 * HOUR + i * 60_000, "seats");
      if (s.rnd() < 0.7) s.save(id, t - 22 * HOUR, "vote");
      if (s.rnd() < 0.4) s.save(id, t - 22 * HOUR, "blocs");
    }
    let builtAt = null;
    for (let round = 0; round < 10; round++) {
      t += HOUR;
      B.raw.prepare("DELETE FROM agg_snapshot WHERE part = 'meta'").run();
      resetDashboardCache();
      const a = await runAggregation({ DB: A, NOW: () => t }, t);
      resetDashboardCache();
      const b = await runAggregation({ DB: B, NOW: () => t }, t);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(dump(A)).toBe(dump(B));
      // מה שנשאר ביומן הוא רק האישורים שהריצה עצמה כתבה אחרי שקראה את התמונה; הריצה הבאה קוראת רק אותם
      const left = A.raw.prepare("SELECT kind, COUNT(*) AS c FROM agg_changes GROUP BY kind").all().map((r) => ({ ...r }));
      expect(left.filter((r) => r.kind !== "d")).toEqual([]);
      const meta = JSON.parse(A.raw.prepare("SELECT data FROM agg_snapshot WHERE part = 'meta'").get().data);
      if (builtAt === null) builtAt = meta.builtAt;
      expect(meta.builtAt).toBe(builtAt);

      for (let k = 0; k < 5; k++) s.save(s.person(t + k * 1000), t + k * 1000, "seats");
      for (let k = 0; k < 8; k++) s.save(s.pick(), t + 5000 + k);
      if (round % 2 === 0) both("UPDATE emails SET verified = 1 - verified WHERE participant = ?", s.pick());
      if (round % 3 === 0) both("UPDATE participants SET review = 1 WHERE id = ?", s.pick());
      if (round % 3 === 1) {
        const v = A.raw.prepare("SELECT id FROM versions ORDER BY id DESC LIMIT 1 OFFSET 3").get().id;
        both("INSERT OR REPLACE INTO version_review (version_id, decision, decided_at) VALUES (?, ?, ?)", v, round % 2 ? "approved" : "rejected", iso(t));
      }
      if (round % 4 === 2) {
        const p = s.ids.splice(Math.floor(s.rnd() * s.ids.length), 1)[0];
        for (const table of ["version_review", "version_accepted_v2"]) both(`DELETE FROM ${table} WHERE version_id IN (SELECT id FROM versions WHERE participant = ?)`, p);
        both("DELETE FROM versions WHERE participant = ?", p);
      }
      if (round === 5) {
        const p = A.raw.prepare("SELECT id FROM participants WHERE id NOT IN (SELECT participant FROM credentials WHERE kind = 'google') LIMIT 1").get().id;
        both("INSERT INTO credentials (participant, kind, google_sub, created_at) VALUES (?, 'google', 'late', ?)", p, iso(t));
      }
    }
  });

  it("rebuilds when there are too many changes or the copy is a day old", async () => {
    const db = fakeD1();
    const t = Date.parse("2026-10-05T10:00:00Z");
    const sql = "SELECT p.id, p.review, 0 AS google, 1 AS verified FROM participants p";
    db.raw.prepare("INSERT INTO participants (id, created_at) VALUES ('a', ?)").run(iso(t));
    const first = await loadAggInputs(db, { participantsSql: sql, now: t });
    expect(first.rebuilt).toBe(true);
    const second = await loadAggInputs(db, { participantsSql: sql, now: t + HOUR });
    expect(second.rebuilt).toBe(false);
    const late = await loadAggInputs(db, { participantsSql: sql, now: t + 25 * HOUR });
    expect(late.rebuilt).toBe(true);
    const ins = db.raw.prepare("INSERT INTO participants (id, created_at) VALUES (?, ?)");
    for (let i = 0; i < 2100; i++) ins.run("n" + i, iso(t));
    const many = await loadAggInputs(db, { participantsSql: sql, now: t + 26 * HOUR });
    expect(many.rebuilt).toBe(true);
    expect(many.participants.length).toBe(2101);
  });

  // 15.12.2026: גם הסטטיסטיקה החיה ודפי הניהול קוראים מהתמונה — חברי הקבוצות נשמרים, ושני קוראים במקביל לא דורסים זה את זה
  it("keeps group members and refreshes them only when membership can change", async () => {
    const db = fakeD1();
    const t = Date.parse("2026-10-05T10:00:00Z");
    const sql = "SELECT p.id, p.review, 0 AS google, 1 AS verified FROM participants p";
    const groupsSql = "SELECT m.group_id, e.participant FROM emails e JOIN group_members m ON m.email_hash = e.hash";
    const run = (sql2, ...a) => db.raw.prepare(sql2).run(...a);
    run("INSERT INTO groups (id, name_enc, created_at) VALUES ('g', 'x', 'x')");
    for (const id of ["a", "b"]) {
      run("INSERT INTO participants (id, created_at) VALUES (?, ?)", id, iso(t));
      run("INSERT INTO emails (hash, participant, enc, source, verified, created_at) VALUES (?, ?, 'e', 'password', 1, ?)", "h" + id, id, iso(t));
    }
    run("INSERT INTO group_members (group_id, email_hash) VALUES ('g', 'ha')");
    const load = (now) => loadAggInputs(db, { participantsSql: sql, groupsSql, now });
    expect((await load(t)).groups).toEqual([{ group_id: "g", participant: "a" }]);
    const flag = () => db.raw.prepare("SELECT COALESCE((SELECT n FROM agg_flags WHERE name = 'g'), 0) AS n").get().n;
    const before = flag();
    // מייל שלא נרשם ברשימה, או הרשמה של מי שאינו ברשימה — לא משנים חברות ולא מזיזים את המונה
    run("INSERT INTO group_members (group_id, email_hash) VALUES ('g', 'nobody')");
    run("INSERT INTO participants (id, created_at) VALUES ('c', ?)", iso(t));
    run("INSERT INTO emails (hash, participant, enc, source, verified, created_at) VALUES ('hc', 'c', 'e', 'password', 1, ?)", iso(t));
    expect(flag()).toBe(before);
    // חבר שנרשם — המונה זז, והחברות נקראת מחדש
    run("INSERT INTO group_members (group_id, email_hash) VALUES ('g', 'hb')");
    expect(flag()).toBe(before + 1);
    const next = await load(t + 60_000);
    expect(next.groups.map((r) => r.participant).sort()).toEqual(["a", "b"]);
    expect(next.rebuilt).toBe(false);
    // הצבירה השעתית (בלי חברות) לא מוחקת את החברות השמורה
    await loadAggInputs(db, { participantsSql: sql, now: t + 120_000 });
    run("UPDATE participants SET review = 1 WHERE id = 'a'");
    await loadAggInputs(db, { participantsSql: sql, now: t + 180_000 });
    expect(JSON.parse(db.raw.prepare("SELECT data FROM agg_snapshot WHERE part = 'g'").get().data)).toHaveLength(2);
  });

  it("a writer that read an older copy does not overwrite a newer one", async () => {
    const db = fakeD1();
    const t = Date.parse("2026-10-05T10:00:00Z");
    const sql = "SELECT p.id, p.review, 0 AS google, 1 AS verified FROM participants p";
    db.raw.prepare("INSERT INTO participants (id, created_at) VALUES ('a', ?)").run(iso(t));
    await loadAggInputs(db, { participantsSql: sql, now: t });
    db.raw.prepare("INSERT INTO participants (id, created_at) VALUES ('b', ?)").run(iso(t));
    // קורא איטי: קרא את התמונה לפני שאחר שמר, וכותב אחריו
    const realBatch = db.batch.bind(db);
    let held = null;
    db.batch = async (stmts) => {
      if (!held && stmts.some((s) => /UPDATE agg_snapshot SET data/.test(s.sql))) { held = stmts; return new Promise(() => {}); }
      return realBatch(stmts);
    };
    loadAggInputs(db, { participantsSql: sql, now: t + 1000 });
    await new Promise((r) => setTimeout(r, 0));
    db.batch = realBatch;
    db.raw.prepare("INSERT INTO participants (id, created_at) VALUES ('c', ?)").run(iso(t));
    const fresh = await loadAggInputs(db, { participantsSql: sql, now: t + 2000 });
    expect(fresh.saved).toBe(true);
    const late = await realBatch(held);
    expect(late[0].meta.changes).toBe(0);
    const after = await loadAggInputs(db, { participantsSql: sql, now: t + 3000 });
    expect(after.participants.map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(after.changes).toBe(0);
  });

  // 15.12.2026: אחרי פריסה ארבע בקשות בנו את התמונה במקביל. עכשיו רק אחת בונה, והשאר מחכות לה או ממשיכות מהתמונה הקיימת
  it("only one full build runs at a time", async () => {
    const db = fakeD1();
    const t = Date.parse("2026-10-05T10:00:00Z");
    const sql = "SELECT p.id, p.review, 0 AS google, 1 AS verified FROM participants p";
    for (const id of ["a", "b", "c"]) db.raw.prepare("INSERT INTO participants (id, created_at) VALUES (?, ?)").run(id, iso(t));
    const realBatch = db.batch.bind(db);
    let builds = 0;
    db.batch = async (stmts) => {
      if (stmts.some((s) => /FROM versions ORDER BY id/.test(s.sql))) builds++;
      await new Promise((r) => setTimeout(r, 20)); // כמו מאגר אמיתי ברשת: הבקשות חופפות
      return realBatch(stmts);
    };
    const four = await Promise.all([0, 1, 2, 3].map((i) => loadAggInputs(db, { participantsSql: sql, now: t + i })));
    expect(builds).toBe(1);
    for (const r of four) expect(r.participants.map((p) => p.id)).toEqual(["a", "b", "c"]);
    // התמונה בת יום: רק אחת בונה, והשאר ממשיכות מהתמונה הקיימת בחישוב המצטבר
    db.raw.prepare("INSERT INTO participants (id, created_at) VALUES ('d', ?)").run(iso(t));
    builds = 0;
    const late = await Promise.all([0, 1, 2].map((i) => loadAggInputs(db, { participantsSql: sql, now: t + 25 * HOUR + i })));
    expect(builds).toBe(1);
    for (const r of late) expect(r.participants.map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
    // הנעילה משתחררת: הבנייה הבאה לא מחכה
    expect(db.raw.prepare("SELECT n FROM agg_flags WHERE name = 'rb'").get().n).toBe(0);
  });
});
