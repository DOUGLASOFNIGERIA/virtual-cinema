/**
 * WebSocket hub for party rooms.
 *
 * Vercel's Node runtime exposes the raw socket, so `ws` can complete the
 * upgrade itself. Instances coordinate through PostgreSQL LISTEN/NOTIFY, so a
 * message sent on one instance reaches every instance hosting the same room.
 */
const { Client } = require("pg");
const { WebSocketServer } = require("ws");
const store = require("./store");

const CHANNEL = "realtime_fanout";
const MAX_MESSAGE = 2000;

const wss = new WebSocketServer({ noServer: true });
const rooms = new Map(); // partyId -> Set<ws>
let listener = null;
let listenerReady = null;

function roomOf(partyId) {
  if (!rooms.has(partyId)) rooms.set(partyId, new Set());
  return rooms.get(partyId);
}

function broadcastLocal(partyId, frame) {
  const clients = rooms.get(partyId);
  if (!clients) return;
  const payload = JSON.stringify(frame);
  for (const client of clients) {
    if (client.readyState === client.OPEN) client.send(payload);
  }
}

async function ensureListener() {
  if (listenerReady) return listenerReady;
  listenerReady = (async () => {
    listener = new Client({
      // LISTEN is session state, so it needs the direct (unpooled) endpoint;
      // Neon's transaction pooler would not deliver notifications.
      connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 8000,
    });
    listener.on("notification", (message) => {
      try {
        const { partyId, frame } = JSON.parse(message.payload);
        broadcastLocal(partyId, frame);
      } catch {
        /* ignore malformed notifications */
      }
    });
    listener.on("error", () => {
      listener = null;
      listenerReady = null;
    });
    await listener.connect();
    await listener.query(`LISTEN ${CHANNEL}`);
  })().catch((error) => {
    listenerReady = null;
    throw error;
  });
  return listenerReady;
}

async function publish(partyId, frame) {
  await store.db().query(`SELECT pg_notify($1, $2)`, [CHANNEL, JSON.stringify({ partyId, frame })]);
}

function send(ws, frame) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
}

function contextOf(ws) {
  return ws.vcContext;
}

async function handleFrame(ws, raw) {
  const context = contextOf(ws);
  if (!context) return;
  let frame;
  try {
    frame = JSON.parse(raw.toString());
  } catch {
    send(ws, { type: "error", code: "bad_frame", error: "That message was not valid JSON." });
    return;
  }

  const partyId = context.partyId;

  switch (frame.type) {
    case "ping":
      send(ws, { type: "pong", at: Date.now() });
      return;

    case "chat": {
      const body = String(frame.body ?? "").trim();
      if (!body) {
        send(ws, { type: "error", code: "empty_message", error: "Say something first." });
        return;
      }
      if (body.length > MAX_MESSAGE) {
        send(ws, { type: "error", code: "too_long", error: "That message is too long." });
        return;
      }
      const message = await store.insertMessage(partyId, context.userId, { kind: "text", body });
      await publish(partyId, { type: "chat", message });
      return;
    }

    case "gift": {
      const gift = frame.gift;
      if (!gift || !gift.name) {
        send(ws, { type: "error", code: "invalid_gift", error: "A gift needs a name." });
        return;
      }
      const body = String(frame.body ?? "").slice(0, 140);
      const message = await store.insertMessage(partyId, context.userId, { kind: "gift", body, gift });
      await publish(partyId, { type: "chat", message });
      return;
    }

    case "reaction": {
      const emoji = String(frame.emoji ?? "").slice(0, 16);
      if (!emoji) return;
      await publish(partyId, { type: "reaction", emoji, handle: context.handle, userId: context.userId });
      return;
    }

    case "playback": {
      if (context.role !== "host" && context.role !== "cohost") {
        send(ws, { type: "error", code: "not_host", error: "Only the host controls playback." });
        return;
      }
      const positionSeconds = Math.max(0, Number(frame.positionSeconds) || 0);
      await publish(partyId, {
        type: "playback",
        positionSeconds,
        playing: Boolean(frame.playing),
        userId: context.userId,
      });
      return;
    }

    case "typing":
      await publish(partyId, { type: "typing", userId: context.userId, handle: context.handle });
      return;

    default:
      return;
  }
}

async function onConnection(ws, req, context) {
  ws.vcContext = context;
  roomOf(context.partyId).add(ws);

  try {
    const member = await store.presenceUpsert(context.partyId, context.userId);
    const snapshot = await store.presenceList(context.partyId);
    send(ws, { type: "ready", partyId: context.partyId, userId: context.userId, members: snapshot });
    await publish(context.partyId, { type: "presence", event: "join", member });
  } catch {
    /* presence is best effort; the socket still works */
  }

  ws.on("message", (raw) => {
    handleFrame(ws, raw).catch(() => {
      send(ws, { type: "error", code: "internal", error: "Something went wrong handling that." });
    });
  });

  ws.on("close", async () => {
    const clients = rooms.get(context.partyId);
    if (clients) {
      clients.delete(ws);
      if (!clients.size) rooms.delete(context.partyId);
    }
    try {
      await store.presenceRemove(context.partyId, context.userId);
      await publish(context.partyId, {
        type: "presence",
        event: "leave",
        member: { userId: context.userId, handle: context.handle, displayName: context.displayName },
      });
    } catch {
      /* the instance may be shutting down */
    }
  });

  ws.on("error", () => undefined);
}

/** Completes the WebSocket handshake on a Vercel function's raw socket. */
function handleUpgrade(req, socket, context) {
  wss.handleUpgrade(req, socket, Buffer.alloc(0), (ws) => {
    void onConnection(ws, req, context);
  });
}

async function shutdown() {
  if (listener) {
    await listener.end().catch(() => undefined);
    listener = null;
    listenerReady = null;
  }
}

module.exports = { handleUpgrade, ensureListener, publish, broadcastLocal, shutdown };
