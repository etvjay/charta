# Charta Site and Docs Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the static ui/ mock with the Charta marketing site, shared nav and footer, and a docs shell with the judge-ready core pages.

**Architecture:** Vite + React 19 single-page app with react-router. Design tokens in CSS variables, small primitives, and pages composed from them. Docs are markdown files loaded with import.meta.glob and rendered by react-markdown, inside the same shell as the site. No API or wallet calls in this plan.

**Tech Stack:** React 19, TypeScript strict, Vite 6, react-router-dom, react-markdown + remark-gfm, vitest + jsdom + @testing-library/react. Fonts: Inter Tight (sans), Instrument Serif (footer band), a system mono stack.

**Spec:** docs/superpowers/specs/2026-11-28-ui-docs-distribution-design.md

## Roadmap (separate plans, written after this one ships)
- Plan 2: live app, read flow. API client in the UI, pasted API key kept in memory, role views from a local API with a seeded testnet 1983 deal.
- Plan 3: live app, write flows. Create and fund, approve a transfer, claim and receipt through QIE Wallet.
- Plan 4: npm packages. SDK (charta-sdk), MCP (@charta/mcp-server), API runner CLI; publish only with explicit owner approval.
- Plan 5: Poseidon spike and JoinSplit-compatible API legs. Any contract change needs owner approval first.
- Plan 6: hosting.

## Global Constraints
- Do not edit anything outside ui/ in this plan except docs and this plan file.
- Palette: neutral base, near-black pill buttons, orange label accent `#e8590c`; QIE gradient `#ff4d9a` to `#ff8ec4` to `#7f9dff` only on QIE-related words; QIE dark `#07060c`.
- Type: Inter Tight headlines, Instrument Serif in the footer band only, mono for hashes and code.
- Motion subtle; every animation disabled under `prefers-reduced-motion: reduce`.
- No newsletter or email field anywhere. Footer has a "Start building" box with `npm install charta-sdk`.
- Copy must say: approvals are per transfer, claim payouts are public, scoped views are access control, not cryptography. Copy must not say "M-of-N", "zero leakage", or "private by default".
- Stats strip uses only these real facts: 73 contract tests, 2 PLONK verifiers, 6-decimal QUSDC, 16 signers per leg.
- No secrets, keys, or API URLs with credentials in the bundle.
- Do not touch ui/tsconfig.tsbuildinfo; it stays untracked.

## Review Focus
- Narrow phone width (360 px): nav collapses, bento stacks, wordmark does not overflow horizontally. Test: layout renders a menu button below 720 px.
- Reduced motion: no transitions run. Test: the CSS contains a reduce block that sets durations to 0.
- Unknown docs route: shows a not-found page with a link to docs home, not a blank screen.
- Docs search with no match and with special characters: shows "No results", never throws.
- Keyboard: nav, role picker, and docs sidebar reachable by Tab; role picker is a radio group with arrow-key support.

---

### Task 1: Test and routing foundation

**Files:**
- Modify: `ui/package.json`, `ui/vite.config.ts`, `ui/src/main.tsx`, `ui/index.html`
- Create: `ui/src/test/setup.ts`, `ui/src/App.test.tsx`, `ui/src/routes.tsx`

**Interfaces:**
- Produces: `export const routes: RouteObject[]` in `routes.tsx` with paths `/`, `/docs`, `/docs/*`, `*`; `App` renders `<RouterProvider>` from `createBrowserRouter(routes)`; npm script `"test": "vitest run"`.

- [ ] **Step 1: Write the failing test** `App.test.tsx`: `renders the landing headline at /` using `createMemoryRouter(routes, {initialEntries:["/"]})` and expects a heading with text matching `/one deal/i`; `unknown path renders the not-found page` expects text `Page not found` at `/nope`.
- [ ] **Step 2: Run** `cd ui && npx vitest run`. Expected: FAIL (no routes module).
- [ ] **Step 3: Install** devDependencies vitest, jsdom, @testing-library/react, @testing-library/jest-dom; dependencies react-router-dom, react-markdown, remark-gfm. Configure vitest (jsdom, setup file) in `vite.config.ts`. Add the Google Fonts links for Inter Tight and Instrument Serif to `index.html`.
- [ ] **Step 4: Implement** `routes.tsx` with placeholder pages for each path and the not-found page; wire `main.tsx`.
- [ ] **Step 5: Run** `npx vitest run` and `npm run build`. Expected: tests PASS, build exit 0.
- [ ] **Step 6: Commit** `feat(ui): add routing and test foundation`.

### Task 2: Design tokens and primitives

**Files:**
- Create: `ui/src/styles/tokens.css`, `ui/src/components/Button.tsx`, `Card.tsx`, `Pill.tsx`, `QieText.tsx`, `ui/src/components/primitives.test.tsx`
- Modify: `ui/src/index.css`

**Interfaces:**
- Produces: `Button({ variant: "dark" | "light" | "outline"; href?: string; children })` (renders `<a>` when `href` is set, else `<button>`); `Card({ tone?: "soft" | "white"; children })`; `Pill({ children })`; `QieText({ children })` applies the QIE gradient text. Tokens: `--bg`, `--frame`, `--ink`, `--muted`, `--accent`, `--qie-dark`, `--radius-card`, `--ease`, `--dur`.

- [ ] **Step 1: Write the failing tests:** `Button renders a link when href is set`; `Button renders a button otherwise`; `QieText wraps children in an element with class qie-text`; `index.css contains a prefers-reduced-motion block that zeroes --dur` (read the file with `fs`).
- [ ] **Step 2: Run** `npx vitest run primitives`. Expected: FAIL.
- [ ] **Step 3: Implement** the tokens, primitives, and the reduced-motion block. Hover lifts by 1 px and darkens; press scales to 0.98; focus shows a 2 px outline in `--accent`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): add design tokens and primitives`.

### Task 3: NavBar and Footer

**Files:**
- Create: `ui/src/components/NavBar.tsx`, `Footer.tsx`, `Layout.tsx`, `ui/src/components/shell.test.tsx`
- Modify: `ui/src/routes.tsx`

**Interfaces:**
- Consumes: Task 2 primitives.
- Produces: `Layout` (nav, `<Outlet/>`, footer) as the root route element. NavBar links: Product (`/`), Docs (`/docs`), API (`/docs/api`), GitHub; actions: "Open app" (dark pill, `/app`). Footer columns: Product, Developers, Resources, Legal, Socials; "Start building" box with a copy button for `npm install charta-sdk`; legal row; wordmark element `data-testid="wordmark"`.

- [ ] **Step 1: Write the failing tests:** `footer has no email input`; `footer shows the npm install command`; `footer wordmark reads Charta`; `nav shows a menu button below 720px` (set `window.innerWidth=600` and dispatch resize); `nav link to Docs points to /docs`.
- [ ] **Step 2: Run** `npx vitest run shell`. Expected: FAIL.
- [ ] **Step 3: Implement** NavBar (rounded card style, underline on the active link) and Footer (dark closing band with the serif headline "One deal. Every party sees only their part." and two pills, then the near-black body). Wordmark is large text with a white-to-transparent mask, cropped by `overflow: hidden`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): add nav bar and footer`.

### Task 4: Landing page

**Files:**
- Create: `ui/src/pages/Landing.tsx`, `ui/src/pages/landing/RolePicker.tsx`, `ui/src/pages/landing/rolePreviews.ts`, `ui/src/pages/landing/Stats.tsx`, `ui/src/pages/landing/Bento.tsx`, `ui/src/pages/Landing.test.tsx`

**Interfaces:**
- Produces: `RolePicker()` radio group with options Originator, Supplier, Auditor, default Supplier; `ROLE_PREVIEWS: Record<"ORIGINATOR"|"SUPPLIER"|"AUDITOR", { title: string; amount: string; visible: string[]; hidden: string[] }>` marked in the UI with a badge "Illustrative data. Live views arrive with the app."; `Stats()` renders exactly the four facts from Global Constraints.

- [ ] **Step 1: Write the failing tests:** `role picker defaults to Supplier`; `choosing Auditor swaps the preview and shows its hidden fields`; `arrow keys move the selected role`; `stats show 73, 2, 6, and 16 and nothing else numeric`; `landing copy has no banned phrases` (M-of-N, zero leakage, private by default) by scanning rendered text; `landing says claim payouts are public`.
- [ ] **Step 2: Run** `npx vitest run Landing`. Expected: FAIL.
- [ ] **Step 3: Implement** the page: hero (pill badge, headline "One deal. A different view for every party.", subline, role picker with floating preview card), stats strip, bento of four cards (scoped views, per-transfer approvals, stealth payouts, receipts), how-it-works in three steps, developer strip with the npm command, and a "What is public" callout linking to `/docs/concepts/public-vs-private`. QIE words use `QieText`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): add landing page`.

### Task 5: Docs shell and core pages

**Files:**
- Create: `ui/src/docs/DocsLayout.tsx`, `Sidebar.tsx`, `OnThisPage.tsx`, `Search.tsx`, `CodeTabs.tsx`, `nav.ts`, `search.ts`, `ui/src/docs/docs.test.tsx`
- Create content: `ui/src/docs/content/index.md`, `concepts/overview.md`, `concepts/public-vs-private.md`, `quickstart.md`, `api.md`, `sdk.md`, `mcp.md`
- Modify: `ui/src/routes.tsx`, `ui/vite.config.ts` (emit `llms.txt` at build)

**Interfaces:**
- Produces: `DOCS_NAV: { title: string; items: { title: string; path: string }[] }[]` in `nav.ts`; `searchDocs(query: string): { title: string; path: string; snippet: string }[]` in `search.ts` (case-insensitive substring over titles and bodies, escapes regex characters, returns `[]` for empty or no match); `CodeTabs({ tabs: { label: string; code: string }[] })`.

- [ ] **Step 1: Write the failing tests:** `searchDocs("stealth") finds public-vs-private`; `searchDocs("") returns []`; `searchDocs("(") does not throw and returns []`; `every DOCS_NAV path has a content file`; `unknown docs path shows Page not found with a link to /docs`; `on this page lists the h2 headings of the current page`; `public-vs-private says claim payouts are public`; `CodeTabs switches the visible code on click`.
- [ ] **Step 2: Run** `npx vitest run docs`. Expected: FAIL.
- [ ] **Step 3: Implement** the shell (left sidebar, search box, right rail from h2 headings, tabbed code) and write the six pages from PRODUCT.md sections 2, 2a and 3, README.md, docs/DEVELOPER-GUIDE.md and sdk/ and mcp/ sources. Use the "connect your agent" box on the docs index and the three path cards (Concepts, Developers, Integrators). Do not copy claims PRODUCT.md marks as residual risk without the matching caveat.
- [ ] **Step 4: Run** `npx vitest run` and `npm run build`. Expected: all PASS, build exit 0, `dist/llms.txt` exists.
- [ ] **Step 5: Commit** `feat(ui): add docs shell and core pages`.

### Task 6: Browser verification and docs update

**Files:**
- Modify: `PRODUCT.md` (Demo UI row), `README.md` (ui/ section), `docs/handoffs/RESIDUAL-RISK-2026-11-28.md` (UI row)

- [ ] **Step 1: Run** `cd ui && npm run build && npx vite preview --port 4173` in the background, open `/`, `/docs`, `/docs/concepts/public-vs-private`, `/nope` at 1280 px and 360 px; use the role picker with mouse and keyboard; use docs search with a match, no match, and `(`. Expected: no console errors, no horizontal scroll at 360 px.
- [ ] **Step 2: Update** the three docs to say the UI is now a site and docs shell with illustrative role previews and still makes no API or vault calls.
- [ ] **Step 3: Run** `npx vitest run` in ui/ and `git status --short`. Expected: all PASS; only intended files changed.
- [ ] **Step 4: Commit** `docs: describe the new site and docs shell`. Do not push.
