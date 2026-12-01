import crypto from "node:crypto";

/**
 * Constant-time string comparison using SHA-256 digests so lengths never leak.
 */
export function safeEqualSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const h1 = crypto.createHash("sha256").update(a).digest();
  const h2 = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(h1, h2);
}

/**
 * Extract client IP and User-Agent respecting reverse proxy headers.
 */
export function getClientMeta(req) {
  const xff = req.headers["x-forwarded-for"];
  const ip = typeof xff === "string" && xff.trim()
    ? xff.split(",")[0].trim()
    : req.socket?.remoteAddress || "unknown";
  const ua = String(req.headers["user-agent"] || "unknown").slice(0, 200);
  return { ip, ua };
}

/**
 * Parse Bearer token from Authorization header.
 */
export function extractBearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== "string") return "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

/**
 * Create an in-memory + HMAC-like token manager for admin sessions.
 */
export function createAuthManager({ collectorSecret, adminPin }) {
  const activeTokens = new Set();

  return {
    isCollectorAuthorized(req) {
      const token = extractBearerToken(req);
      return safeEqualSecret(token, collectorSecret);
    },

    loginAdmin(pin) {
      if (!adminPin || !safeEqualSecret(String(pin || ""), String(adminPin))) {
        return null;
      }
      const token = crypto.randomBytes(24).toString("hex");
      activeTokens.add(token);
      return token;
    },

    isAdminAuthorized(req) {
      const token = extractBearerToken(req);
      if (!token) return false;
      if (activeTokens.has(token)) return true;
      return safeEqualSecret(token, String(adminPin || ""));
    },
  };
}
