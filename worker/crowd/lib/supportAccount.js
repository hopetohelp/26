import { emailHash, normalizeEmail, open } from "./identity.js";

const participantId = /^[A-Za-z0-9_-]{1,100}$/;
const displayName = async (env, row) => (await open(env, row.name_enc)) || row.username || null;

export async function supportAccountNames(env, ids) {
  const selected = Array.isArray(ids) ? ids.filter(id => typeof id === "string" && participantId.test(id)).slice(0, 450) : [];
  if (!selected.length) return {};
  const { results } = await env.DB.prepare(`
    SELECT p.id, pr.name_enc, c.username
    FROM participants p LEFT JOIN profile pr ON pr.participant = p.id
    LEFT JOIN credentials c ON c.participant = p.id AND c.kind = 'password'
    WHERE p.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(selected)).all();
  return Object.fromEntries(await Promise.all(results.map(async row => [row.id, await displayName(env, row)])));
}

export async function supportAccount(env, { id, email } = {}) {
  const normalized = normalizeEmail(email);
  if (!id && normalized) {
    const saved = await env.DB.prepare("SELECT participant FROM emails WHERE hash = ? AND verified = 1")
      .bind(await emailHash(env, normalized.norm)).first();
    id = saved?.participant;
  }
  if (typeof id !== "string" || !participantId.test(id)) return null;
  const [row, address] = await Promise.all([
    env.DB.prepare(`SELECT p.id, p.created_at, pr.name_enc, c.username,
      (SELECT COUNT(*) FROM participant_visits v WHERE v.participant = p.id) AS visits
      FROM participants p LEFT JOIN profile pr ON pr.participant = p.id
      LEFT JOIN credentials c ON c.participant = p.id AND c.kind = 'password'
      WHERE p.id = ?`).bind(id).first(),
    normalized
      ? env.DB.prepare("SELECT enc, verified FROM emails WHERE hash = ? AND participant = ? AND verified = 1")
        .bind(await emailHash(env, normalized.norm), id).first()
      : env.DB.prepare("SELECT enc, verified FROM emails WHERE participant = ? ORDER BY verified DESC, created_at, hash LIMIT 1")
        .bind(id).first()
  ]);
  if (!row || (normalized && !address)) return null;
  return {
    id: row.id, name: await displayName(env, row), email: await open(env, address?.enc),
    verified: address?.verified === 1, since: row.created_at, visits: row.visits
  };
}
