import type { FastifyInstance } from "fastify";

/** Headers sent on every response, including errors and 404s. */
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
// /docs serves a small self-contained HTML page with an inline stylesheet.
const DOCS_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const CORS_METHODS = "GET, POST, DELETE, OPTIONS";
const CORS_REQUEST_HEADERS = [
  "content-type",
  "idempotency-key",
  "x-api-key",
  "x-wallet-address",
  "x-wallet-signature",
  "x-auth-timestamp",
  "x-auth-nonce",
  "x-session-token",
  "x-payment",
].join(", ");

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * Captures the exact request bytes in req.rawBody before JSON parsing, so signatures cover the
 * bytes the client sent rather than a re-serialized body. Parsed bodies and error behavior match
 * Fastify's defaults.
 */
export function registerRawBodyParsers(app: FastifyInstance): void {
  app.removeContentTypeParser(["application/json", "text/plain"]);
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    req.rawBody = body as Buffer;
    if (body.length === 0) {
      done(httpError(400, "Body cannot be empty when content-type is set to application/json"));
      return;
    }
    try {
      done(null, JSON.parse(body.toString("utf8")));
    } catch {
      // The parser message is not echoed: it can quote the body, and logs must not carry body text.
      done(httpError(400, "Invalid JSON body"));
    }
  });
  app.addContentTypeParser("text/plain", { parseAs: "buffer" }, (req, body, done) => {
    req.rawBody = body as Buffer;
    done(null, body.toString("utf8"));
  });
}

export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (_req, reply, payload) => {
    const contentType = String(reply.getHeader("content-type") ?? "");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Security-Policy", contentType.startsWith("text/html") ? DOCS_CSP : API_CSP);
    return payload;
  });
}

/**
 * Allowlist CORS. Only exact origin matches from allowedOrigins get Access-Control-Allow-Origin.
 * Preflight is answered only for allowed origins. An empty list registers nothing, so no
 * cross-origin headers are sent.
 */
export function registerCors(app: FastifyInstance, allowedOrigins: string[]): void {
  const allowed = new Set(allowedOrigins.map((o) => o.trim()).filter((o) => o.length > 0));
  if (allowed.size === 0) return;
  app.addHook("onRequest", async (req, reply) => {
    reply.header("Vary", "Origin");
    const origin = req.headers.origin;
    if (typeof origin !== "string" || !allowed.has(origin)) return;
    reply.header("Access-Control-Allow-Origin", origin);
    if (req.method === "OPTIONS" && req.headers["access-control-request-method"] !== undefined) {
      reply.header("Access-Control-Allow-Methods", CORS_METHODS);
      reply.header("Access-Control-Allow-Headers", CORS_REQUEST_HEADERS);
      reply.header("Access-Control-Max-Age", "600");
      return reply.code(204).send();
    }
  });
}
