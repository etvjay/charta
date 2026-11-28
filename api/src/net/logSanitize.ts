/** Matches an http or https URL up to the next whitespace, quote, bracket, or angle bracket. */
const URL_PATTERN = /https?:\/\/[^\s"'<>()]+/gi;
const MAX_LOG_LENGTH = 300;

/**
 * Turns an error into one short log line: its name and message, with every http or https URL replaced
 * by [url], truncated to 300 characters. It never includes a stack or the raw object, because an RPC
 * URL can carry a credential in its path or query.
 */
export function sanitizeErrorForLog(err: unknown): string {
  let line: string;
  if (err instanceof Error) {
    const name = typeof err.name === "string" && err.name !== "" ? err.name : "Error";
    const message = typeof err.message === "string" ? err.message : "";
    line = `${name}: ${message}`;
  } else {
    line = "non-Error value thrown";
  }
  return line.replace(URL_PATTERN, "[url]").slice(0, MAX_LOG_LENGTH);
}
