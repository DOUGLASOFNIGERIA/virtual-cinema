/**
 * Hrana v2 edge endpoint backed by PostgreSQL.
 *
 * The identity, box office and realtime services speak the Hrana HTTP protocol
 * to the edge layer (libSQL in the original design). This function implements
 * the subset they use - execute/close in a pipeline - and runs the statements
 * against the `edge` schema of the project database, so the edge stays
 * available without a separate database provider.
 *
 * Deployed at /edge-api/v2/pipeline (see scripts/deploy-vercel.ps1).
 */
const { Client, types } = require("pg");

// BIGINT and NUMERIC come back as strings by default; the clients expect
// numbers for counts, sums and epoch-millisecond timestamps.
types.setTypeParser(20, (value) => Number(value));
types.setTypeParser(1700, (value) => Number(value));

function decodeArg(arg) {
  if (!arg) return null;
  switch (arg.type) {
    case "null":
      return null;
    case "integer":
      return Number(arg.value);
    case "real":
    case "float":
      return Number(arg.value);
    case "text":
      return arg.value;
    case "blob":
      return Buffer.from(arg.value, "base64");
    default:
      return arg.value ?? null;
  }
}

function encodeValue(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "real", value };
  }
  if (typeof value === "bigint") return { type: "integer", value: String(value) };
  if (typeof value === "boolean") return { type: "integer", value: value ? "1" : "0" };
  if (value instanceof Date) return { type: "text", value: value.toISOString() };
  if (Buffer.isBuffer(value)) return { type: "blob", value: value.toString("base64") };
  return { type: "text", value: String(value) };
}

/** SQLite-style `?` placeholders become PostgreSQL `$n`, outside quotes. */
function toPgPlaceholders(sql) {
  let index = 0;
  let out = "";
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "?") {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function okExecute(result, rowCount) {
  const fields = result.fields || [];
  return {
    type: "ok",
    response: {
      type: "execute",
      result: {
        cols: fields.map((field) => ({ name: field.name, decltype: null })),
        rows: (result.rows || []).map((row) => fields.map((field) => encodeValue(row[field.name]))),
        affected_row_count: rowCount,
        rows_read: 0,
        rows_written: 0,
        last_insert_rowid: null,
      },
    },
  };
}

function errorResult(code, message) {
  return { type: "error", error: { code, message } };
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: { code: "METHOD", message: "POST /v2/pipeline" } });
    return;
  }

  const expected = process.env.EDGE_AUTH_TOKEN || "";
  if (expected && (req.headers.authorization || "") !== `Bearer ${expected}`) {
    res.status(401).json({ error: { code: "AUTH", message: "edge token required" } });
    return;
  }

  let payload = req.body;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      payload = null;
    }
  }
  if (!payload || !Array.isArray(payload.requests)) {
    res.status(400).json({ error: { code: "BAD_REQUEST", message: "requests[] required" } });
    return;
  }

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 8000,
  });

  const results = [];
  try {
    await client.connect();
    await client.query("SET search_path TO edge, public");
    await client.query("BEGIN");
    for (const request of payload.requests) {
      if (!request || request.type === "close") {
        results.push({ type: "ok", response: { type: "close" } });
        continue;
      }
      if (request.type !== "execute" || !request.stmt || typeof request.stmt.sql !== "string") {
        results.push(errorResult("UNSUPPORTED", `request type ${request && request.type} is not supported`));
        continue;
      }
      try {
        const result = await client.query({
          text: toPgPlaceholders(request.stmt.sql),
          values: (request.stmt.args || []).map(decodeArg),
        });
        results.push(okExecute(result, result.rowCount ?? 0));
      } catch (error) {
        results.push(errorResult(error.code || "SQL", String(error.message).slice(0, 400)));
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* the connection is already gone */
    }
    res.status(500).json({ error: { code: "EDGE_UNAVAILABLE", message: String(error.message).slice(0, 300) } });
    return;
  } finally {
    await client.end().catch(() => undefined);
  }

  res.status(200).json({ baton: null, base_url: null, results });
};
