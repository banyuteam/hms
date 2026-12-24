# ADR-SVC-014: Accounting reports (read-through to the accounting application)

- Status: Draft (owner decision 2026-11-17 recorded in Decision 1; Decisions 4–9 await owner confirmation)
- Date: 2026-11-17
- Owners: hms_services
- Affected projects: hms_services (owner), hms_workspace/web (consumer), akutansi-rsb2 (external, read)
- Related: ADR-SVC-005 (tariff book — the closest shape: external financial reference, permission-gated, audited);
  ADR-SVC-012 (catalogue — the other external-source module); `standards/security/legacy-read-only-policy.md`
  (the layered read-only discipline this reuses); `legacy-read-polling-architecture.md`

## Context

Accounting for RSU Banyumanik 2 lives in its own application (`akutansi-rsb2`, Laravel + Filament): chart of
accounts, journals, ledger, subsidiary ledgers, payables and receivables, financial statements and bank
reconciliation. Its books for January–October 2026 were imported from the Finance department's own LAP KEU
workbooks and verified account by account; the remaining distance to Finance's figures is Rp 438.225.675,47 and
resolves entirely into four restatements Finance made outside any journal.

The owner asked for accounting to appear inside the HMS shell. On 2026-11-17 the owner chose the route:
**gradually, towards an API in hms_services** — the accounting application keeps its data and stays where it is.

That rules out two alternatives that had been on the table: rewriting accounting in Go under a `finance` schema in
hms_database (`hms_services/finance_engine` today holds a README and no code, and `finance` is not among the 16
schemas), and having the React workspace call the accounting application directly.

The accounting application already exposes what is needed. Since 2026-11-17 it serves seven read-only JSON
endpoints under `/api/v1/laporan/` — Neraca, Laba Rugi, Neraca Saldo, Neraca Lajur, Arus Kas, Buku Besar and
Aging — behind Sanctum tokens, each guarded by the same `can:View:<Laporan>` permission as its screen and its
PDF/Excel export route. No endpoint writes.

**This is the first outward HTTP call in hms_services.** A search of the repository finds `http.Client` and
`http.NewRequest` only in tests and in `healthcheck`, which calls the process's own `/healthz` on loopback.
Whatever is decided here becomes the pattern the next outward integration copies.

## Decision

1. **The accounting application keeps its data; hms_services reads it (owner, 2026-11-17).** No accounting data is
   copied into `hms` and no `finance` schema is created. The books stay in one place, which also keeps the
   verification trail — and the four restatement findings — intact.

2. **The web workspace never calls the accounting application directly.** React talks to `/api` on its own origin,
   proxied to hms-services (`VITE_DATA_SOURCE=bff`). Go stays the sole authority for authentication and
   authorization, as `hms_services/CLAUDE.md` requires. The workspace's own `.env.example` forbids the alternative
   outright: *"Never put passwords, API keys … in any VITE_ variable."*

3. **Read-only, and enforced in layers rather than trusted.** The accounting application exposes no write endpoint;
   the client in hms_services accepts `GET` only and refuses any other method before a request is built; the token
   it carries belongs to an account that holds only the seven `View:` permissions. Three layers for one rule, the
   same discipline as `integrations/legacyhms` (SELECT-only account, read-only session, `SELECT `-prefix check).

4. **One permission per report**, mirroring the accounting application rather than inventing a second vocabulary:

   | HMS permission | Accounting permission |
   |---|---|
   | `accounting.neraca.read` | `View:Neraca` |
   | `accounting.laba-rugi.read` | `View:LabaRugi` |
   | `accounting.neraca-saldo.read` | `View:NeracaSaldo` |
   | `accounting.neraca-lajur.read` | `View:NeracaLajur` |
   | `accounting.cash-flow.read` | `View:CashFlow` |
   | `accounting.buku-besar.read` | `View:BukuBesar` |
   | `accounting.aging.read` | `View:AgingReport` |

   One `accounting.read` for all seven was considered and not chosen: the accounting application already grants
   them one by one, and two definitions of "who may see the balance sheet" will diverge. Aging is the reason this
   matters most — it carries counterparty names and amounts owed per person, the most sensitive of the seven.

5. **Every read is audited, fail closed.** Accounting is internal financial data. ADR-SVC-005 audits tariff reads
   for the same reason, and `tariffs.record()` withholds the data and answers 503 when the audit write fails.
   This module follows it exactly: nothing is returned that was not recorded. Audit detail holds the report, the
   period and the row count — never figures or counterparty names.

6. **One service token, not per-user credentials.** hms_services calls the accounting application as a single
   caller; the accounting application cannot tell who is reading. That is the consequence of Decision 2 and it is
   acceptable only because hms_services writes the audit itself (Decision 5). The accounting application's own
   audit is not useful for this path and must not be relied on for it.

   The token is configuration, read through `config.parser.secret("ACCOUNTING_API_TOKEN", false)` so that
   `ACCOUNTING_API_TOKEN_FILE` works and the value is a `config.Secret` — redacted by `String`, `GoString` and
   `MarshalText`, revealed only where the code says `Reveal()`. It is optional at the parser and required by
   Decision 11; setting both the variable and its `_FILE` form is refused either way.

7. **Responses are parsed into typed structs, never `map[string]any`.** If the accounting application changes a
   field, Go fails loudly here rather than sending `null` to React. The lesson is already written in that
   codebase: a `?? null` in `neracaLajurPdf()` turned "this key is missing" into a valid value, and the error
   surfaced one step later in another file without naming its cause.

8. **Timeouts; no retries.** `http.Client{Timeout}` plus a per-request context, mirroring
   `LEGACY_DB_TIMEOUT_SECONDS` (5 seconds). Retries are safe on GET but were not chosen: one request would become
   three against a service that recomputes each report from scratch — `getNeracaData(2026, 8)` measured 87 ms over
   21 queries, and the year-to-date figures it depends on cost one pass per month since the books began.

9. **Buku Besar requires an account.** The accounting application answers 422 without `account_id`; hms_services
   refuses before calling. October 2026 is 5.225 rows across 156 accounts in one month. Its PDF route already
   refuses "all accounts" for the same reason, and an API looser than the UI only moves the failure somewhere less
   visible.

10. **When the accounting application is unreachable, HMS answers 503** with a neutral message and logs the real
    error — the `unavailable(w)` pattern from `tariffs`. Upstream error bodies, hosts and credentials never reach
    the browser.
11. **Off by default.** Unless `ACCOUNTING_API_BASE_URL` is set the module is off and hms-services serves its
    other modules unchanged; once set, the token is required and the URL must carry a scheme. A token without a
    base URL is refused rather than ignored. This follows `config.Files`, which is off unless `FILES_DIR` is set
    and then requires its scanner, and refuses `CLAMAV_ADDR` without it. Accounting must not be able to stop
    sign-in from working. Timeout is `ACCOUNTING_API_TIMEOUT_SECONDS`, 1–30, default 5 — the same default as
    `LEGACY_DB_TIMEOUT_SECONDS`.

12. **One composed resource: the ledger's account picker** (owner agreed 2026-12-22).
    `GET /api/v1/accounting/buku-besar/akun` has no counterpart in the accounting application. It reads that
    application's trial balance with the service token, keeps only the accounts that can carry postings, and
    returns code and name — no figures. It is guarded by `accounting.buku_besar.read`, not by the trial
    balance's permission.

    The ledger needs it: it refuses a request that does not name an account (Decision 9), and nobody knows
    account ids by heart. Two other routes were considered and set aside. Having the workspace read the trial
    balance itself breaks on the permission split this module is built around — someone holding
    `accounting.buku_besar.read` and nothing else would be refused the trial balance, so the picker would be
    empty for exactly the person entitled to use it. Adding an endpoint to the accounting application is
    cleanest in the abstract but puts a new contract in two projects for a list that already exists.

    Composing a resource that the upstream does not have is a thing to do deliberately rather than quietly, so
    it is written down here. Taking the list from the period's trial balance rather than a global chart of
    accounts is also the better answer on its own: the picker then offers only accounts that exist in the books
    for that month, and cannot propose one that is certain to come back empty.

13. **The billing register is patient-adjacent, and is treated differently from the reports** (added
    2026-12-22). `GET /api/v1/accounting/billing` is the first resource in this module whose rows are not
    aggregates: each one names an encounter (`no_rawat`). A report says what the hospital earned in a month;
    this says which visit was billed, for how much, under which guarantor. Three consequences follow.

    *Its own permission.* `accounting.billing.read` is granted separately and implies none of the eight report
    permissions, nor they it. Whoever may read the balance sheet has no business reading 59 thousand encounter
    lines by virtue of that.

    *A narrower audit detail than the reports get.* The trail records the filter, the page, how many rows
    matched and how many were returned — never an encounter number, and never the contents of the `q` search
    box, only the fact that a search ran. Free-text search input is user-supplied and would otherwise end up
    copied into an audit table that is kept for years (root `CLAUDE.md` §6: minimize PHI in logs and
    telemetry).

    *Paging, and refusal rather than clamping.* The only paged route in this module, because 59 thousand notas
    do not fit in one response; every other resource here returns whole. `per_halaman` is bounded 1–100 and
    `halaman` 1 or more, and an out-of-range value is a 400. The accounting application clamps instead, which
    is the right behaviour for a screen and the wrong one for an API: a request for 5.000 rows that silently
    returns 100 has answered a question nobody asked.

    Two figures in the response carry rules that the screen must honour and that no type system enforces.
    `klaim_sen` and `bayar_sen` are null when not one claim has come back, which is 19,9% of 2026 BPJS notas —
    printing zero there tells the reader BPJS paid nothing on a claim that is still running. And
    `total_tarif_sen` is null whenever rejected notas are included in the filter, because a duplicate-printed
    nota carries its tariff twice (November 2026: 10 notas, Rp 117.755.172); an overstated total is worse than
    no total, and both cases print a dash.

    *The payer says whether it is BPJS* (added 2026-12-23). `penjamin.bpjs` is a decision taken upstream,
    not a code for this module to interpret, and nothing here may compare `penjamin.kode` itself — the
    constant for it lives in the accounting application, already duplicated twice there. It exists because
    an empty claim cell otherwise means two different things at once: "not one claim has come back" for a
    BPJS nota, and "there will never be a claim" for a patient who paid their own bill. A client must blank
    the claim columns for a non-BPJS nota rather than print the same dash it uses for an outstanding one.

    `tarif_sen` is the hospital's tariff, which is neither revenue nor claim: for BPJS patients it measured
    1,55x the claim value the ledger recognises over Jan–Nov 2026. The gap is hospital tariff against INA-CBG
    package. It is not a shortfall and no label in any client may call it one.

    Money crosses this boundary as an integer number of sen, which is the stored form, rather than as the
    decimal strings the reports use. Nothing on the path can round it. New resources should prefer this.

14. **Banding Billing is a year, and it carries its own explanation** (added 2026-12-22).
    `GET /api/v1/accounting/banding-billing?tahun=2026` puts the hospital's tariff beside the revenue the
    ledger recognises. It is the only resource here whose period is a year rather than a month, because what
    the report looks for is whether the ratio is STABLE month to month: a single month cannot answer that —
    1,46 means nothing until the other eleven are known. All six datasets arrive in one response, matching
    the accounting application's own page; splitting them would force a client to reassemble that page from
    parts and open the door to showing one year's summary beside another year's table.

    Its own permission, `accounting.banding_billing.read`, implied by no report permission and implying none.
    This resource places two different sources side by side, and its difference is the easiest figure in the
    module to misread.

    *The explanation travels as data.* The year's difference sits around Rp 17 miliar. On the accounting
    application's page an explanatory box sits directly above that figure; over the API the number travels
    alone, and anyone seeing it without context reads it as money lost. It is not: tariff is the hospital's
    price, revenue is what the ledger recognises, and for BPJS patients that is the INA-CBG package value,
    lower by design. So `catatan` and `rasio_acuan` are fields of the response and are passed through
    unchanged. The HMS window renders its own localised text; hms_services is not only read by the HMS
    window.

    Three further shapes carry rules no type system enforces. A month's `rasio` is null when revenue is zero
    — a division that cannot be done, not a ratio of zero; months empty on both sides are absent entirely, so
    a null there is a finding. `klaim_sen` null means not one claim has come back that month. And an account
    with `terpetakan: false` has no counterpart in billing at all — its revenue came from a transaction that
    never produced a nota — so its difference and ratio are null rather than zero.

    `lain_dari_pengurangan` is true because the non-BPJS figures come from subtraction until the kd_pj
    mapping is settled, and the ledger side holds accounts with no billing counterpart. A client must not
    present them beside the BPJS figures as if they stood on equally firm ground.

    `per_jenis` under `ditolak` must be shown wherever its total is: on `nota_tercetak_ganda` the source rows
    are genuinely doubled, so the stored tariff is already inflated and quoting the total alone overstates
    what is missing by about twice.

15. **Adding a field to the accounting API is a breaking change, and the release order is part of the
    contract** (added 2026-12-23). The reader uses `DisallowUnknownFields`, so one unrecognised field
    discards the WHOLE response. On 23 December the accounting application began sending `penjamin.bpjs`
    and `rasio_acuan_periode` while the running `hms-services` binary predated the structs that accept
    them; both billing screens answered 503 with no code wrong anywhere and every test green on both sides.

    The guard stays. Without it a RENAMED upstream field arrives silently as a zero value — an empty column,
    no error, nobody suspicious — and that is the most expensive failure mode this system has: the missing
    COA hierarchy went thirteen days unnoticed because the totals stayed right, and the API spec described a
    field called `nomor` that is really `no_jurnal`, caught by comparing against a live response rather than
    by any test. A loud 503 in the first minute is cheaper than a quiet blank column found months later.

    So the ordering is a rule, not a habit: **rebuild and run `hms_services` first, then let the accounting
    application send the new field.** Parsing a response that does not yet contain a field is fine — only
    unknown fields are refused, not missing ones — so the Go side can always go first. The reverse order is
    always 503.

    The case, its symptoms, and the five causes ruled out on the day are written up in
    `documentation/architecture/urutan-rilis-akuntansi.md` so the next person tracing a 503 does not repeat
    the same search.

16. **Ageing carries two things that are not presentation choices** (added 2026-12-23). The screen may be
    rearranged freely except in these two respects, because both encode decisions taken on the accounting
    side for reasons that cost real time to learn.

    The band `tanpa_tanggal` is not an age. It holds invoices with no invoice date, whose age cannot be
    computed and is not guessed (accounting decision D74). Its column stays on screen even when the band is
    empty: a column that disappears when it holds nothing cannot be noticed when it holds something. On the
    payable side it is normally the ONLY band with a figure, because that subledger records balances per
    supplier and no dates at all. Its bucket has null `min` and `max` — genuinely none — which is why those
    are pointers in Go and nullable in the Zod schema; read as plain integers they would print the band as
    the range "0 to 0 days".

    The coverage block (accounting decision D76) sits ABOVE the figures. The collections register and the
    general ledger are not meant to agree — one is a worksheet, the other the books — and a difference read
    without that in mind looks like a broken system. Chasing that imaginary fault has already cost this
    project days, twice. Whoever reads the total must have passed the measurement first, so the order is
    asserted on the document in `AgingWindow.test.tsx` rather than left to whoever edits the JSX next.

    Overpayments travel with it for the same reason: the ageing skips anything with nothing left owing, so
    without that list money held on someone else's behalf appears nowhere on the screen at all.

    This endpoint had never worked before today. Its Go contract was four fields out of date and answered
    503 on every real request, unnoticed because no screen called it. See the second case in
    `urutan-rilis-akuntansi.md`, and the rule it adds: a contract read from the accounting application needs
    a test that decodes the shape that application really sends, with `DisallowUnknownFields` — not a
    fixture written from this side, which can only ever contain what this side already knows. Six contracts
    still lack one.

## Alternatives considered

- **Rewrite accounting in Go under schema `finance`.** The cleanest end state and the one `finance_engine/README.md`
  sketches. Not chosen: it discards a verified ledger, its 855 tests and its two-layer import checks, and the
  problem it solves — one database — is not a problem anyone has today.
- **React calls the accounting application directly.** Fewest moving parts. Not chosen: it needs a credential in
  the browser bundle, which the workspace's own configuration forbids, and it puts a second authorization system
  behind one screen.
- **Copy accounting figures into `hms` on a schedule.** Would survive the accounting application being down. Not
  chosen: two copies of the books is the failure mode this project has spent months removing, and a stale balance
  sheet that looks current is worse than one that is briefly unavailable.

## Consequences

- Positive: accounting appears in the HMS shell without moving the books; the verification trail and the four
  restatement findings stay where they are; the module is small enough to grow one report at a time.
- Negative: HMS now depends on a service it does not own being up. There is no cache, so an accounting outage is an
  accounting outage in HMS too (Decision 10 makes it legible).
- Negative: this is the first outward HTTP integration here; the client, its timeouts and its error handling will be
  copied by whatever integrates next, including by people who will not read this ADR.
- Privacy/security: accounting holds no PHI, but Aging holds counterparty names and amounts owed. Permission-gated
  per report and audited per read.

## Open questions (owner)

- **Which HMS roles hold which of the seven permissions.** This is the same table that has been waiting for the
  Finance department since 13 August (`akutansi-rsb2/docs/pertanyaan-keuangan.md`, item 15), now blocking two
  systems. Until answered, no role holds any of them — the rule this project has used from the start.
- **The accounting application's base URL from the HMS host**, and whether it is reachable from where hms-services
  runs in each environment.
- **Who owns the service account** in the accounting application, and how its token is rotated.

## Rollout

1. **Neraca only.** It proves the chain that does not exist yet in this repository: Go calls an outward HTTP
   service, carries a secret from `core/config`, handles a timeout, writes an audit event and serves the result.
   If something unexpected surfaces, it surfaces while one report is missing rather than seven.
2. The remaining five list-shaped reports, which are repetition once the chain holds.
3. Buku Besar, which is the only one with a required parameter and a size limit.
4. Identity: mapping an HMS session to what the accounting application would call a role. Deliberately last,
   because it waits on the rights matrix.

## Acceptance criteria

- [x] `core/config`: `ACCOUNTING_API_BASE_URL` and `ACCOUNTING_API_TOKEN` (with `_FILE`), validated at startup,
      with tests for the missing and the both-set cases.
      with tests for the missing and the both-set cases.
- [x] GET-only client with timeout, typed decoding, and a test proving a non-GET method is refused before a request
      is built.
- [x] Neraca: permission registered, endpoint behind `RequireSession` + `RequirePermission`.
- [x] The remaining six reports, each with its own permission.
- [x] A test proving one report's permission does not open another. Needs the database: `RequirePermission` calls
      `svc.Authorize`, so this belongs with the PostgreSQL integration tests below.
- [x] Audit written per read, fail closed, with a test that withholds the data when the audit write fails.
- [x] Buku Besar refuses a request without `account_id`.
- [x] Upstream failure answers 503 and leaks nothing: a test asserting the upstream error body does not appear in
      the response.
- [x] PostgreSQL integration tests, as the other modules have.
- [ ] Web: the Keuangan window reads through `/api`, and hides what the session may not see — the shell already
      does this elsewhere (`emr.payer.forbidden`).
- [x] `check-accounting-contracts`: every contract compared against the running accounting application, in both
      directions, reporting unknown fields, fields no longer sent, and nulls answered with a value. Tests cannot
      do this — a fixture written from this side only ever contains what this side already knows.
- [ ] Owner: the rights matrix; the base URL per environment; the service account.