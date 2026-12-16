/**
 * Party API + WebSocket hub, hosted as a Vercel Function (Node).
 *
 * Public paths live under RT_URL_PREFIX (/rt-api by default):
 *   /rt-api/api/v1/...   JSON API
 *   /rt-api/ws/parties/<id>?access_token=...   WebSocket
 *
 * All state is PostgreSQL; instances fan out through LISTEN/NOTIFY.
 */
const crypto = require("crypto");
const { verifyToken, bearerToken } = require("./auth");
const store = require("./store");
const hub = require("./hub");

const PREFIX = (process.env.RT_URL_PREFIX || "/rt-api").replace(/\/+$/, "");
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

function fail(res, status, code, message) {
  json(res, status, { error: { code, message } });
}

async function readJson(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string" && req.body) {
    try {
      return JSON.parse(req.body);
    } catch {
      throw new HttpError(400, "bad_request", "Request body was not valid JSON.");
    }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "bad_request", "Request body was not valid JSON.");
  }
}

function userOf(req) {
  const token = bearerToken(req);
  const claims = verifyToken(token);
  if (!claims) throw new HttpError(401, "unauthorized", "Sign in first.");
  return claims;
}

function optionalUser(req) {
  return verifyToken(bearerToken(req));
}

function newInviteCode() {
  const bytes = crypto.randomBytes(8);
  let out = "";
  for (const byte of bytes) out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return out;
}

function newToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function normalizeVisibility(raw) {
  switch (String(raw || "").toLowerCase()) {
    case "", "private", "friends", "invite":
      return "invite";
    case "link":
    case "unlisted":
      return "link";
    case "public":
    case "open":
      return "public";
    default:
      return "invite";
  }
}

function publicPartyUrl(req) {
  const configured = (process.env.PARTY_APP_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const origin = `https://${req.headers.host}`;
  return `${origin}/party`;
}

function mapError(error) {
  if (error instanceof HttpError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof store.StoreError) {
    const status =
      error.code === "NOT_FOUND" ? 404 :
      error.code === "FORBIDDEN" ? 403 :
      error.code === "PARTY_FULL" ? 409 :
      error.code === "CONFLICT" ? 409 : 400;
    return { status, code: error.code.toLowerCase(), message: error.message };
  }
  return { status: 500, code: "internal_error", message: "Something went wrong on our side." };
}

async function createParty(req, claims) {
  const input = await readJson(req);
  const title = String(input.title ?? "").trim() || "Movie night";
  if ([...title].length > 80) throw new HttpError(422, "invalid_title", "A party title is at most 80 characters.");
  let startsAt = null;
  if (input.startsAt) {
    const parsed = new Date(input.startsAt);
    if (Number.isNaN(parsed.getTime())) throw new HttpError(422, "invalid_start", "startsAt must be a timestamp.");
    startsAt = parsed.toISOString();
  }
  const maxGuests = Math.max(2, Math.min(24, Number(input.maxGuests) || 8));
  const visibility = normalizeVisibility(input.visibility);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await store.createParty({
        hostId: claims.sub,
        title,
        movieId: input.movieId,
        showtimeId: input.showtimeId,
        visibility,
        maxGuests,
        startsAt,
        code: newInviteCode(),
      });
    } catch (error) {
      if (!(error instanceof store.StoreError) || error.code !== "CODE_COLLISION") throw error;
    }
  }
  throw new HttpError(500, "could_not_create", "Could not allocate an invite code.");
}

async function route(req, res, url) {
  const method = req.method;
  const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) || "/" : url.pathname;

  if (path === "/healthz") {
    let postgres = true;
    try {
      await store.db().query("SELECT 1");
    } catch {
      postgres = false;
    }
    return json(res, postgres ? 200 : 503, {
      service: "realtime-node",
      status: postgres ? "ok" : "degraded",
      checks: { postgres },
    });
  }

  if (path === "/" ) {
    return json(res, 200, { service: "realtime-node", version: "1.0.0" });
  }

  // --- parties --------------------------------------------------------------
  if (path === "/api/v1/parties" && method === "GET") {
    const claims = userOf(req);
    const parties = await store.listMine(claims.sub);
    return json(res, 200, { parties });
  }
  if (path === "/api/v1/me/parties" && method === "GET") {
    const claims = userOf(req);
    const parties = await store.listMine(claims.sub);
    return json(res, 200, { parties });
  }
  if (path === "/api/v1/parties" && method === "POST") {
    const claims = userOf(req);
    const party = await createParty(req, claims);
    return json(res, 201, party);
  }
  if (path === "/api/v1/parties/join" && method === "POST") {
    const claims = userOf(req);
    const input = await readJson(req);
    const code = String(input.code ?? "").trim();
    if (!code) throw new HttpError(422, "invalid_code", "Enter an invite code.");
    const partyId = await store.findByCode(code);
    const party = await store.join(partyId, claims.sub);
    return json(res, 200, party);
  }

  const partyMatch = path.match(/^\/api\/v1\/parties\/([0-9a-f-]+)(?:\/(join|leave|status|extend|messages|presence|invites))?$/i);
  if (partyMatch) {
    const claims = userOf(req);
    const partyId = partyMatch[1];
    const action = partyMatch[2] || "";

    if (!action && method === "GET") {
      const role = await store.membership(partyId, claims.sub);
      if (!role) throw new HttpError(403, "not_member", "You are not on this party's guest list.");
      return json(res, 200, await store.getParty(partyId, claims.sub));
    }
    if (action === "join" && method === "POST") {
      return json(res, 200, await store.join(partyId, claims.sub));
    }
    if (action === "leave" && method === "POST") {
      await store.leave(partyId, claims.sub);
      return json(res, 200, { ok: true });
    }
    if (action === "status" && method === "POST") {
      const input = await readJson(req);
      const status = String(input.status ?? "");
      if (!["live", "ended", "cancelled"].includes(status)) {
        throw new HttpError(422, "invalid_status", "status must be live, ended or cancelled.");
      }
      return json(res, 200, await store.setStatus(partyId, claims.sub, status));
    }
    if (action === "extend" && method === "POST") {
      const input = await readJson(req);
      const hours = Number(input.hours) || 24;
      if (hours < 1 || hours > 72) throw new HttpError(422, "invalid_hours", "Extend by 1 to 72 hours.");
      return json(res, 200, await store.extend(partyId, claims.sub, hours));
    }
    if (action === "messages" && method === "GET") {
      const role = await store.membership(partyId, claims.sub);
      if (!role) throw new HttpError(403, "not_member", "You are not on this party's guest list.");
      const before = Number(url.searchParams.get("before")) || 0;
      const limit = Number(url.searchParams.get("limit")) || 50;
      return json(res, 200, await store.listMessages(partyId, before, limit));
    }
    if (action === "presence" && method === "GET") {
      const members = await store.presenceList(partyId);
      return json(res, 200, { members });
    }
    if (action === "invites" && method === "POST") {
      const input = await readJson(req);
      const token = newToken();
      const invite = await store.createInvite(partyId, claims.sub, token, {
        label: input.label ? String(input.label).slice(0, 120) : undefined,
        ttlHours: input.ttlHours,
        maxUses: input.maxUses,
      });
      return json(res, 201, { invite, link: `${publicPartyUrl(req)}/join/${token}` });
    }
  }

  // --- invites ---------------------------------------------------------------
  const inviteMatch = path.match(/^\/api\/v1\/invites\/([A-Za-z0-9_-]+)(?:\/(accept))?$/);
  if (inviteMatch) {
    const token = inviteMatch[1];
    if (!inviteMatch[2] && method === "GET") {
      return json(res, 200, await store.previewInvite(token));
    }
    if (inviteMatch[2] === "accept" && method === "POST") {
      const claims = userOf(req);
      return json(res, 200, await store.acceptInvite(token, claims.sub));
    }
  }

  // --- activity ---------------------------------------------------------------
  if (path === "/api/v1/me/activity" && method === "GET") {
    const claims = userOf(req);
    const limit = Number(url.searchParams.get("limit")) || 30;
    const items = await store.listActivity(claims.sub, limit);
    return json(res, 200, { items, activity: items });
  }

  throw new HttpError(404, "not_found", "No such endpoint.");
}

async function handler(req, res) {
  const origin = req.headers.origin;
  const allowed = String(process.env.REALTIME_ALLOWED_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean);
  if (origin && (allowed.includes("*") || allowed.includes(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "authorization,content-type,idempotency-key,x-request-id,x-client");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  }
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  // --- WebSocket upgrade ------------------------------------------------------
  if (String(req.headers.upgrade || "").toLowerCase() === "websocket") {
    const match = url.pathname.match(/^(?:\/rt-api)?\/ws\/parties\/([0-9a-f-]+)$/i);
    if (!match) {
      res.statusCode = 404;
      res.end("no such socket");
      return;
    }
    const claims = verifyToken(url.searchParams.get("access_token") || url.searchParams.get("token") || bearerToken(req));
    if (!claims) {
      res.statusCode = 401;
      res.end("unauthorized");
      return;
    }
    const allowedOrigin = !origin || allowed.includes("*") || allowed.includes(origin) || origin.includes(req.headers.host || "");
    if (!allowedOrigin) {
      res.statusCode = 403;
      res.end("origin not allowed");
      return;
    }
    const partyId = match[1];
    const role = await store.membership(partyId, claims.sub).catch(() => null);
    if (!role) {
      res.statusCode = 403;
      res.end("not a member");
      return;
    }
    try {
      const party = await store.getParty(partyId, claims.sub);
      if (party.status === "ended" || party.status === "cancelled") {
        res.statusCode = 409;
        res.end("party has ended");
        return;
      }
    } catch {
      /* fall through to the socket; presence is best effort */
    }
    await hub.ensureListener();
    const closed = new Promise((resolve) => req.socket.once("close", resolve));
    hub.handleUpgrade(req, req.socket, {
      partyId,
      userId: claims.sub,
      handle: claims.handle || "guest",
      displayName: claims.name || claims.handle || "Guest",
      role,
    });
    // Keep the invocation alive while the socket is open.
    await closed;
    return;
  }

  try {
    await route(req, res, url);
  } catch (error) {
    const mapped = mapError(error);
    if (mapped.status >= 500) {
      // eslint-disable-next-line no-console
      console.error("[realtime-node]", error);
    }
    if (!res.headersSent) fail(res, mapped.status, mapped.code, mapped.message);
  }
}

module.exports = handler;
module.exports.config = { maxDuration: 300 };
