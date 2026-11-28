import https from "node:https";
import { isIP } from "node:net";

export interface HttpsPostOptions {
  /** TLS servername and Host header. Never used for connecting. */
  hostname: string;
  /** Validated address to connect to. DNS is not consulted again. */
  address: string;
  family: 4 | 6;
  port?: number;
  path: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxResponseBytes: number;
  /** Extra trust anchors. Tests only; production uses the system store. */
  ca?: string | Buffer;
}

export interface HttpsPostResult {
  status: number;
  location?: string;
  /** True when the response exceeded maxResponseBytes and was cut off. */
  truncated: boolean;
}

/**
 * One POST over TLS. Redirects are never followed, the response body is capped, and the whole
 * exchange is bounded by timeoutMs. The socket connects to opts.address via a custom lookup, so
 * a DNS answer that changes after validation cannot redirect the connection.
 */
export function httpsPost(opts: HttpsPostOptions): Promise<HttpsPostResult> {
  return new Promise<HttpsPostResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const pinnedLookup = ((_hostname: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) => {
      if (lookupOptions?.all) {
        callback(null, [{ address: opts.address, family: opts.family }]);
      } else {
        callback(null, opts.address, opts.family);
      }
    }) as unknown as https.RequestOptions["lookup"];

    const req = https.request(
      {
        host: opts.hostname,
        servername: isIP(opts.hostname) === 0 ? opts.hostname : undefined,
        port: opts.port ?? 443,
        path: opts.path,
        method: "POST",
        headers: opts.headers,
        agent: false,
        lookup: pinnedLookup,
        ca: opts.ca,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : undefined;
        let received = 0;
        res.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > opts.maxResponseBytes) {
            finish(() => resolve({ status, location, truncated: true }));
            res.destroy();
            req.destroy();
          }
        });
        res.on("end", () => finish(() => resolve({ status, location, truncated: false })));
        res.on("error", (err) => finish(() => reject(err)));
      }
    );

    const timer = setTimeout(() => {
      const err = new Error("webhook delivery timed out");
      finish(() => reject(err));
      req.destroy(err);
    }, opts.timeoutMs);

    req.on("error", (err) => finish(() => reject(err)));
    req.end(opts.body);
  });
}
