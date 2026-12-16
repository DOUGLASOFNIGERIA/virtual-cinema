/**
 * RS256 access-token verification for the party service.
 *
 * The identity service signs; this service only ever holds the public key.
 */
const crypto = require("crypto");
const fs = require("fs");

let cachedKey = null;

function publicKey() {
  if (cachedKey) return cachedKey;
  const inline = process.env.JWT_PUBLIC_KEY_PEM || process.env.JWT_PUBLIC_KEY || "";
  if (inline) {
    cachedKey = inline.replace(/\\n/g, "\n");
    return cachedKey;
  }
  const path = process.env.JWT_PUBLIC_KEY_PATH;
  if (path && fs.existsSync(path)) {
    cachedKey = fs.readFileSync(path, "utf8");
    return cachedKey;
  }
  throw new Error("no JWT public key configured");
}

function b64urlDecode(value) {
  return Buffer.from(value, "base64url").toString("utf8");
}

/** Returns the claims, or null when the token is missing, malformed or expired. */
function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts;

  let header;
  let payload;
  try {
    header = JSON.parse(b64urlDecode(headerPart));
    payload = JSON.parse(b64urlDecode(payloadPart));
  } catch {
    return null;
  }
  if (header.alg !== "RS256") return null;

  let valid = false;
  try {
    valid = crypto.verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      publicKey(),
      Buffer.from(signaturePart, "base64url"),
    );
  } catch {
    return null;
  }
  if (!valid) return null;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (!payload.sub) return null;
  const issuer = process.env.JWT_ISSUER || "virtualcinema.identity";
  const audience = process.env.JWT_AUDIENCE || "virtualcinema";
  if (payload.iss && payload.iss !== issuer) return null;
  const aud = payload.aud;
  if (aud && aud !== audience && !(Array.isArray(aud) && aud.includes(audience))) return null;

  return payload;
}

function bearerToken(req) {
  const header = req.headers.authorization || "";
  if (header.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  return "";
}

module.exports = { verifyToken, bearerToken };
