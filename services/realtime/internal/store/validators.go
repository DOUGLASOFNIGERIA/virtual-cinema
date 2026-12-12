package store

// The JSON schemas below are the machine copy of db/mongo/init.js. They are
// kept as extended JSON strings so the Go bootstrap can install exactly the
// validator that the documented mongosh script installs.

const chatValidator = `{
  "$jsonSchema": {
    "bsonType": "object",
    "required": ["partyId", "authorId", "body", "kind", "createdAt"],
    "additionalProperties": false,
    "properties": {
      "_id":        { "bsonType": "objectId" },
      "partyId":    { "bsonType": "string" },
      "authorId":   { "bsonType": "string" },
      "authorName": { "bsonType": "string", "maxLength": 60 },
      "body":       { "bsonType": "string", "maxLength": 2000 },
      "kind": {
        "bsonType": "string",
        "enum": ["text", "system", "gift", "reaction", "join", "leave"]
      },
      "gift": {
        "bsonType": "object",
        "additionalProperties": false,
        "properties": {
          "catalogItemId": { "bsonType": "string" },
          "sku":           { "bsonType": "string" },
          "glyph":         { "bsonType": "string" },
          "name":          { "bsonType": "string" },
          "message":       { "bsonType": "string", "maxLength": 280 }
        }
      },
      "createdAt": { "bsonType": "date" },
      "seq":       { "bsonType": "long" }
    }
  }
}`

const eventsValidator = `{
  "$jsonSchema": {
    "bsonType": "object",
    "required": ["partyId", "type", "at"],
    "additionalProperties": true,
    "properties": {
      "_id":     { "bsonType": "objectId" },
      "partyId": { "bsonType": "string" },
      "type": {
        "bsonType": "string",
        "enum": ["created", "joined", "left", "started", "ended", "gift_sent", "playback"]
      },
      "userId": { "bsonType": "string" },
      "at":     { "bsonType": "date" },
      "data":   { "bsonType": "object" }
    }
  }
}`

const presenceValidator = `{
  "$jsonSchema": {
    "bsonType": "object",
    "required": ["partyId", "userId", "state", "at"],
    "additionalProperties": false,
    "properties": {
      "_id":          { "bsonType": "objectId" },
      "partyId":      { "bsonType": "string" },
      "userId":       { "bsonType": "string" },
      "displayName":  { "bsonType": "string" },
      "state":        { "bsonType": "string", "enum": ["here", "away", "typing"] },
      "connectionId": { "bsonType": "string" },
      "at":           { "bsonType": "date" }
    }
  }
}`

const activityValidator = `{
  "$jsonSchema": {
    "bsonType": "object",
    "required": ["userId", "type", "at"],
    "additionalProperties": false,
    "properties": {
      "_id":     { "bsonType": "objectId" },
      "userId":  { "bsonType": "string" },
      "type": {
        "bsonType": "string",
        "enum": ["ticket", "party_joined", "gift_received", "gift_sent",
                 "listing_sold", "listing_bought", "login", "verified"]
      },
      "at":      { "bsonType": "date" },
      "actorId": { "bsonType": "string" },
      "data":    { "bsonType": "object" },
      "readAt":  { "bsonType": ["date", "null"] }
    }
  }
}`
