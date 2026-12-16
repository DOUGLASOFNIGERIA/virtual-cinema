/**
 * PostgreSQL access for the party service.
 *
 * Parties, members and films are relational; chat, presence and activity are
 * JSONB-friendly rows in the same database (migration 0012). Invitation tokens
 * live in the edge schema, which is where the other services look for them.
 */
const { Pool } = require("pg");

let pool = null;

function db() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
    pool.on("error", () => undefined);
  }
  return pool;
}

class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const PARTY_SELECT = `
  SELECT p.id, p.title, p.invite_code, p.visibility, p.status, p.max_guests,
         p.host_id, coalesce(host.display_name, '') AS host_name,
         p.showtime_id, p.starts_at, p.ended_at, p.expires_at, p.created_at,
         m.id AS movie_id, m.slug AS movie_slug, m.title AS movie_title,
         m.runtime_minutes AS movie_runtime, m.age_rating AS movie_age_rating,
         m.accent_hex AS movie_accent, m.is_featured AS movie_featured,
         m.stream_url AS movie_stream_url,
         (SELECT count(*) FROM party_members pm WHERE pm.party_id = p.id) AS member_count
    FROM parties p
    JOIN users host ON host.id = p.host_id
    LEFT JOIN movies m ON m.id = p.movie_id
`;

function movieOf(row) {
  if (!row.movie_id) return undefined;
  const movie = {
    id: row.movie_id,
    slug: row.movie_slug,
    title: row.movie_title,
    runtimeMinutes: row.movie_runtime,
    ageRating: row.movie_age_rating,
    accentHex: row.movie_accent,
    isFeatured: Boolean(row.movie_featured),
  };
  if (row.movie_stream_url) movie.streamUrl = row.movie_stream_url;
  return movie;
}

function partyOf(row, extra = {}) {
  return {
    id: row.id,
    title: row.title,
    inviteCode: row.invite_code,
    visibility: row.visibility,
    status: row.status,
    maxGuests: row.max_guests,
    hostId: row.host_id,
    hostName: row.host_name || undefined,
    movie: movieOf(row),
    showtimeId: row.showtime_id,
    startsAt: row.starts_at,
    endedAt: row.ended_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    memberCount: Number(row.member_count ?? 0),
    ...extra,
  };
}

async function expireIfDue(party) {
  if (!party || !party.expiresAt) return party;
  if (party.status === "ended" || party.status === "cancelled") return party;
  if (new Date(party.expiresAt).getTime() > Date.now()) return party;
  const result = await db().query(
    `UPDATE parties SET status = 'ended', ended_at = now()
      WHERE id = $1 AND status IN ('scheduled', 'live') RETURNING ended_at`,
    [party.id],
  );
  party.status = "ended";
  party.endedAt = result.rows[0]?.ended_at ?? new Date();
  return party;
}

async function members(partyId) {
  const { rows } = await db().query(
    `SELECT pm.user_id, u.handle, u.display_name, pm.role, pm.joined_at, pm.last_seen_at
       FROM party_members pm JOIN users u ON u.id = pm.user_id
      WHERE pm.party_id = $1
      ORDER BY CASE pm.role WHEN 'host' THEN 0 WHEN 'cohost' THEN 1 ELSE 2 END, pm.joined_at`,
    [partyId],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    handle: row.handle,
    displayName: row.display_name,
    role: row.role,
    joinedAt: row.joined_at,
    lastSeenAt: row.last_seen_at,
  }));
}

async function getParty(partyId, userId) {
  const { rows } = await db().query(`${PARTY_SELECT} WHERE p.id = $1`, [partyId]);
  if (!rows.length) throw new StoreError("NOT_FOUND", "That party does not exist.");
  const party = await expireIfDue(partyOf(rows[0]));
  if (userId) {
    const role = await membership(partyId, userId);
    if (role) party.role = role;
  }
  party.members = await members(partyId);
  return party;
}

async function membership(partyId, userId) {
  if (!userId) return null;
  const { rows } = await db().query(
    `SELECT role FROM party_members WHERE party_id = $1 AND user_id = $2`,
    [partyId, userId],
  );
  return rows[0]?.role ?? null;
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ""));
}

async function createParty(input) {
  const client = await db().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `INSERT INTO parties (host_id, movie_id, showtime_id, title, invite_code, visibility, max_guests, starts_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        input.hostId,
        isUuid(input.movieId) ? input.movieId : null,
        isUuid(input.showtimeId) ? input.showtimeId : null,
        input.title,
        input.code,
        input.visibility,
        input.maxGuests,
        input.startsAt ?? null,
      ],
    );
    const partyId = rows[0].id;
    await client.query(`INSERT INTO party_members (party_id, user_id, role) VALUES ($1, $2, 'host')`, [partyId, input.hostId]);
    await client.query(
      `INSERT INTO activity_feed (user_id, actor_id, kind, data) VALUES ($1, $1, 'party_created', $2)`,
      [input.hostId, JSON.stringify({ partyId, title: input.title })],
    );
    await client.query("COMMIT");
    const party = await getParty(partyId, input.hostId);
    party.role = "host";
    return party;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error.code === "23505") throw new StoreError("CODE_COLLISION", "invite code already used");
    throw error;
  } finally {
    client.release();
  }
}

async function listMine(userId) {
  const { rows } = await db().query(
    `${PARTY_SELECT}
       JOIN party_members me ON me.party_id = p.id AND me.user_id = $1
      ORDER BY p.created_at DESC LIMIT 100`,
    [userId],
  );
  const parties = [];
  for (const row of rows) {
    const party = await expireIfDue(partyOf(row, { role: undefined }));
    parties.push(party);
  }
  // role comes from the membership join
  const roles = await db().query(`SELECT party_id, role FROM party_members WHERE user_id = $1`, [userId]);
  const roleByParty = new Map(roles.rows.map((r) => [r.party_id, r.role]));
  for (const party of parties) party.role = roleByParty.get(party.id);
  return parties;
}

async function findByCode(code) {
  const { rows } = await db().query(
    `SELECT p.id, p.status, p.expires_at FROM parties p WHERE p.invite_code = upper($1)`,
    [String(code || "").trim()],
  );
  if (!rows.length) throw new StoreError("NOT_FOUND", "No party with that code.");
  const party = await expireIfDue({ id: rows[0].id, status: rows[0].status, expiresAt: rows[0].expires_at });
  if (party.status === "ended" || party.status === "cancelled") {
    throw new StoreError("CONFLICT", "That party has ended.");
  }
  return party.id;
}

async function join(partyId, userId) {
  const party = await getParty(partyId);
  if (party.status === "ended" || party.status === "cancelled") {
    throw new StoreError("CONFLICT", "That party has ended.");
  }
  try {
    await db().query(
      `INSERT INTO party_members (party_id, user_id, role) VALUES ($1, $2, 'guest')
       ON CONFLICT (party_id, user_id) DO NOTHING`,
      [partyId, userId],
    );
  } catch (error) {
    if (String(error.message).toLowerCase().includes("full") || error.code === "54000") {
      throw new StoreError("PARTY_FULL", "This party is full.");
    }
    throw error;
  }
  await db().query(
    `INSERT INTO activity_feed (user_id, actor_id, kind, data) VALUES ($1, $1, 'party_joined', $2)`,
    [userId, JSON.stringify({ partyId, title: party.title })],
  );
  return getParty(partyId, userId);
}

async function leave(partyId, userId) {
  const role = await membership(partyId, userId);
  if (!role) throw new StoreError("FORBIDDEN", "You are not in this party.");
  if (role === "host") throw new StoreError("FORBIDDEN", "The host cannot leave; end the party instead.");
  await db().query(`DELETE FROM party_members WHERE party_id = $1 AND user_id = $2`, [partyId, userId]);
}

async function setStatus(partyId, hostId, status) {
  const { rowCount } = await db().query(
    `UPDATE parties SET status = $3,
            ended_at = CASE WHEN $3 IN ('ended', 'cancelled') THEN now() ELSE ended_at END
      WHERE id = $1 AND host_id = $2`,
    [partyId, hostId, status],
  );
  if (!rowCount) {
    const role = await membership(partyId, hostId);
    if (!role) throw new StoreError("NOT_FOUND", "That party does not exist.");
    throw new StoreError("FORBIDDEN", "Only the host can change the party state.");
  }
  return getParty(partyId, hostId);
}

async function extend(partyId, hostId, hours) {
  const { rowCount } = await db().query(
    `UPDATE parties
        SET expires_at = greatest(expires_at, now()) + make_interval(hours => $3)
      WHERE id = $1 AND host_id = $2 AND status IN ('scheduled', 'live')`,
    [partyId, hostId, hours],
  );
  if (!rowCount) {
    const { rows } = await db().query(`SELECT 1 FROM parties WHERE id = $1`, [partyId]);
    if (!rows.length) throw new StoreError("NOT_FOUND", "That party does not exist.");
    throw new StoreError("FORBIDDEN", "Only the host can extend a live party.");
  }
  return getParty(partyId, hostId);
}

// --- invites ---------------------------------------------------------------

function inviteOf(row) {
  return {
    token: row.token,
    partyId: row.party_id,
    inviterId: row.inviter_id,
    email: row.email ?? undefined,
    label: row.label ?? undefined,
    maxUses: Number(row.max_uses),
    uses: Number(row.uses),
    expiresAt: new Date(Number(row.expires_at)).toISOString(),
    createdAt: new Date(Number(row.created_at)).toISOString(),
  };
}

async function createInvite(partyId, inviterId, token, { label, ttlHours = 24, maxUses = 1 }) {
  const now = Date.now();
  const expiresAt = now + Math.max(1, Math.min(168, Number(ttlHours) || 24)) * 3_600_000;
  const { rows } = await db().query(
    `INSERT INTO edge.invite_tokens (token, party_id, inviter_id, label, max_uses, uses, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5, 0, $6, $7) RETURNING *`,
    [token, partyId, inviterId, label ?? null, Math.max(1, Math.min(20, Number(maxUses) || 1)), expiresAt, now],
  );
  return inviteOf(rows[0]);
}

async function inviteByToken(token) {
  const { rows } = await db().query(`SELECT * FROM edge.invite_tokens WHERE token = $1`, [token]);
  return rows[0] ? inviteOf(rows[0]) : null;
}

async function previewInvite(token) {
  const invite = await inviteByToken(token);
  if (!invite) throw new StoreError("NOT_FOUND", "That invitation does not exist.");
  const party = await getParty(invite.partyId);
  const valid =
    !party.status.match(/ended|cancelled/) &&
    new Date(invite.expiresAt).getTime() > Date.now() &&
    invite.uses < invite.maxUses;
  return {
    partyId: party.id,
    title: party.title,
    hostName: party.hostName ?? "Host",
    status: party.status,
    movie: party.movie,
    expiresAt: invite.expiresAt,
    valid,
  };
}

async function acceptInvite(token, userId) {
  const invite = await inviteByToken(token);
  if (!invite) throw new StoreError("NOT_FOUND", "That invitation does not exist.");
  if (new Date(invite.expiresAt).getTime() <= Date.now()) throw new StoreError("CONFLICT", "That invite has expired.");
  if (invite.uses >= invite.maxUses) throw new StoreError("CONFLICT", "That invite has already been used.");
  const party = await join(invite.partyId, userId);
  await db().query(`UPDATE edge.invite_tokens SET uses = uses + 1 WHERE token = $1`, [token]);
  await db().query(
    `INSERT INTO activity_feed (user_id, actor_id, kind, data) VALUES ($1, $1, 'invite_accepted', $2)`,
    [userId, JSON.stringify({ partyId: invite.partyId, title: party.title })],
  );
  return party;
}

// --- chat / presence / activity ----------------------------------------------

function messageOf(row) {
  return {
    id: row.id,
    partyId: row.party_id,
    seq: Number(row.seq),
    author: { userId: row.user_id, handle: row.handle ?? "guest", displayName: row.display_name ?? "Guest" },
    kind: row.kind,
    body: row.body,
    gift: row.gift ?? null,
    createdAt: row.created_at,
  };
}

const MESSAGE_SELECT = `
  SELECT c.id, c.party_id, c.seq, c.user_id, c.kind, c.body, c.gift, c.created_at,
         u.handle, u.display_name
    FROM chat_messages c LEFT JOIN users u ON u.id = c.user_id
`;

async function insertMessage(partyId, userId, { kind = "text", body = "", gift = null }) {
  const { rows } = await db().query(
    `WITH inserted AS (
       INSERT INTO chat_messages (party_id, user_id, kind, body, gift)
       VALUES ($1, $2, $3, $4, $5) RETURNING *
     )
     SELECT i.*, u.handle, u.display_name
       FROM inserted i LEFT JOIN users u ON u.id = i.user_id`,
    [partyId, userId, kind, body, gift ? JSON.stringify(gift) : null],
  );
  return messageOf(rows[0]);
}

async function listMessages(partyId, before = 0, limit = 50) {
  const capped = Math.max(1, Math.min(100, Number(limit) || 50));
  const { rows } = before
    ? await db().query(`${MESSAGE_SELECT} WHERE c.party_id = $1 AND c.seq < $2 ORDER BY c.seq DESC LIMIT $3`, [partyId, before, capped])
    : await db().query(`${MESSAGE_SELECT} WHERE c.party_id = $1 ORDER BY c.seq DESC LIMIT $2`, [partyId, capped]);
  const messages = rows.map(messageOf).reverse();
  const nextBefore = rows.length ? Number(rows[rows.length - 1].seq) : 0;
  return { messages, nextBefore };
}

function presenceOf(row) {
  return {
    userId: row.user_id,
    handle: row.handle,
    displayName: row.display_name,
    state: row.state,
    lastSeenAt: row.last_seen_at,
  };
}

async function presenceList(partyId) {
  const { rows } = await db().query(
    `SELECT pp.user_id, u.handle, u.display_name, pp.state, pp.last_seen_at
       FROM party_presence pp JOIN users u ON u.id = pp.user_id
      WHERE pp.party_id = $1 ORDER BY pp.last_seen_at`,
    [partyId],
  );
  return rows.map(presenceOf);
}

async function presenceUpsert(partyId, userId) {
  const { rows } = await db().query(
    `INSERT INTO party_presence (party_id, user_id, state, last_seen_at)
     VALUES ($1, $2, 'here', now())
     ON CONFLICT (party_id, user_id) DO UPDATE SET state = 'here', last_seen_at = now()
     RETURNING *`,
    [partyId, userId],
  );
  const profile = await db().query(`SELECT handle, display_name FROM users WHERE id = $1`, [userId]);
  return presenceOf({ ...rows[0], ...profile.rows[0] });
}

async function presenceRemove(partyId, userId) {
  await db().query(`DELETE FROM party_presence WHERE party_id = $1 AND user_id = $2`, [partyId, userId]);
}

async function recordActivity(userId, kind, data, actorId = userId) {
  await db().query(
    `INSERT INTO activity_feed (user_id, actor_id, kind, data) VALUES ($1, $2, $3, $4)`,
    [userId, actorId, kind, JSON.stringify(data ?? {})],
  );
}

async function listActivity(userId, limit = 30) {
  const capped = Math.max(1, Math.min(100, Number(limit) || 30));
  const { rows } = await db().query(
    `SELECT id, user_id, kind, data, created_at FROM activity_feed
      WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, capped],
  );
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    type: row.kind,
    data: row.data ?? {},
    createdAt: row.created_at,
    at: row.created_at,
  }));
}

module.exports = {
  db,
  StoreError,
  getParty,
  membership,
  createParty,
  listMine,
  findByCode,
  join,
  leave,
  setStatus,
  extend,
  createInvite,
  inviteByToken,
  previewInvite,
  acceptInvite,
  insertMessage,
  listMessages,
  presenceList,
  presenceUpsert,
  presenceRemove,
  recordActivity,
  listActivity,
  partyOf,
};
