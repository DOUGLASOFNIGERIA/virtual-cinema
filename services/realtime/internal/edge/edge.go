// Package edge is a Hrana v2 client for the Turso/libSQL HTTP pipeline.
//
// It speaks the same protocol as Turso Cloud and services/edge-sim, so the
// service is pointed at a local simulator in development and at Turso in
// production without a code change.
package edge

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"
)

// Client talks to one edge endpoint.
type Client struct {
	baseURL string
	token   string
	http    *http.Client
}

// New builds a client. A blank token is allowed for local use.
func New(baseURL, token string) *Client {
	return &Client{
		baseURL: baseURL,
		token:   token,
		http: &http.Client{
			Timeout: 5 * time.Second,
		},
	}
}

type value struct {
	Type   string `json:"type"`
	Value  any    `json:"value,omitempty"`
	Base64 string `json:"base64,omitempty"`
}

type stmt struct {
	SQL      string  `json:"sql"`
	Args     []value `json:"args,omitempty"`
	WantRows bool    `json:"want_rows"`
}

type request struct {
	Type string `json:"type"`
	Stmt *stmt  `json:"stmt,omitempty"`
}

type pipelineRequest struct {
	Requests []request `json:"requests"`
}

type pipelineResponse struct {
	Results []struct {
		Type  string `json:"type"`
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error,omitempty"`
		Response *struct {
			Result struct {
				Cols []struct {
					Name string `json:"name"`
				} `json:"cols"`
				Rows         [][]value `json:"rows"`
				AffectedRows int64     `json:"affected_row_count"`
			} `json:"result"`
		} `json:"response,omitempty"`
	} `json:"results"`
	Error *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// Row is a decoded result row keyed by column name.
type Row map[string]any

// Query runs one statement and returns its rows.
func (c *Client) Query(ctx context.Context, sql string, args ...any) ([]Row, error) {
	result, err := c.exec(ctx, sql, true, args...)
	if err != nil {
		return nil, err
	}

	columns := make([]string, len(result.Cols))
	for i, col := range result.Cols {
		columns[i] = col.Name
	}

	rows := make([]Row, 0, len(result.Rows))
	for _, raw := range result.Rows {
		row := make(Row, len(columns))
		for i, cell := range raw {
			if i < len(columns) {
				row[columns[i]] = decode(cell)
			}
		}
		rows = append(rows, row)
	}
	return rows, nil
}

// Exec runs one statement and ignores rows.
func (c *Client) Exec(ctx context.Context, sql string, args ...any) (int64, error) {
	result, err := c.exec(ctx, sql, false, args...)
	if err != nil {
		return 0, err
	}
	return result.AffectedRows, nil
}

// Ping verifies the endpoint answers.
func (c *Client) Ping(ctx context.Context) bool {
	_, err := c.Query(ctx, "SELECT 1 AS ok")
	return err == nil
}

func (c *Client) exec(ctx context.Context, sql string, wantRows bool, args ...any) (*struct {
	Cols []struct {
		Name string `json:"name"`
	} `json:"cols"`
	Rows         [][]value `json:"rows"`
	AffectedRows int64     `json:"affected_row_count"`
}, error) {
	encoded := make([]value, len(args))
	for i, arg := range args {
		encoded[i] = encode(arg)
	}

	body, err := json.Marshal(pipelineRequest{Requests: []request{{
		Type: "execute",
		Stmt: &stmt{SQL: sql, Args: encoded, WantRows: wantRows},
	}}})
	if err != nil {
		return nil, fmt.Errorf("edge: encode request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/v2/pipeline", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("edge: build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}

	response, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("edge: %w", err)
	}
	defer response.Body.Close()

	payload, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return nil, fmt.Errorf("edge: read response: %w", err)
	}

	var decoded pipelineResponse
	if err := json.Unmarshal(payload, &decoded); err != nil {
		return nil, fmt.Errorf("edge: decode response (%d): %w", response.StatusCode, err)
	}
	if decoded.Error != nil {
		return nil, fmt.Errorf("edge: %s: %s", decoded.Error.Code, decoded.Error.Message)
	}
	if len(decoded.Results) == 0 {
		return nil, fmt.Errorf("edge: empty pipeline result")
	}

	first := decoded.Results[0]
	if first.Type != "ok" {
		if first.Error != nil {
			return nil, fmt.Errorf("edge: %s: %s", first.Error.Code, first.Error.Message)
		}
		return nil, fmt.Errorf("edge: statement failed with type %q", first.Type)
	}
	if first.Response == nil {
		return nil, fmt.Errorf("edge: statement returned no response")
	}
	return &first.Response.Result, nil
}

func encode(input any) value {
	switch typed := input.(type) {
	case nil:
		return value{Type: "null"}
	case bool:
		if typed {
			return value{Type: "integer", Value: "1"}
		}
		return value{Type: "integer", Value: "0"}
	case int:
		return value{Type: "integer", Value: strconv.Itoa(typed)}
	case int64:
		return value{Type: "integer", Value: strconv.FormatInt(typed, 10)}
	case float64:
		return value{Type: "real", Value: typed}
	default:
		return value{Type: "text", Value: fmt.Sprint(input)}
	}
}

func decode(cell value) any {
	switch cell.Type {
	case "null":
		return nil
	case "integer":
		if text, ok := cell.Value.(string); ok {
			if parsed, err := strconv.ParseInt(text, 10, 64); err == nil {
				return parsed
			}
		}
		return cell.Value
	case "real":
		if number, ok := cell.Value.(float64); ok {
			return number
		}
		return cell.Value
	default:
		return cell.Value
	}
}
