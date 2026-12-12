package store

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

// Collection names. Kept in one place so the bootstrap, the queries and the
// documented spec in db/mongo/init.js cannot drift apart silently.
const (
	CollChat     = "chat_messages"
	CollEvents   = "party_events"
	CollPresence = "presence"
	CollActivity = "activity"
	collCounters = "party_counters"
)

// GiftRef is the snapshot attached to a gift chat message.
type GiftRef struct {
	CatalogItemID string `bson:"catalogItemId,omitempty" json:"catalogItemId,omitempty"`
	SKU           string `bson:"sku,omitempty" json:"sku,omitempty"`
	Glyph         string `bson:"glyph,omitempty" json:"glyph,omitempty"`
	Name          string `bson:"name,omitempty" json:"name,omitempty"`
	Message       string `bson:"message,omitempty" json:"message,omitempty"`
}

// ChatMessage is one transcript entry.
type ChatMessage struct {
	ID         string    `bson:"-" json:"id"`
	PartyID    string    `bson:"partyId" json:"partyId"`
	AuthorID   string    `bson:"authorId" json:"authorId"`
	AuthorName string    `bson:"authorName,omitempty" json:"authorName,omitempty"`
	Body       string    `bson:"body" json:"body"`
	Kind       string    `bson:"kind" json:"kind"`
	Gift       *GiftRef  `bson:"gift,omitempty" json:"gift,omitempty"`
	CreatedAt  time.Time `bson:"createdAt" json:"createdAt"`
	Seq        int64     `bson:"seq" json:"seq"`
}

type chatDocument struct {
	ID         primitive.ObjectID `bson:"_id,omitempty"`
	PartyID    string             `bson:"partyId"`
	AuthorID   string             `bson:"authorId"`
	AuthorName string             `bson:"authorName,omitempty"`
	Body       string             `bson:"body"`
	Kind       string             `bson:"kind"`
	Gift       *GiftRef           `bson:"gift,omitempty"`
	CreatedAt  time.Time          `bson:"createdAt"`
	Seq        int64              `bson:"seq"`
}

func (d chatDocument) message() ChatMessage {
	return ChatMessage{
		ID:         d.ID.Hex(),
		PartyID:    d.PartyID,
		AuthorID:   d.AuthorID,
		AuthorName: d.AuthorName,
		Body:       d.Body,
		Kind:       d.Kind,
		Gift:       d.Gift,
		CreatedAt:  d.CreatedAt,
		Seq:        d.Seq,
	}
}

// Presence is a live heartbeat for one member in one party.
type Presence struct {
	PartyID      string    `bson:"partyId" json:"partyId"`
	UserID       string    `bson:"userId" json:"userId"`
	DisplayName  string    `bson:"displayName,omitempty" json:"displayName,omitempty"`
	State        string    `bson:"state" json:"state"`
	ConnectionID string    `bson:"connectionId,omitempty" json:"connectionId,omitempty"`
	At           time.Time `bson:"at" json:"at"`
}

// Mongo is the document store for chat, presence and activity.
type Mongo struct {
	client *mongo.Client
	db     *mongo.Database
}

// OpenMongo connects and bootstraps the collections.
func OpenMongo(ctx context.Context, uri, database string) (*Mongo, error) {
	client, err := mongo.Connect(ctx, options.Client().ApplyURI(uri))
	if err != nil {
		return nil, fmt.Errorf("mongo: connect: %w", err)
	}

	pingCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	if err := client.Ping(pingCtx, nil); err != nil {
		_ = client.Disconnect(context.Background())
		return nil, fmt.Errorf("mongo: ping: %w", err)
	}

	store := &Mongo{client: client, db: client.Database(database)}
	if err := store.bootstrap(ctx); err != nil {
		_ = client.Disconnect(context.Background())
		return nil, err
	}
	return store, nil
}

// Close disconnects.
func (m *Mongo) Close(ctx context.Context) { _ = m.client.Disconnect(ctx) }

// Ping checks the server is reachable.
func (m *Mongo) Ping(ctx context.Context) error {
	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return m.client.Ping(pingCtx, nil)
}

// bootstrap mirrors db/mongo/init.js. Running it on every start is idempotent
// and means a fresh database is usable without a manual mongosh step.
func (m *Mongo) bootstrap(ctx context.Context) error {
	specs := []struct {
		name      string
		validator string
		indexes   []mongo.IndexModel
	}{
		{
			name:      CollChat,
			validator: chatValidator,
			indexes: []mongo.IndexModel{
				{
					Keys:    bson.D{{Key: "partyId", Value: 1}, {Key: "seq", Value: -1}},
					Options: options.Index().SetName("party_seq"),
				},
				{
					Keys:    bson.D{{Key: "createdAt", Value: 1}},
					Options: options.Index().SetName("created_ttl").SetExpireAfterSeconds(90 * 24 * 60 * 60),
				},
			},
		},
		{
			name:      CollEvents,
			validator: eventsValidator,
			indexes: []mongo.IndexModel{
				{
					Keys:    bson.D{{Key: "partyId", Value: 1}, {Key: "at", Value: -1}},
					Options: options.Index().SetName("party_at"),
				},
				{
					Keys:    bson.D{{Key: "type", Value: 1}, {Key: "at", Value: -1}},
					Options: options.Index().SetName("type_at"),
				},
				{
					Keys:    bson.D{{Key: "at", Value: 1}},
					Options: options.Index().SetName("event_ttl").SetExpireAfterSeconds(30 * 24 * 60 * 60),
				},
			},
		},
		{
			name:      CollPresence,
			validator: presenceValidator,
			indexes: []mongo.IndexModel{
				{
					Keys:    bson.D{{Key: "partyId", Value: 1}, {Key: "userId", Value: 1}},
					Options: options.Index().SetName("party_user").SetUnique(true),
				},
				{
					Keys:    bson.D{{Key: "at", Value: 1}},
					Options: options.Index().SetName("presence_ttl").SetExpireAfterSeconds(90),
				},
			},
		},
		{
			name:      CollActivity,
			validator: activityValidator,
			indexes: []mongo.IndexModel{
				{
					Keys:    bson.D{{Key: "userId", Value: 1}, {Key: "at", Value: -1}},
					Options: options.Index().SetName("user_at"),
				},
				{
					Keys:    bson.D{{Key: "userId", Value: 1}, {Key: "readAt", Value: 1}},
					Options: options.Index().SetName("unread"),
				},
				{
					Keys:    bson.D{{Key: "at", Value: 1}},
					Options: options.Index().SetName("activity_ttl").SetExpireAfterSeconds(365 * 24 * 60 * 60),
				},
			},
		},
	}

	for _, spec := range specs {
		if err := ensureCollection(ctx, m.db, spec.name, spec.validator, spec.indexes); err != nil {
			return err
		}
	}

	// A plain counter collection; no validator, only the unique _id guarantee
	// that gives us an atomic increment per party.
	hasCounter, err := collectionExists(ctx, m.db, collCounters)
	if err != nil {
		return err
	}
	if !hasCounter {
		if err := m.db.CreateCollection(ctx, collCounters); err != nil {
			return fmt.Errorf("mongo: create %s: %w", collCounters, err)
		}
	}

	return nil
}

func ensureCollection(
	ctx context.Context, db *mongo.Database, name, validatorJSON string, indexes []mongo.IndexModel,
) error {
	var validator bson.D
	if err := bson.UnmarshalExtJSON([]byte(validatorJSON), false, &validator); err != nil {
		return fmt.Errorf("mongo: build validator for %s: %w", name, err)
	}

	exists, err := collectionExists(ctx, db, name)
	if err != nil {
		return err
	}

	if exists {
		command := bson.D{
			{Key: "collMod", Value: name},
			{Key: "validator", Value: validator},
			{Key: "validationLevel", Value: "strict"},
		}
		if err := db.RunCommand(ctx, command).Err(); err != nil {
			return fmt.Errorf("mongo: collMod %s: %w", name, err)
		}
	} else {
		if err := db.CreateCollection(ctx, name, options.CreateCollection().
			SetValidator(validator).
			SetValidationLevel("strict"),
		); err != nil {
			return fmt.Errorf("mongo: create %s: %w", name, err)
		}
	}

	if len(indexes) > 0 {
		if _, err := db.Collection(name).Indexes().CreateMany(ctx, indexes); err != nil {
			return fmt.Errorf("mongo: index %s: %w", name, err)
		}
	}
	return nil
}

func collectionExists(ctx context.Context, db *mongo.Database, name string) (bool, error) {
	names, err := db.ListCollectionNames(ctx, bson.M{"name": name})
	if err != nil {
		return false, fmt.Errorf("mongo: list collections: %w", err)
	}
	return len(names) > 0, nil
}

// NextSeq reserves the next transcript position for a party.
func (m *Mongo) NextSeq(ctx context.Context, partyID string) (int64, error) {
	var doc struct {
		Seq int64 `bson:"seq"`
	}
	err := m.db.Collection(collCounters).FindOneAndUpdate(
		ctx,
		bson.M{"_id": partyID},
		bson.M{"$inc": bson.M{"seq": int64(1)}},
		options.FindOneAndUpdate().SetUpsert(true).SetReturnDocument(options.After),
	).Decode(&doc)
	if err != nil {
		return 0, fmt.Errorf("mongo: next seq: %w", err)
	}
	return doc.Seq, nil
}

// AppendChat stores a message and returns it with its sequence number.
func (m *Mongo) AppendChat(ctx context.Context, message ChatMessage) (ChatMessage, error) {
	seq, err := m.NextSeq(ctx, message.PartyID)
	if err != nil {
		return ChatMessage{}, err
	}

	if message.CreatedAt.IsZero() {
		message.CreatedAt = time.Now().UTC()
	}
	message.Seq = seq

	doc := chatDocument{
		PartyID:    message.PartyID,
		AuthorID:   message.AuthorID,
		AuthorName: message.AuthorName,
		Body:       message.Body,
		Kind:       message.Kind,
		Gift:       message.Gift,
		CreatedAt:  message.CreatedAt,
		Seq:        seq,
	}

	result, err := m.db.Collection(CollChat).InsertOne(ctx, doc)
	if err != nil {
		return ChatMessage{}, fmt.Errorf("mongo: append chat: %w", err)
	}
	if oid, ok := result.InsertedID.(primitive.ObjectID); ok {
		message.ID = oid.Hex()
	}
	return message, nil
}

// ChatPage returns messages older than beforeSeq, newest first. A zero
// beforeSeq starts from the latest message.
func (m *Mongo) ChatPage(ctx context.Context, partyID string, beforeSeq int64, limit int) ([]ChatMessage, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}

	filter := bson.M{"partyId": partyID}
	if beforeSeq > 0 {
		filter["seq"] = bson.M{"$lt": beforeSeq}
	}

	cursor, err := m.db.Collection(CollChat).Find(ctx, filter,
		options.Find().SetSort(bson.D{{Key: "seq", Value: -1}}).SetLimit(int64(limit)))
	if err != nil {
		return nil, fmt.Errorf("mongo: chat page: %w", err)
	}
	defer cursor.Close(ctx)

	messages := make([]ChatMessage, 0, limit)
	for cursor.Next(ctx) {
		var doc chatDocument
		if err := cursor.Decode(&doc); err != nil {
			return nil, fmt.Errorf("mongo: decode chat: %w", err)
		}
		messages = append(messages, doc.message())
	}
	if err := cursor.Err(); err != nil {
		return nil, err
	}
	return messages, nil
}

// LastSeq returns the newest sequence number in the transcript.
func (m *Mongo) LastSeq(ctx context.Context, partyID string) (int64, error) {
	var doc struct {
		Seq int64 `bson:"seq"`
	}
	err := m.db.Collection(collCounters).FindOne(ctx, bson.M{"_id": partyID}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("mongo: last seq: %w", err)
	}
	return doc.Seq, nil
}

// SetPresence upserts a heartbeat.
func (m *Mongo) SetPresence(ctx context.Context, presence Presence) error {
	presence.At = time.Now().UTC()
	_, err := m.db.Collection(CollPresence).UpdateOne(
		ctx,
		bson.M{"partyId": presence.PartyID, "userId": presence.UserID},
		bson.M{"$set": presence},
		options.Update().SetUpsert(true),
	)
	if err != nil {
		return fmt.Errorf("mongo: set presence: %w", err)
	}
	return nil
}

// ClearPresence removes a user's heartbeat.
func (m *Mongo) ClearPresence(ctx context.Context, partyID, userID string) error {
	_, err := m.db.Collection(CollPresence).DeleteMany(ctx,
		bson.M{"partyId": partyID, "userId": userID})
	if err != nil {
		return fmt.Errorf("mongo: clear presence: %w", err)
	}
	return nil
}

// ListPresence returns live heartbeats for a party.
func (m *Mongo) ListPresence(ctx context.Context, partyID string) ([]Presence, error) {
	cursor, err := m.db.Collection(CollPresence).Find(ctx, bson.M{"partyId": partyID})
	if err != nil {
		return nil, fmt.Errorf("mongo: list presence: %w", err)
	}
	defer cursor.Close(ctx)

	out := make([]Presence, 0, 8)
	for cursor.Next(ctx) {
		var presence Presence
		if err := cursor.Decode(&presence); err != nil {
			return nil, err
		}
		out = append(out, presence)
	}
	return out, cursor.Err()
}

// RecordEvent appends to the party event firehose.
func (m *Mongo) RecordEvent(ctx context.Context, partyID, eventType, userID string, data map[string]any) {
	_, err := m.db.Collection(CollEvents).InsertOne(ctx, bson.M{
		"partyId": partyID,
		"type":    eventType,
		"userId":  userID,
		"at":      time.Now().UTC(),
		"data":    data,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "[realtime] could not record party event %s: %v\n", eventType, err)
	}
}

// RecordActivity appends to a user's activity feed.
func (m *Mongo) RecordActivity(ctx context.Context, userID, activityType, actorID string, data map[string]any) {
	if data == nil {
		data = map[string]any{}
	}
	_, err := m.db.Collection(CollActivity).InsertOne(ctx, bson.M{
		"userId":  userID,
		"type":    activityType,
		"actorId": actorID,
		"at":      time.Now().UTC(),
		"data":    data,
		"readAt":  nil,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "[realtime] could not record activity %s: %v\n", activityType, err)
	}
}

// ListActivity returns the newest activity for a user.
func (m *Mongo) ListActivity(ctx context.Context, userID string, limit int) ([]Activity, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	cursor, err := m.db.Collection(CollActivity).Find(ctx, bson.M{"userId": userID},
		options.Find().SetSort(bson.D{{Key: "at", Value: -1}}).SetLimit(int64(limit)))
	if err != nil {
		return nil, fmt.Errorf("mongo: list activity: %w", err)
	}
	defer cursor.Close(ctx)

	out := make([]Activity, 0, limit)
	for cursor.Next(ctx) {
		var doc struct {
			ID      primitive.ObjectID `bson:"_id"`
			UserID  string             `bson:"userId"`
			Type    string             `bson:"type"`
			At      time.Time          `bson:"at"`
			ActorID string             `bson:"actorId"`
			Data    map[string]any     `bson:"data"`
			ReadAt  *time.Time         `bson:"readAt"`
		}
		if err := cursor.Decode(&doc); err != nil {
			return nil, err
		}
		out = append(out, Activity{
			ID: doc.ID.Hex(), UserID: doc.UserID, Type: doc.Type,
			At: doc.At, ActorID: doc.ActorID, Data: doc.Data, ReadAt: doc.ReadAt,
		})
	}
	return out, cursor.Err()
}

// Activity is one entry in a member-facing feed.
type Activity struct {
	ID      string         `json:"id"`
	UserID  string         `json:"userId"`
	Type    string         `json:"type"`
	At      time.Time      `json:"at"`
	ActorID string         `json:"actorId,omitempty"`
	Data    map[string]any `json:"data,omitempty"`
	ReadAt  *time.Time     `json:"readAt,omitempty"`
}
