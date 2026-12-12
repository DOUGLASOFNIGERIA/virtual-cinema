package main

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// ---------------------------------------------------------------------------
// Hrana v2 wire types
// ---------------------------------------------------------------------------

// value is the tagged union Hrana uses for scalars.
//
//	{"type":"null"}
//	{"type":"text","value":"hi"}
//	{"type":"integer","value":"42"}      <- note: integer is a JSON *string*
//	{"type":"real","value":1.5}
//	{"type":"blob","value":"<base64>"}
type value struct {
	Type  string          `json:"type"`
	Value json.RawMessage `json:"value,omitempty"`
}

func nullValue() value { return value{Type: "null"} }

func textValue(s string) value {
	raw, _ := json.Marshal(s)
	return value{Type: "text", Value: raw}
}

func intValue(n int64) value {
	raw, _ := json.Marshal(strconv.FormatInt(n, 10))
	return value{Type: "integer", Value: raw}
}

func realValue(f float64) value {
	raw, _ := json.Marshal(f)
	return value{Type: "real", Value: raw}
}

func blobValue(b []byte) value {
	raw, _ := json.Marshal(base64.StdEncoding.EncodeToString(b))
	return value{Type: "blob", Value: raw}
}

// decode converts a wire value into something database/sql accepts.
func (v value) decode() (any, error) {
	switch v.Type {
	case "null":
		return nil, nil
	case "text":
		var s string
		if err := json.Unmarshal(v.Value, &s); err != nil {
			return nil, fmt.Errorf("text value: %w", err)
		}
		return s, nil
	case "integer":
		// Accept both `"42"` (spec) and `42` (lenient) on input.
		var asString string
		if err := json.Unmarshal(v.Value, &asString); err == nil {
			return strconv.ParseInt(asString, 10, 64)
		}
		var asNumber int64
		if err := json.Unmarshal(v.Value, &asNumber); err == nil {
			return asNumber, nil
		}
		return nil, errors.New("integer value is neither string nor number")
	case "real":
		var f float64
		if err := json.Unmarshal(v.Value, &f); err != nil {
			return nil, fmt.Errorf("real value: %w", err)
		}
		return f, nil
	case "blob":
		var s string
		if err := json.Unmarshal(v.Value, &s); err != nil {
			return nil, fmt.Errorf("blob value: %w", err)
		}
		return base64.StdEncoding.DecodeString(s)
	default:
		return nil, fmt.Errorf("unsupported value type %q", v.Type)
	}
}

type namedArg struct {
	Name  string `json:"name"`
	Value value  `json:"value"`
}

type stmt struct {
	SQL       string     `json:"sql"`
	Args      []value    `json:"args"`
	NamedArgs []namedArg `json:"named_args"`
	WantRows  *bool      `json:"want_rows"`
}

type batchStep struct {
	Condition json.RawMessage `json:"condition"`
	Stmt      *stmt           `json:"stmt"`
}

type batch struct {
	Steps []batchStep `json:"steps"`
}

type sequence struct {
	SQL   *string `json:"sql"`
	Stmts []*stmt `json:"stmts"`
}

type request struct {
	Type     string    `json:"type"`
	Stmt     *stmt     `json:"stmt"`
	Batch    *batch    `json:"batch"`
	Sequence *sequence `json:"sequence"`
}

type col struct {
	Name     string  `json:"name"`
	Decltype *string `json:"decltype"`
}

type executeResult struct {
	Cols             []col     `json:"cols"`
	Rows             [][]value `json:"rows"`
	AffectedRowCount int64     `json:"affected_row_count"`
	LastInsertRowid  *string   `json:"last_insert_rowid"`
	RowsRead         int64     `json:"rows_read"`
	RowsWritten      int64     `json:"rows_written"`
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type response struct {
	Type   string          `json:"type"`
	Result json.RawMessage `json:"result,omitempty"`
}

type result struct {
	Type     string    `json:"type"` // "ok" | "error"
	Response *response `json:"response,omitempty"`
	Error    *apiError `json:"error,omitempty"`
}

type pipelineResponse struct {
	Baton   *string  `json:"baton"`
	BaseURL *string  `json:"base_url"`
	Results []result `json:"results"`
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

type Store struct {
	db   *sql.DB
	path string
}

func OpenStore(path string) (*Store, error) {
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("create data dir: %w", err)
		}
	}

	dsn := "file:" + filepath.ToSlash(path) +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// SQLite allows one writer; a small pool avoids SQLITE_BUSY storms while
	// still letting concurrent readers through WAL.
	db.SetMaxOpenConns(8)
	db.SetMaxIdleConns(4)
	db.SetConnMaxLifetime(time.Hour)

	if err := db.Ping(); err != nil {
		return nil, err
	}
	return &Store{db: db, path: path}, nil
}

func (s *Store) Close() error { return s.db.Close() }

// ApplySchemaFile executes a .sql file statement by statement so one failure
// names the statement that broke.
func (s *Store) ApplySchemaFile(path string) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	for i, statement := range splitSQLStatements(string(raw)) {
		if _, err := s.db.Exec(statement); err != nil {
			return fmt.Errorf("statement %d (%s): %w", i+1, firstLine(statement), err)
		}
	}
	return nil
}

// splitSQLStatements cuts a script on top-level semicolons while respecting
// single-quoted strings, double-quoted identifiers, line comments and block
// comments. A naive strings.Split breaks on the first comment containing ';',
// which is exactly what the shipped schema does.
func splitSQLStatements(src string) []string {
	var (
		out      []string
		current  strings.Builder
		inSingle bool
		inDouble bool
		inLine   bool
		inBlock  bool
		runes    = []rune(src)
	)

	for i := 0; i < len(runes); i++ {
		c := runes[i]
		var next rune
		if i+1 < len(runes) {
			next = runes[i+1]
		}

		switch {
		case inLine:
			if c == '\n' {
				inLine = false
				current.WriteRune(c)
			}
			continue

		case inBlock:
			if c == '*' && next == '/' {
				inBlock = false
				i++
			}
			continue

		case inSingle:
			current.WriteRune(c)
			if c == '\'' {
				// '' is an escaped quote, not the end of the literal.
				if next == '\'' {
					current.WriteRune(next)
					i++
				} else {
					inSingle = false
				}
			}
			continue

		case inDouble:
			current.WriteRune(c)
			if c == '"' {
				inDouble = false
			}
			continue
		}

		// Normal state.
		switch {
		case c == '-' && next == '-':
			inLine = true
			i++
		case c == '/' && next == '*':
			inBlock = true
			i++
		case c == '\'':
			inSingle = true
			current.WriteRune(c)
		case c == '"':
			inDouble = true
			current.WriteRune(c)
		case c == ';':
			if trimmed := strings.TrimSpace(current.String()); trimmed != "" {
				out = append(out, trimmed)
			}
			current.Reset()
		default:
			current.WriteRune(c)
		}
	}

	if trimmed := strings.TrimSpace(current.String()); trimmed != "" {
		out = append(out, trimmed)
	}
	return out
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

func (s *Store) handlePipeline(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "use POST")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil {
		writeError(w, http.StatusBadRequest, "BODY_READ", err.Error())
		return
	}

	var req struct {
		Baton    json.RawMessage `json:"baton"`
		Requests []request       `json:"requests"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "malformed pipeline body: "+err.Error())
		return
	}

	ctx := r.Context()
	conn, err := s.db.Conn(ctx)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "CONN", err.Error())
		return
	}
	defer conn.Close()

	out := pipelineResponse{Baton: nil, BaseURL: nil, Results: make([]result, 0, len(req.Requests))}

	for _, request := range req.Requests {
		out.Results = append(out.Results, s.runRequest(ctx, conn, request))
	}

	writeJSON(w, http.StatusOK, out)
}

// handleSingleExecute is the convenience endpoint Turso also exposes.
func (s *Store) handleSingleExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "use POST")
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil {
		writeError(w, http.StatusBadRequest, "BODY_READ", err.Error())
		return
	}
	var st stmt
	if err := json.Unmarshal(body, &st); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	ctx := r.Context()
	conn, err := s.db.Conn(ctx)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "CONN", err.Error())
		return
	}
	defer conn.Close()

	res, err := s.Execute(ctx, conn, &st)
	if err != nil {
		writeError(w, http.StatusBadRequest, "SQL_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Store) runRequest(ctx context.Context, conn *sql.Conn, request request) result {
	switch request.Type {
	case "execute":
		if request.Stmt == nil {
			return errResult("MISSING_STMT", "execute requires a stmt")
		}
		res, err := s.Execute(ctx, conn, request.Stmt)
		if err != nil {
			return errResult("SQL_ERROR", err.Error())
		}
		return okResult("execute", res)

	case "batch":
		if request.Batch == nil {
			return errResult("MISSING_BATCH", "batch requires a batch")
		}
		return s.runSteps(ctx, conn, "batch", request.Batch.Steps)

	case "sequence":
		if request.Sequence == nil {
			return errResult("MISSING_SEQUENCE", "sequence requires a sequence")
		}
		steps := make([]batchStep, 0, len(request.Sequence.Stmts)+1)
		if request.Sequence.SQL != nil {
			steps = append(steps, batchStep{Stmt: &stmt{SQL: *request.Sequence.SQL}})
		}
		for _, st := range request.Sequence.Stmts {
			steps = append(steps, batchStep{Stmt: st})
		}
		return s.runSteps(ctx, conn, "sequence", steps)

	case "close":
		return okResult("close", nil)

	case "get_autocommit":
		var v int
		err := conn.QueryRowContext(ctx, "SELECT 1").Scan(&v)
		if err != nil {
			return errResult("SQL_ERROR", err.Error())
		}
		return okResult("get_autocommit", map[string]bool{"is_autocommit": v == 1})

	default:
		return errResult("UNKNOWN_REQUEST", fmt.Sprintf("unsupported request type %q", request.Type))
	}
}

func (s *Store) runSteps(ctx context.Context, conn *sql.Conn, kind string, steps []batchStep) result {
	stepResults := make([]executeResult, 0, len(steps))
	stepErrors := make([]*apiError, 0, len(steps))

	for _, step := range steps {
		if len(step.Condition) > 0 {
			stepResults = append(stepResults, executeResult{Cols: []col{}, Rows: [][]value{}})
			stepErrors = append(stepErrors, &apiError{
				Code: "UNSUPPORTED", Message: "batch step conditions are not supported by edge-sim",
			})
			continue
		}
		if step.Stmt == nil {
			stepResults = append(stepResults, executeResult{Cols: []col{}, Rows: [][]value{}})
			stepErrors = append(stepErrors, &apiError{Code: "MISSING_STMT", Message: "step has no stmt"})
			continue
		}
		res, err := s.Execute(ctx, conn, step.Stmt)
		stepResults = append(stepResults, res)
		if err != nil {
			stepErrors = append(stepErrors, &apiError{Code: "SQL_ERROR", Message: err.Error()})
		} else {
			stepErrors = append(stepErrors, nil)
		}
	}

	payload := map[string]any{
		"step_results": stepResults,
		"step_errors":  stepErrors,
	}
	return okResult(kind, payload)
}

// Execute runs one statement on a pinned connection.
func (s *Store) Execute(ctx context.Context, conn *sql.Conn, st *stmt) (executeResult, error) {
	sqlText := trimSQL(st.SQL)
	if sqlText == "" {
		return executeResult{Cols: []col{}, Rows: [][]value{}}, errors.New("empty statement")
	}

	args := make([]any, 0, len(st.Args)+len(st.NamedArgs))
	for i, a := range st.Args {
		decoded, err := a.decode()
		if err != nil {
			return executeResult{Cols: []col{}, Rows: [][]value{}}, fmt.Errorf("arg %d: %w", i, err)
		}
		args = append(args, decoded)
	}

	// Named args are appended after positional args as sql.Named so both
	// "?N" and ":name" placeholders resolve from the same slice.
	for _, na := range st.NamedArgs {
		decoded, err := na.Value.decode()
		if err != nil {
			return executeResult{Cols: []col{}, Rows: [][]value{}}, fmt.Errorf("named arg %q: %w", na.Name, err)
		}
		args = append(args, sql.Named(na.Name, decoded))
	}

	wantRows := true
	if st.WantRows != nil {
		wantRows = *st.WantRows
	}

	rows, err := conn.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return executeResult{Cols: []col{}, Rows: [][]value{}}, err
	}
	defer rows.Close()

	columns, err := rows.Columns()
	if err != nil {
		return executeResult{Cols: []col{}, Rows: [][]value{}}, err
	}

	out := executeResult{
		Cols: make([]col, 0, len(columns)),
		Rows: make([][]value, 0, 8),
	}
	for _, name := range columns {
		out.Cols = append(out.Cols, col{Name: name, Decltype: nil})
	}

	if wantRows && len(columns) > 0 {
		for rows.Next() {
			raw := make([]any, len(columns))
			ptrs := make([]any, len(columns))
			for i := range raw {
				ptrs[i] = &raw[i]
			}
			if err := rows.Scan(ptrs...); err != nil {
				return out, err
			}
			encoded := make([]value, len(raw))
			for i, item := range raw {
				encoded[i] = encodeAny(item)
			}
			out.Rows = append(out.Rows, encoded)
		}
		if err := rows.Err(); err != nil {
			return out, err
		}
	}

	// Drain any remaining rows (want_rows = false) so the connection is clean.
	for rows.Next() {
	}

	// A non-row statement: report how many rows it touched on this connection.
	if len(columns) == 0 {
		var changed sql.NullInt64
		var lastID sql.NullInt64
		if err := conn.QueryRowContext(ctx, "SELECT changes(), last_insert_rowid()").Scan(&changed, &lastID); err == nil {
			if changed.Valid {
				out.AffectedRowCount = changed.Int64
				out.RowsWritten = changed.Int64
			}
			if lastID.Valid && lastID.Int64 != 0 {
				as := strconv.FormatInt(lastID.Int64, 10)
				out.LastInsertRowid = &as
			}
		}
	} else {
		out.RowsRead = int64(len(out.Rows))
	}

	if out.Rows == nil {
		out.Rows = [][]value{}
	}
	return out, nil
}

func encodeAny(v any) value {
	switch typed := v.(type) {
	case nil:
		return nullValue()
	case int64:
		return intValue(typed)
	case int:
		return intValue(int64(typed))
	case float64:
		return realValue(typed)
	case bool:
		if typed {
			return intValue(1)
		}
		return intValue(0)
	case []byte:
		return blobValue(typed)
	case string:
		return textValue(typed)
	case time.Time:
		return textValue(typed.UTC().Format(time.RFC3339Nano))
	default:
		return textValue(fmt.Sprint(typed))
	}
}

func okResult(kind string, payload any) result {
	resp := response{Type: kind}
	if payload != nil {
		raw, _ := json.Marshal(payload)
		resp.Result = raw
	}
	return result{Type: "ok", Response: &resp}
}

func errResult(code, message string) result {
	return result{Type: "error", Error: &apiError{Code: code, Message: message}}
}
