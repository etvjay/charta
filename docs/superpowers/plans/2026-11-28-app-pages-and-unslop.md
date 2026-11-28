# Plan 7: App pages and unslop

Direction (confirmed by the user): world is trade paperwork. Moment is a rendered deal sheet with black redaction bars per role (hero). Signature is the redaction bar. Chrome is warm-neutral with one orange accent. The QIE gradient survives only on a small flat-shaped QIE logo mark, never on text or surfaces. The /app split is confirmed.

Tasks
1. Session context (in-memory API URL, key, network, signer, cached deal views), `AppLayout` with a connection strip, nested routes under `/app`.
2. Pages: `/app/connect`, `/app` (open a deal), `/app/deals/new`, `/app/deals/:id`, `/app/deals/:id/legs/:n`. Wallet prompts happen once per API request, so views are cached in the session and a refresh is explicit.
3. Unslop passes on site chrome and app: spacing (4px grid), color (flat, tinted neutrals, one accent, no gradient text or glows), type (sentence-case labels, tabular figures), copy, components (radius by size, quiet buttons), motion.
4. Hero: asymmetric split with a deal sheet that changes with the role picker.
5. Browser checks: local anvil end to end through the new routes, screenshots at 1440 and 390, docs updated.
