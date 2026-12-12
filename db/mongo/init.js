// =============================================================================
// db/mongo/init.js  ::  OWNER: services/realtime (Go)
// Run once against the target database:  mongosh <uri>/virtualcinema init.js
// =============================================================================

const db = db.getSiblingDB("virtualcinema");

function ensure(name, validator, indexes) {
  const existing = db.getCollectionNames().includes(name);
  if (existing) {
    db.runCommand({ collMod: name, validator, validationLevel: "strict" });
  } else {
    db.createCollection(name, { validator, validationLevel: "strict" });
  }
  for (const spec of indexes) {
    db.getCollection(name).createIndex(spec.keys, spec.options || {});
  }
  print(`  ok  ${name}`);
}

print("virtualcinema :: collections");

// ---------------------------------------------------------------------------
// chat_messages — append-only transcript per party.
// ---------------------------------------------------------------------------
ensure(
  "chat_messages",
  {
    $jsonSchema: {
      bsonType: "object",
      required: ["partyId", "authorId", "body", "kind", "createdAt"],
      additionalProperties: false,
      properties: {
        _id:       { bsonType: "objectId" },
        partyId:   { bsonType: "string", description: "parties.id (uuid)" },
        authorId:  { bsonType: "string", description: "users.id (uuid)" },
        authorName:{ bsonType: "string", maxLength: 60 },
        body:      { bsonType: "string", maxLength: 2000 },
        kind:      {
          bsonType: "string",
          enum: ["text", "system", "gift", "reaction", "join", "leave"],
        },
        // Populated for kind = "gift" so the client can render the arrival card.
        gift: {
          bsonType: "object",
          additionalProperties: false,
          properties: {
            catalogItemId: { bsonType: "string" },
            sku:           { bsonType: "string" },
            glyph:         { bsonType: "string" },
            name:          { bsonType: "string" },
            message:       { bsonType: "string", maxLength: 280 },
          },
        },
        createdAt: { bsonType: "date" },
        seq:       { bsonType: "long", description: "monotonic per party" },
      },
    },
  },
  [
    // Transcript replay: newest-first pagination within one party.
    { keys: { partyId: 1, seq: -1 }, options: { name: "party_seq" } },
    // Retention sweeps by age.
    { keys: { createdAt: 1 }, options: { name: "created_ttl", expireAfterSeconds: 60 * 60 * 24 * 90 } },
  ]
);

// ---------------------------------------------------------------------------
// party_events — the analytics/debug firehose. Short retention.
// ---------------------------------------------------------------------------
ensure(
  "party_events",
  {
    $jsonSchema: {
      bsonType: "object",
      required: ["partyId", "type", "at"],
      additionalProperties: true,
      properties: {
        _id:     { bsonType: "objectId" },
        partyId: { bsonType: "string" },
        type:    {
          bsonType: "string",
          enum: ["created", "joined", "left", "started", "ended", "gift_sent", "playback"],
        },
        userId:  { bsonType: "string" },
        at:      { bsonType: "date" },
        data:    { bsonType: "object" },
      },
    },
  },
  [
    { keys: { partyId: 1, at: -1 }, options: { name: "party_at" } },
    { keys: { type: 1, at: -1 }, options: { name: "type_at" } },
    { keys: { at: 1 }, options: { name: "event_ttl", expireAfterSeconds: 60 * 60 * 24 * 30 } },
  ]
);

// ---------------------------------------------------------------------------
// presence — live heartbeat, TTL'd. The WebSocket hub is authoritative; this
// exists so a second Go instance can see who is connected elsewhere.
// ---------------------------------------------------------------------------
ensure(
  "presence",
  {
    $jsonSchema: {
      bsonType: "object",
      required: ["partyId", "userId", "state", "at"],
      additionalProperties: false,
      properties: {
        _id:       { bsonType: "objectId" },
        partyId:   { bsonType: "string" },
        userId:    { bsonType: "string" },
        displayName: { bsonType: "string" },
        state:     { bsonType: "string", enum: ["here", "away", "typing"] },
        connectionId: { bsonType: "string" },
        at:        { bsonType: "date" },
      },
    },
  },
  [
    // One presence row per (party, user): upsert on this key.
    { keys: { partyId: 1, userId: 1 }, options: { name: "party_user", unique: true } },
    // A stale heartbeat disappears without a cleanup job.
    { keys: { at: 1 }, options: { name: "presence_ttl", expireAfterSeconds: 90 } },
  ]
);

// ---------------------------------------------------------------------------
// activity — the member-facing "what happened" feed.
// ---------------------------------------------------------------------------
ensure(
  "activity",
  {
    $jsonSchema: {
      bsonType: "object",
      required: ["userId", "type", "at"],
      additionalProperties: false,
      properties: {
        _id:     { bsonType: "objectId" },
        userId:  { bsonType: "string" },
        type:    {
          bsonType: "string",
          enum: ["ticket", "party_joined", "gift_received", "gift_sent",
                 "listing_sold", "listing_bought", "login", "verified"],
        },
        at:      { bsonType: "date" },
        actorId: { bsonType: "string" },
        data:    { bsonType: "object" },
        readAt:  { bsonType: ["date", "null"] },
      },
    },
  },
  [
    { keys: { userId: 1, at: -1 }, options: { name: "user_at" } },
    { keys: { userId: 1, readAt: 1 }, options: { name: "unread" } },
    { keys: { at: 1 }, options: { name: "activity_ttl", expireAfterSeconds: 60 * 60 * 24 * 365 } },
  ]
);

print("virtualcinema :: done");
