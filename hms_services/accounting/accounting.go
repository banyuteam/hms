// Package accounting serves the accounting application's financial reports inside HMS (ADR-SVC-014). It holds no
// figures of its own: every number here was computed by the accounting application, which owns the books.
//
// Reads are permission-gated per report and audited fail closed — accounting is internal financial data, the same
// treatment ADR-SVC-005 gives the tariff book.
package accounting

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"hms/services/core/httpx"
	integ "hms/services/integrations/accounting"
	"hms/services/platform/audit"
	"hms/services/platform/iam"
)

// PermNeracaRead allows reading the balance sheet.
//
// One permission per report, mirroring the accounting application's own can:View:<Laporan> rather than inventing a
// second vocabulary (ADR-SVC-014 Decision 4). Aging is the reason this matters most: it carries counterparty names
// and amounts owed per person, the most sensitive of the seven.
const (
	PermNeracaRead           = "accounting.neraca.read"
	PermLabaRugiRead         = "accounting.laba_rugi.read"
	PermNeracaSaldoRead      = "accounting.neraca_saldo.read"
	PermNeracaLajurRead      = "accounting.neraca_lajur.read"
	PermCashFlowRead         = "accounting.cash_flow.read"
	PermBukuBesarRead        = "accounting.buku_besar.read"
	PermBukuPembantuRead     = "accounting.buku_pembantu.read"
	PermPiutangRead          = "accounting.piutang.read"
	PermHutangRead           = "accounting.hutang.read"
	PermPemetaanPenjaminRead = "accounting.pemetaan_penjamin.read"
	PermPemetaanDebiturRead  = "accounting.pemetaan_debitur.read"
	PermPeriodeRead          = "accounting.periode.read"
	PermAgingRead            = "accounting.aging.read"
	PermAkunRead             = "accounting.akun.read"
	PermBillingRead          = "accounting.billing.read"
	PermBandingRead          = "accounting.banding_billing.read"
)

var Permissions = []iam.PermissionDef{
	{Code: PermNeracaRead, Description: "View the balance sheet (Neraca)"},
	{Code: PermLabaRugiRead, Description: "View the income statement (Laba Rugi)"},
	{Code: PermNeracaSaldoRead, Description: "View the trial balance (Neraca Saldo)"},
	{Code: PermNeracaLajurRead, Description: "View the worksheet (Neraca Lajur)"},
	{Code: PermCashFlowRead, Description: "View the cash flow statement (Arus Kas)"},
	{Code: PermBukuBesarRead, Description: "View the general ledger (Buku Besar), one account at a time"},
	{Code: PermBukuPembantuRead, Description: "View the subsidiary ledger (Buku Pembantu), including counterparty names"},
	{Code: PermPiutangRead, Description: "View the receivables register, one row per invoice, naming debtors"},
	{Code: PermHutangRead, Description: "View the payables register, one row per invoice, naming creditors"},
	{Code: PermPemetaanPenjaminRead, Description: "View which payer (penjamin) maps to which revenue account"},
	{Code: PermPemetaanDebiturRead, Description: "View which debtor maps to which receivable account, naming debtors"},
	{Code: PermPeriodeRead, Description: "View which accounting periods are locked, and the state of their closing"},
	{Code: PermAgingRead, Description: "View receivable and payable ageing, including counterparty names"},
	{Code: PermAkunRead, Description: "View the chart of accounts (Daftar Akun)"},
	{Code: PermBillingRead, Description: "View the billing register (Daftar Billing), per encounter"},
	{Code: PermBandingRead, Description: "View tariff against recognised revenue (Banding Billing)"},
}

// Reader is the outward read side (integrations/accounting.Client).
type Reader interface {
	Get(ctx context.Context, path string, q url.Values, out any) error
}

// AuditWriter writes audit events (iam.PgStore).
type AuditWriter interface {
	WriteAudit(ctx context.Context, ev audit.Event) error
}

type Handler struct {
	reader Reader
	audit  AuditWriter
	iam    *iam.Handler
	logger *slog.Logger
	now    func() time.Time
}

func NewHandler(reader Reader, auditor AuditWriter, iamHandler *iam.Handler, logger *slog.Logger) *Handler {
	return &Handler{reader: reader, audit: auditor, iam: iamHandler, logger: logger, now: time.Now}
}

func (h *Handler) Register(mux *http.ServeMux) {
	route := func(pattern, permission string, fn http.HandlerFunc) {
		mux.Handle(pattern, h.iam.RequireSession(h.iam.RequirePermission(permission, fn)))
	}
	route("GET /api/v1/accounting/neraca", PermNeracaRead, h.neraca)
	route("GET /api/v1/accounting/laba-rugi", PermLabaRugiRead, h.labaRugi)
	route("GET /api/v1/accounting/neraca-saldo", PermNeracaSaldoRead, h.neracaSaldo)
	route("GET /api/v1/accounting/neraca-lajur", PermNeracaLajurRead, h.neracaLajur)
	route("GET /api/v1/accounting/cash-flow", PermCashFlowRead, h.cashFlow)
	route("GET /api/v1/accounting/buku-besar", PermBukuBesarRead, h.bukuBesar)
	route("GET /api/v1/accounting/buku-besar/akun", PermBukuBesarRead, h.bukuBesarAkun)
	route("GET /api/v1/accounting/buku-pembantu", PermBukuPembantuRead, h.bukuPembantu)
	route("GET /api/v1/accounting/buku-pembantu/pilihan", PermBukuPembantuRead, h.bukuPembantuPilihan)
	route("GET /api/v1/accounting/piutang", PermPiutangRead, h.piutang)
	route("GET /api/v1/accounting/hutang", PermHutangRead, h.hutang)
	route("GET /api/v1/accounting/pemetaan/penjamin", PermPemetaanPenjaminRead, h.pemetaanPenjamin)
	route("GET /api/v1/accounting/pemetaan/debitur", PermPemetaanDebiturRead, h.pemetaanDebitur)
	route("GET /api/v1/accounting/periode", PermPeriodeRead, h.periode)
	route("GET /api/v1/accounting/aging", PermAgingRead, h.aging)
	route("GET /api/v1/accounting/akun", PermAkunRead, h.akun)
	route("GET /api/v1/accounting/billing", PermBillingRead, h.billing)
	route("GET /api/v1/accounting/billing/pilihan", PermBillingRead, h.billingPilihan)
	route("GET /api/v1/accounting/banding-billing", PermBandingRead, h.bandingBilling)
}

// Period is the report period as the accounting application returns it.
type Period struct {
	Year  int `json:"tahun"`
	Month int `json:"bulan"`
}

// Line is one account on a position report. Nilai carries its sign: contra accounts arrive negative, and the
// reader needs that sign to add the column up. Making it absolute here would force every consumer to work the
// direction out again.
type Line struct {
	Code       string      `json:"kode"`
	Name       string      `json:"nama"`
	Type       string      `json:"tipe"`
	NormalSide string      `json:"saldo_normal"`
	Depth      int         `json:"depth"`
	IsHeader   bool        `json:"is_header"`
	Amount     json.Number `json:"nilai"`
}

type Group struct {
	Lines []Line      `json:"baris"`
	Total json.Number `json:"total"`
}

// BalanceSheet is the shape of GET /api/v1/laporan/neraca.
//
// Two of its figures live in no account at all: there is no year-end closing journal in the accounting
// application (the Finance department's answer of 2 September), so last year's result and this year's are
// computed and reported as their own lines. A reader must not look for them in the general ledger.
type BalanceSheet struct {
	Period               Period      `json:"periode"`
	Assets               Group       `json:"aset"`
	Liabilities          Group       `json:"kewajiban"`
	Equity               Group       `json:"ekuitas"`
	PriorYearResult      json.Number `json:"laba_tahun_lalu"`
	CurrentYearResult    json.Number `json:"laba_rugi_berjalan"`
	TotalLiabilityEquity json.Number `json:"total_kewajiban_ekuitas"`

	// Difference is sent as it stands, not folded into a "balanced" verdict. What counts as balanced is one
	// decision and it belongs to one place — Journal::selisihSeimbang() over there, not to a second opinion here.
	Difference json.Number `json:"selisih"`
}

// IncomeStatement is GET /api/v1/laporan/laba-rugi. Its line groups have the same shape as the balance sheet's,
// and a contra account inside a group arrives with its sign already reversed by the accounting application:
// a purchase discount reduces cost of sales rather than adding to it.
type IncomeStatement struct {
	Period      Period `json:"periode"`
	Revenue     []Line `json:"pendapatan"`
	CostOfSales []Line `json:"hpp"`
	Expenses    []Line `json:"beban"`
	OtherCost   []Line `json:"biaya_lain"`
	Tax         []Line `json:"pajak"`
	Totals      struct {
		Revenue     json.Number `json:"pendapatan"`
		CostOfSales json.Number `json:"hpp"`
		Expenses    json.Number `json:"beban"`
		OtherCost   json.Number `json:"biaya_lain"`
		Tax         json.Number `json:"pajak"`
		GrossProfit json.Number `json:"laba_kotor"`
		Operating   json.Number `json:"laba_operasi"`
		Net         json.Number `json:"laba_rugi"`
	} `json:"total"`
}

// TrialBalanceRow carries two flags a reader must honour.
//
// SubtotalCampuran marks a group whose children run in both directions — adding them up produces a number with no
// meaning, so the accounting application's own screens, PDF and Excel all print "—" there. It is not zero.
// SubtotalTurunan marks a group row, whose figures already contain its children's: summing rows with it set
// double-counts.
type TrialBalanceRow struct {
	AccountID  int     `json:"account_id"`
	Code       string  `json:"code"`
	Name       string  `json:"name"`
	Type       string  `json:"type"`
	NormalSide *string `json:"normal_side"`
	IsHeader   bool    `json:"is_header"`
	Depth      int     `json:"depth"`
	ParentID   *int    `json:"parent_id"`
	// Null on a mixed-direction subtotal, where no lawful figure exists — not zero, which is a real amount and
	// invites the column to be added up. Pointers because `json.Number` is a string underneath: JSON null
	// decodes into it as a no-op, leaving "", which then marshals back out as 0 and quietly turns "there is no
	// answer" into "the answer is nothing". The movement columns stay non-pointer; debit is debit whichever way
	// the children run, so those are always a figure.
	OpeningBalance   *json.Number `json:"opening_balance"`
	DebitAmount      json.Number  `json:"debit_amount"`
	CreditAmount     json.Number  `json:"credit_amount"`
	ClosingBalance   *json.Number `json:"closing_balance"`
	SubtotalTurunan  bool         `json:"subtotal_turunan"`
	SubtotalCampuran bool         `json:"subtotal_campuran"`
}

type TrialBalance struct {
	Period Period `json:"periode"`
	Data   struct {
		Rows        []TrialBalanceRow `json:"rows"`
		TotalDebit  json.Number       `json:"total_debit"`
		TotalCredit json.Number       `json:"total_credit"`
		IsBalanced  bool              `json:"is_balanced"`
		PeriodYear  int               `json:"period_year"`
		PeriodMonth int               `json:"period_month"`
	} `json:"data"`
}

// WorksheetTotals is one set of the worksheet's six columns.
type WorksheetTotals struct {
	NSDebit   json.Number `json:"ns_debit"`
	NSCredit  json.Number `json:"ns_credit"`
	LRDebit   json.Number `json:"lr_debit"`
	LRCredit  json.Number `json:"lr_credit"`
	NERDebit  json.Number `json:"ner_debit"`
	NERCredit json.Number `json:"ner_credit"`
}

type WorksheetRow struct {
	Code      string      `json:"code"`
	Name      string      `json:"name"`
	Type      string      `json:"type"`
	Derived   bool        `json:"turunan"`
	NSDebit   json.Number `json:"ns_debit"`
	NSCredit  json.Number `json:"ns_credit"`
	LRDebit   json.Number `json:"lr_debit"`
	LRCredit  json.Number `json:"lr_credit"`
	NERDebit  json.Number `json:"ner_debit"`
	NERCredit json.Number `json:"ner_credit"`
}

// Worksheet is GET /api/v1/laporan/neraca-lajur.
//
// Two of its parts need explaining to whoever renders it. Penyeimbang is the balancing line at the foot — the side
// it falls on is not a style choice: in the profit columns a profit means credit exceeds debit, so the balancing
// figure goes on the debit side, and in the balance columns it is the other way round. And Jembatan is the bridge
// to the Finance department's own convention: they write contra accounts as negative numbers, this system stores
// them as positive amounts on the opposite side, so TotalsKonvensi is what matches their workbook while
// TotalsAkhir is what matches the ledger.
type Worksheet struct {
	Period Period `json:"periode"`
	Data   struct {
		Rows        []WorksheetRow  `json:"rows"`
		Totals      WorksheetTotals `json:"totals"`
		Penyeimbang struct {
			LRDebit   json.Number `json:"lr_debit"`
			LRCredit  json.Number `json:"lr_credit"`
			NERDebit  json.Number `json:"ner_debit"`
			NERCredit json.Number `json:"ner_credit"`
		} `json:"penyeimbang"`
		TotalsAkhir WorksheetTotals `json:"totals_akhir"`
		Jembatan    struct {
			NS  json.Number `json:"ns"`
			LR  json.Number `json:"lr"`
			NER json.Number `json:"ner"`
		} `json:"jembatan"`
		TotalsKonvensi WorksheetTotals `json:"totals_konvensi"`
		LabaRugi       json.Number     `json:"laba_rugi"`
		LabaTahunLalu  json.Number     `json:"laba_tahun_lalu"`
		Year           int             `json:"year"`
		Month          int             `json:"month"`
	} `json:"data"`
}

// JournalLine is one posting as it appears in the ledger and the cash flow statement.
type JournalLine struct {
	ID          int         `json:"id"`
	Date        *string     `json:"tanggal"`
	JournalNo   *string     `json:"no_jurnal"`
	Kind        *string     `json:"jenis"`
	Description *string     `json:"keterangan"`
	HelperCode  *string     `json:"kode_pembantu"`
	Debit       json.Number `json:"debit"`
	Credit      json.Number `json:"kredit"`
}

// CashFlow is GET /api/v1/laporan/cash-flow. Transfers between the hospital's own accounts are left out by the
// accounting application: a deposit from the cash box to a bank account is not money entering or leaving, and
// counting it would answer "how much came in this month" too high on both sides.
type CashFlow struct {
	Period   Period        `json:"periode"`
	Receipts []JournalLine `json:"penerimaan"`
	Payments []JournalLine `json:"pengeluaran"`
	Totals   struct {
		Receipts json.Number `json:"penerimaan"`
		Payments json.Number `json:"pengeluaran"`
		Net      json.Number `json:"net"`
	} `json:"total"`
	OpeningBalance json.Number `json:"saldo_awal"`
	ClosingBalance json.Number `json:"saldo_akhir"`
}

type LedgerAccount struct {
	Code           string        `json:"kode"`
	Name           string        `json:"nama"`
	NormalSide     *string       `json:"saldo_normal"`
	OpeningBalance json.Number   `json:"saldo_awal"`
	TotalDebit     json.Number   `json:"total_debit"`
	TotalCredit    json.Number   `json:"total_kredit"`
	ClosingBalance json.Number   `json:"saldo_akhir"`
	Lines          []JournalLine `json:"baris"`
}

type Ledger struct {
	Period   Period          `json:"periode"`
	Accounts []LedgerAccount `json:"akun"`
}

// AgeingBucket is one age band. Min and Max are pointers because the undated bucket genuinely has neither
// (accounting decision D74); decoded into plain ints, its absent bounds would read as the band "0 to 0 days".
type AgeingBucket struct {
	Label string `json:"label"`
	Min   *int   `json:"min"`
	Max   *int   `json:"max"`
}

// AgeingRow is one counterparty's debt spread over the bands. Undated carries what cannot be aged at all: invoices
// with no date. Accounting decision D74 keeps those in a band of their own rather than guessing an age or dropping
// them, so that what cannot be aged is visible as such. On the payable side it is usually the only band with a
// figure, because the source has no invoice dates at all — see PayableCoverage.
type AgeingRow struct {
	Name     string      `json:"name"`
	Payer    *string     `json:"penjamin"`
	Current  json.Number `json:"current"`
	B31To60  json.Number `json:"b31_60"`
	B61To90  json.Number `json:"b61_90"`
	B91To180 json.Number `json:"b91_180"`
	Over180  json.Number `json:"over180"`
	Undated  json.Number `json:"tanpa_tanggal"`
	Total    json.Number `json:"total"`
}

// AgeingTotals is the foot of the table, and it is deliberately NOT an AgeingRow. The accounting application
// sends the bands and the total and nothing else: a total belongs to no counterparty, so it carries no name and
// no payer. Giving it a row's shape made this service answer with an empty name and a null payer that the books
// never sent — found by check-accounting-contracts on its first run against the live system.
type AgeingTotals struct {
	Current  json.Number `json:"current"`
	B31To60  json.Number `json:"b31_60"`
	B61To90  json.Number `json:"b61_90"`
	B91To180 json.Number `json:"b91_180"`
	Over180  json.Number `json:"over180"`
	Undated  json.Number `json:"tanpa_tanggal"`
	Total    json.Number `json:"total"`
}

// AgeingCoverageAccount is one receivable account compared against what the collections register records for it.
type AgeingCoverageAccount struct {
	Code         string      `json:"code"`
	Name         string      `json:"name"`
	Balance      json.Number `json:"saldo"`
	Recorded     json.Number `json:"tercatat"`
	RecordedRows int         `json:"tercatat_baris"`
}

// AgeingCoverage measures the receivable register against the general ledger (accounting decision D76). The two are
// not meant to be equal — one is a collections worksheet, the other the books — and a difference shown without this
// measurement beside it gets read as a system fault. That has already cost this project two days twice over, which
// is why the figures travel together and the screen must not show one without the other.
type AgeingCoverage struct {
	Accounts            []AgeingCoverageAccount `json:"rincian"`
	RecordedOutside     json.Number             `json:"tercatat_luar"`
	RecordedOutsideRows int                     `json:"tercatat_luar_baris"`
	Ledger              json.Number             `json:"buku_besar"`
	BPJS                json.Number             `json:"bpjs"`
	LedgerWithoutBPJS   json.Number             `json:"buku_tanpa_bpjs"`
	Register            json.Number             `json:"daftar"`
	Difference          json.Number             `json:"selisih"`
	RemainingDifference json.Number             `json:"sisa_selisih"`
	Period              string                  `json:"periode"`
}

// AgeingPayableAccount is one payable account's ledger balance. There is no per-invoice comparison here because the
// payable source records none.
type AgeingPayableAccount struct {
	Code    string      `json:"code"`
	Name    string      `json:"name"`
	Balance json.Number `json:"saldo"`
}

// AgeingPayableCoverage is the payable side of D76, and it answers a different question from AgeingCoverage: not
// "why do these two figures differ" but "why is this table empty". The answer is that the payable subledger carries
// opening and closing balances per vendor and no invoice dates, so no age can be computed from it.
type AgeingPayableCoverage struct {
	Accounts []AgeingPayableAccount `json:"rincian"`
	Ledger   json.Number            `json:"buku_besar"`
	Recorded json.Number            `json:"tercatat"`
	Rows     int                    `json:"jumlah_baris"`
	CodeFrom string                 `json:"kode_awal"`
	CodeTo   string                 `json:"kode_akhir"`
	Period   string                 `json:"periode"`
}

// AgeingOverpayment is a receivable paid beyond its amount. The ageing loop skips anything with nothing left owing,
// so without this list money held on someone else's behalf appears nowhere at all.
type AgeingOverpayment struct {
	DebtorName  string      `json:"debtor_name"`
	InvoiceDate *string     `json:"invoice_date"`
	Amount      json.Number `json:"kelebihan"`
}

// Ageing is GET /api/v1/laporan/aging. It names counterparties and what each of them owes — the most sensitive of
// the seven reports, and the reason the permissions are granted one by one rather than as a single
// accounting.read.
//
// AsOfDate is NOT the ISO date that was asked for: the accounting application answers with it written out for a
// reader ("23 Desember 2026"). Never feed it back as the as_of_date parameter.
//
// Coverage is present for type=receivable and PayableCoverage for type=payable; each is null for the other, and
// either can be null when the accounts are missing or their normal sides are mixed.
type Ageing struct {
	Type            string                  `json:"type"`
	Rows            []AgeingRow             `json:"rows"`
	GrandTotal      AgeingTotals            `json:"grand_total"`
	Buckets         map[string]AgeingBucket `json:"buckets"`
	AsOfDate        string                  `json:"as_of_date"`
	Coverage        *AgeingCoverage         `json:"cakupan"`
	PayableCoverage *AgeingPayableCoverage  `json:"cakupan_hutang"`
	Overpayments    []AgeingOverpayment     `json:"kelebihan_bayar"`
}

func (h *Handler) neraca(w http.ResponseWriter, r *http.Request) {
	year, month, ok := period(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"year 2000-2100 and month 1-12 are required.")
		return
	}

	q := url.Values{}
	q.Set("year", strconv.Itoa(year))
	q.Set("month", strconv.Itoa(month))

	var out BalanceSheet
	if err := h.reader.Get(r.Context(), "/api/v1/laporan/neraca", q, &out); err != nil {
		h.failed(w, "neraca", err)
		return
	}

	resource := strconv.Itoa(year) + "-" + strconv.Itoa(month)
	detail := map[string]string{
		"report": "neraca",
		"lines":  strconv.Itoa(len(out.Assets.Lines) + len(out.Liabilities.Lines) + len(out.Equity.Lines)),
	}

	// Figures and account names stay out of the audit detail: the trail records that someone read the balance
	// sheet for a period, not what it said.
	if h.record(w, r, PermNeracaRead, resource, detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) labaRugi(w http.ResponseWriter, r *http.Request) {
	var out IncomeStatement
	if h.report(w, r, "/api/v1/laporan/laba-rugi", "laba-rugi", PermLabaRugiRead, &out, nil) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) neracaSaldo(w http.ResponseWriter, r *http.Request) {
	extra := url.Values{}
	if r.URL.Query().Get("sertakan_akun_nol") != "" {
		extra.Set("sertakan_akun_nol", r.URL.Query().Get("sertakan_akun_nol"))
	}
	var out TrialBalance
	if h.report(w, r, "/api/v1/laporan/neraca-saldo", "neraca-saldo", PermNeracaSaldoRead, &out, extra) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) neracaLajur(w http.ResponseWriter, r *http.Request) {
	var out Worksheet
	if h.report(w, r, "/api/v1/laporan/neraca-lajur", "neraca-lajur", PermNeracaLajurRead, &out, nil) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) cashFlow(w http.ResponseWriter, r *http.Request) {
	var out CashFlow
	if h.report(w, r, "/api/v1/laporan/cash-flow", "cash-flow", PermCashFlowRead, &out, nil) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// bukuBesar requires an account. October 2026 without one is 5.225 rows across 156 accounts in a single month;
// the accounting application's own PDF route refuses "all accounts" for the same reason, and an API looser than
// the UI only moves the failure somewhere less visible.
func (h *Handler) bukuBesar(w http.ResponseWriter, r *http.Request) {
	accountID := r.URL.Query().Get("account_id")
	if n, err := strconv.Atoi(accountID); err != nil || n <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"account_id is required: the whole ledger of one month is thousands of rows.")
		return
	}

	extra := url.Values{"account_id": {accountID}}
	if v := r.URL.Query().Get("hanya_yang_bergerak"); v != "" {
		extra.Set("hanya_yang_bergerak", v)
	}

	var out Ledger
	if h.report(w, r, "/api/v1/laporan/buku-besar", "buku-besar", PermBukuBesarRead, &out, extra) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// LedgerAccountOption is one choice in the ledger's account picker: enough to name an account and ask for it,
// and nothing more. No balances — the picker is a list of names, not a report.
type LedgerAccountOption struct {
	ID   int    `json:"id"`
	Code string `json:"kode"`
	Name string `json:"nama"`
}

// LedgerAccounts answers "which accounts can I open the ledger for in this month".
type LedgerAccounts struct {
	Period   Period                `json:"periode"`
	Accounts []LedgerAccountOption `json:"akun"`
}

// bukuBesarAkun lists the accounts the ledger can be opened for, guarded by the ledger's own permission.
//
// There is no account-list endpoint in the accounting application, and the ledger is useless without one: it
// refuses a request that does not name an account, and nobody knows account ids by heart. Three ways out were
// considered.
//
// The workspace could read the trial balance itself and build the list from it. That breaks on the permission
// split this module is built around: someone holding accounting.buku_besar.read and nothing else would be
// refused the trial balance, and the picker would be empty for exactly the person entitled to use it.
//
// The accounting application could grow an endpoint of its own. Cleanest in the abstract, but it adds a contract
// in two projects for a list that is already available.
//
// So hms_services composes it: the trial balance read with the service token it already holds, reduced to code
// and name, served under the ledger's permission. This is a resource with no counterpart upstream, which is a
// thing to do deliberately and write down rather than slip in — recorded in ADR-SVC-014.
//
// Taking it from the period's trial balance rather than a global chart of accounts is also the better answer:
// the list then holds only accounts that exist in the books for that month, so the picker cannot offer one that
// is certain to come back empty.
func (h *Handler) bukuBesarAkun(w http.ResponseWriter, r *http.Request) {
	var tb TrialBalance
	if !h.report(w, r, "/api/v1/laporan/neraca-saldo", "buku-besar-akun", PermBukuBesarRead, &tb, nil) {
		return
	}

	out := LedgerAccounts{Period: tb.Period, Accounts: make([]LedgerAccountOption, 0, len(tb.Data.Rows))}
	for _, row := range tb.Data.Rows {
		// Group rows carry no postings of their own, so their ledger is always empty. Offering them would be
		// offering a dead end.
		if row.IsHeader {
			continue
		}
		out.Accounts = append(out.Accounts, LedgerAccountOption{ID: row.AccountID, Code: row.Code, Name: row.Name})
	}

	httpx.WriteJSON(w, http.StatusOK, out)
}

// SubsidiaryRow is one counterparty inside an account: what it owed at the start, what moved, what is left.
type SubsidiaryRow struct {
	Code    string      `json:"kode"`
	Opening json.Number `json:"awal"`
	Debit   json.Number `json:"debet"`
	Credit  json.Number `json:"kredit"`
	Closing json.Number `json:"akhir"`
}

// SubsidiaryTotals is one set of the four columns: the subsidiary ledger's own total, or the account's position
// in the general ledger, which are the two things D70 puts side by side.
type SubsidiaryTotals struct {
	Opening json.Number `json:"awal"`
	Debit   json.Number `json:"debet"`
	Credit  json.Number `json:"kredit"`
	Closing json.Number `json:"akhir"`
}

// SubsidiaryAccount names the account the report is about.
type SubsidiaryAccount struct {
	ID         int     `json:"id"`
	Code       string  `json:"kode"`
	Name       string  `json:"nama"`
	NormalSide *string `json:"saldo_normal"`
}

// Subsidiary is GET /api/v1/laporan/buku-pembantu: an account's balance broken down by counterparty.
//
// Ledger and Difference are not optional extras. Accounting decision D70 is that a subsidiary ledger which does
// not agree with its parent account is a wrong subsidiary ledger, and that this must be readable without being
// looked for — so the comparison travels with the figures every time, including when it agrees. Sent only when
// it disagrees, a reader could not tell "agrees" from "not checked".
//
// OpeningFrom is the date the per-counterparty opening balances were taken from, and null means they were never
// imported — in which case every opening figure is zero for that reason, not because nothing was owed. It
// belongs in the answer because the opening column cannot be judged without it.
type Subsidiary struct {
	Period      Period            `json:"periode"`
	Account     SubsidiaryAccount `json:"akun"`
	OpeningFrom *string           `json:"batas_saldo_awal"`
	Rows        []SubsidiaryRow   `json:"baris"`
	Total       SubsidiaryTotals  `json:"jumlah"`
	Ledger      SubsidiaryTotals  `json:"buku_besar"`
	Difference  json.Number       `json:"selisih"`
}

// SubsidiaryOption is one choice in the subsidiary ledger's account picker.
type SubsidiaryOption struct {
	ID   int    `json:"id"`
	Code string `json:"kode"`
	Name string `json:"nama"`
}

// SubsidiaryAccounts is the picker. The accounting application derives it from what exists rather than from a
// list written anywhere, so neither side carries a list that goes stale the day finance adds an account.
type SubsidiaryAccounts struct {
	Accounts    []SubsidiaryOption `json:"akun"`
	OpeningFrom *string            `json:"batas_saldo_awal"`
}

// bukuPembantu requires an account, for the same reason bukuBesar does: without one the request is every
// counterparty in every account at once.
func (h *Handler) bukuPembantu(w http.ResponseWriter, r *http.Request) {
	accountID := r.URL.Query().Get("account_id")
	if n, err := strconv.Atoi(accountID); err != nil || n <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"account_id is required: every counterparty in every account is thousands of rows.")
		return
	}

	var out Subsidiary
	if h.report(w, r, "/api/v1/laporan/buku-pembantu", "buku-pembantu", PermBukuPembantuRead, &out,
		url.Values{"account_id": {accountID}}) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// bukuPembantuPilihan serves the account picker. Audited like the report: it reveals which accounts are broken
// down by counterparty, which is little, but the trail costs one row.
func (h *Handler) bukuPembantuPilihan(w http.ResponseWriter, r *http.Request) {
	var out SubsidiaryAccounts
	if err := h.reader.Get(r.Context(), "/api/v1/laporan/buku-pembantu/pilihan", nil, &out); err != nil {
		h.failed(w, "buku-pembantu-pilihan", err)
		return
	}
	if h.record(w, r, PermBukuPembantuRead, "buku-pembantu:pilihan",
		map[string]string{"report": "buku-pembantu-pilihan"}) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// TagihanAccount is the account an invoice is posted against.
type TagihanAccount struct {
	ID   int    `json:"id"`
	Code string `json:"kode"`
	Name string `json:"nama"`
}

// TagihanRow is one invoice, receivable or payable. One shape for both, because the two tables are twins:
// the same columns but for the counterparty's name and `penjamin`, which only receivables carry. Payables
// send those as null rather than omitting them, so a reader needs no second branch.
//
// ApprovalStatus is the ONLY part of the approval trail that crosses this boundary. Who approved, who
// submitted, why something was rejected — none of that leaves the accounting application. The state does,
// because it decides what the row means: an approved row already sits in the general ledger, a draft does not.
//
// InvoiceDate is null for invoices the finance worksheet records without a usable date — 133 of them, and
// their age is not guessed (accounting decision D74). PaidDate is null for almost every settlement since
// early 2026, because that column stopped being filled with dates and holds sentences instead.
type TagihanRow struct {
	ID             int             `json:"id"`
	InvoiceNo      string          `json:"nomor_faktur"`
	Party          string          `json:"pihak"`
	Payer          *string         `json:"penjamin"`
	Kind           *string         `json:"jenis"`
	Account        *TagihanAccount `json:"akun"`
	InvoiceDate    *string         `json:"tanggal_faktur"`
	DueDate        *string         `json:"jatuh_tempo"`
	PaidDate       *string         `json:"tanggal_bayar"`
	Amount         json.Number     `json:"nilai"`
	Paid           json.Number     `json:"dibayar"`
	Outstanding    json.Number     `json:"sisa"`
	Status         string          `json:"status"`
	ApprovalStatus string          `json:"status_persetujuan"`
	Note           *string         `json:"catatan"`
}

// TagihanTotals covers the WHOLE filtered set, not the page on screen.
//
// Outstanding and Overpaid are apart, never netted. One party overpaying does not reduce another party's
// arrears (accounting decision D78), and the net alone hides that money belonging to someone else is being
// held — Rp 53 juta in the July 2026 worksheet. Overpaid is negative, as it comes.
type TagihanTotals struct {
	Count       int         `json:"jumlah"`
	Page        int         `json:"halaman"`
	PerPage     int         `json:"per_halaman"`
	TotalAmount json.Number `json:"total_nilai"`
	TotalPaid   json.Number `json:"total_dibayar"`
	Outstanding json.Number `json:"total_sisa"`
	Overpaid    json.Number `json:"total_kelebihan_bayar"`
}

// Receivables is GET /api/v1/piutang: one page of the receivables register.
//
// Coverage is the SAME block the ageing report carries, not a second one, and it is not decoration. Every one
// of the 1.198 invoices points at 1.150 Piutang Lain-Lain while the real patient receivables stand in
// 1.141-1.144, so the detail comes to 3,4x its parent account — Rp 2.949.113.215 against Rp 877.498.091
// (finding of 17 December 2026). Without the comparison beside it, this register tells a reader that the
// hospital's entire receivables are "other receivables" worth Rp 2,9 miliar. Both halves of that are wrong
// and both look like facts.
//
// It travels every time, including once the two agree, so that "agrees" can be told apart from "not checked".
// Null when the accounts are missing or their normal sides are mixed: no figure is better than an unlawful sum.
type Receivables struct {
	TagihanTotals
	Coverage *AgeingCoverage `json:"cakupan"`
	Rows     []TagihanRow    `json:"baris"`
}

// Payables is GET /api/v1/hutang. Its coverage answers a different question from the receivable one — not why
// two figures differ but what the payable accounts hold at all — which is why the shape differs too.
type Payables struct {
	TagihanTotals
	Coverage *AgeingPayableCoverage `json:"cakupan"`
	Rows     []TagihanRow           `json:"baris"`
}

// tagihanQuery validates the paging and filters both registers share, and returns what to send upstream.
func tagihanQuery(q url.Values) (url.Values, bool) {
	if s := q.Get("status"); s != "" && s != "unpaid" && s != "partial" && s != "paid" {
		return nil, false
	}

	// Refused rather than clamped, as everywhere else here: a request for 5.000 rows that quietly returns 100
	// has answered a question nobody asked.
	page, okPage := intParam(q.Get("halaman"), 1, 1, 1_000_000)
	perPage, okPer := intParam(q.Get("per_halaman"), 25, 1, 100)
	if !okPage || !okPer {
		return nil, false
	}

	up := url.Values{
		"halaman":     {strconv.Itoa(page)},
		"per_halaman": {strconv.Itoa(perPage)},
	}
	for _, key := range []string{"status", "account_id", "q"} {
		if v := q.Get(key); v != "" {
			up.Set(key, v)
		}
	}

	return up, true
}

// tagihanDetail records what was read and under which filter, never WHICH invoices: no counterparty names,
// and no q — the search text is free input and the trail is not the place to keep a copy of it.
func tagihanDetail(report string, q, up url.Values, rows, matched int) map[string]string {
	detail := map[string]string{
		"report":  report,
		"page":    up.Get("halaman"),
		"rows":    strconv.Itoa(rows),
		"matched": strconv.Itoa(matched),
	}
	if v := q.Get("status"); v != "" {
		detail["status"] = v
	}
	if v := q.Get("account_id"); v != "" {
		detail["account_id"] = v
	}
	if q.Get("q") != "" {
		detail["searched"] = "true"
	}

	return detail
}

func (h *Handler) piutang(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	up, ok := tagihanQuery(q)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"status must be unpaid, partial or paid; halaman 1 or more; per_halaman between 1 and 100.")
		return
	}

	var out Receivables
	if err := h.reader.Get(r.Context(), "/api/v1/piutang", up, &out); err != nil {
		h.failed(w, "piutang", err)
		return
	}

	if h.record(w, r, PermPiutangRead, "piutang",
		tagihanDetail("piutang", q, up, len(out.Rows), out.Count)) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) hutang(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	up, ok := tagihanQuery(q)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"status must be unpaid, partial or paid; halaman 1 or more; per_halaman between 1 and 100.")
		return
	}

	var out Payables
	if err := h.reader.Get(r.Context(), "/api/v1/hutang", up, &out); err != nil {
		h.failed(w, "hutang", err)
		return
	}

	if h.record(w, r, PermHutangRead, "hutang",
		tagihanDetail("hutang", q, up, len(out.Rows), out.Count)) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// PayerMapping is one payer (penjamin) and the REVENUE accounts its billing is recognised in — 4.101, 4.201
// and their neighbours, not the 1.14x receivable accounts. Inpatient and outpatient are mapped apart because
// the hospital earns them apart.
//
// Stated in capitals because this package said "receivable" here until 30 December 2026, and the wrong word
// travelled all the way onto the screen: a user was shown revenue accounts under a heading about receivables,
// beside a note blaming this mapping for where the receivables sit. Payer maps to revenue; DEBTOR maps to
// receivable. They are different questions with different answers.
//
// A null account is not a blank to be filled in silently: it means nobody has decided yet, and DecidedAt says
// whether anyone ever looked. Those two are different states and the screen must not merge them.
type PayerMapping struct {
	Code       string          `json:"kd_pj"`
	Name       string          `json:"nama"`
	Inpatient  *TagihanAccount `json:"akun_ranap"`
	Outpatient *TagihanAccount `json:"akun_ralan"`
	Decided    bool            `json:"sudah_diputuskan"`
	DecidedAt  *string         `json:"diputuskan_pada"`
	Note       *string         `json:"catatan"`
}

// PayerMappings is GET /api/v1/pemetaan/penjamin. Undecided stood at 0 of 37 on 30 December 2026: all of
// them were decided on 17 December. The figure travels anyway, because "none left" and "never measured" must
// not look the same.
type PayerMappings struct {
	Count     int            `json:"jumlah"`
	Undecided int            `json:"belum_diputuskan"`
	Rows      []PayerMapping `json:"baris"`
}

// DebtorMapping is one debtor name and the account its receivables are posted to.
//
// Names are kept verbatim and never merged (accounting decision D71): two spellings are two debtors until
// Keuangan says otherwise. Outstanding is zero for a name whose invoices are all settled — that is not the
// same as never having had any, and the mapping still has to be decided for the next invoice.
type DebtorMapping struct {
	Name        string          `json:"nama"`
	Account     *TagihanAccount `json:"akun"`
	Decided     bool            `json:"sudah_diputuskan"`
	DecidedAt   *string         `json:"diputuskan_pada"`
	Note        *string         `json:"catatan"`
	Outstanding json.Number     `json:"sisa_piutang"`
}

// DebtorMappings is GET /api/v1/pemetaan/debitur, paginated.
//
// Three counts with three jobs. Count follows the filter, because it is what decides the pages. Total and
// Undecided do not, because the question they answer is not "how many are on screen" but "how many are still
// waiting for someone" — and a Total that shrank with the filter would read "2 of 2 undecided", losing the
// only good news the figure carries.
//
// This is the mapping that was genuinely stuck: until 24 December 2026 nobody but super_admin could open the
// screen in the accounting application, so decisions recorded for months as "waiting for Keuangan" were in
// fact waiting for a permission that had never been created.
type DebtorMappings struct {
	Count     int             `json:"jumlah"`
	Total     int             `json:"total"`
	Undecided int             `json:"belum_diputuskan"`
	Page      int             `json:"halaman"`
	PerPage   int             `json:"per_halaman"`
	Rows      []DebtorMapping `json:"baris"`
}

func (h *Handler) pemetaanPenjamin(w http.ResponseWriter, r *http.Request) {
	var out PayerMappings
	if err := h.reader.Get(r.Context(), "/api/v1/pemetaan/penjamin", nil, &out); err != nil {
		h.failed(w, "pemetaan_penjamin", err)
		return
	}

	// Payers are organizations, not people, so their count is safe to record. What is NOT recorded is which
	// ones: a trail that lists payers with no account decided is a working list, and this is not the place.
	detail := map[string]string{
		"report":    "pemetaan_penjamin",
		"rows":      strconv.Itoa(len(out.Rows)),
		"undecided": strconv.Itoa(out.Undecided),
	}
	if h.record(w, r, PermPemetaanPenjaminRead, "pemetaan:penjamin", detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) pemetaanDebitur(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	page, okPage := intParam(q.Get("halaman"), 1, 1, 1_000_000)
	perPage, okPer := intParam(q.Get("per_halaman"), 25, 1, 100)
	undecided := q.Get("belum_diputuskan")
	// A flag with a value this endpoint does not understand is refused rather than read as false: "belum=0"
	// meant as "only the undecided ones" would quietly answer with the whole table instead.
	okFlag := undecided == "" || undecided == "1" || undecided == "true"
	if !okPage || !okPer || !okFlag {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"halaman must be 1 or more, per_halaman between 1 and 100, belum_diputuskan 1 or true.")
		return
	}

	up := url.Values{"halaman": {strconv.Itoa(page)}, "per_halaman": {strconv.Itoa(perPage)}}
	if undecided != "" {
		up.Set("belum_diputuskan", "1")
	}

	var out DebtorMappings
	if err := h.reader.Get(r.Context(), "/api/v1/pemetaan/debitur", up, &out); err != nil {
		h.failed(w, "pemetaan_debitur", err)
		return
	}

	// Every row is a debtor's name and what they still owe. The trail keeps the shape of the request and none
	// of its answer.
	detail := map[string]string{
		"report":    "pemetaan_debitur",
		"page":      strconv.Itoa(page),
		"rows":      strconv.Itoa(len(out.Rows)),
		"matched":   strconv.Itoa(out.Count),
		"undecided": strconv.Itoa(out.Undecided),
	}
	if undecided != "" {
		detail["undecided_only"] = "true"
	}
	if h.record(w, r, PermPemetaanDebiturRead, "pemetaan:debitur", detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// PeriodState is one accounting month and whether anything may still be posted into it.
//
// Not Period, which this package already uses for the month a report covers. The two are a year and a month
// either way, but one says "this report is about March" and the other "March is shut"; naming them alike
// would make the wrong one compile.
//
// Status is the authority here, and it has THREE values, not two: "open", "pending_approval", "locked".
// Locked and Lockedat cannot tell the last two apart — a closing that has only been SUBMITTED already stops
// posting, so Locked is true while LockedAt is still null. The accounting model decides this from locked_by,
// a column that never crosses this boundary because it is a person's name, which is why the decision is sent
// rather than re-derived. Reading Locked alone calls a period that is waiting for approval "closed", and
// reads the null date as missing data when the null IS the signal.
//
// Dates, never names. Who locked a period and who rejected a closing stay in the accounting application, and
// so does the rejection text: it is a free sentence one colleague writes for another, not a field.
//
// ClosingRejected is a flag rather than a reason for the same cause. It says a closing was sent back; what
// was wrong with it is read in the application that holds it.
type PeriodState struct {
	Year               int     `json:"tahun"`
	Month              int     `json:"bulan"`
	Period             string  `json:"periode"`
	Locked             bool    `json:"terkunci"`
	Status             string  `json:"status"`
	LockedAt           *string `json:"dikunci_pada"`
	ClosingSubmittedAt *string `json:"closing_diajukan_pada"`
	ClosingRejected    bool    `json:"closing_ditolak"`
}

// PeriodStates is GET /api/v1/accounting/periode.
//
// A month with no row is NOT an open month. Periods are born when the first journal arrives (accounting
// decision D52), so a gap means no journal was ever posted into that month — which is a different fact from
// "posting is still allowed", and the more alarming of the two for a month that has already passed. Nothing
// here fills the gaps; whoever renders this has to say what a gap means rather than leave it blank.
type PeriodStates struct {
	Count int           `json:"jumlah"`
	Rows  []PeriodState `json:"baris"`
}

func (h *Handler) periode(w http.ResponseWriter, r *http.Request) {
	raw := r.URL.Query().Get("tahun")

	// Refused rather than dropped. Upstream reads an unparsable year as 0 and answers with every period it
	// has; a caller who asked for one year and silently received eleven has been told something false.
	year, ok := intParam(raw, 0, 2000, 2100)
	if raw != "" && !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"tahun must be a year between 2000 and 2100.")
		return
	}

	up := url.Values{}
	detail := map[string]string{"report": "periode"}
	if raw != "" {
		up.Set("tahun", strconv.Itoa(year))
		detail["year"] = strconv.Itoa(year)
	}

	var out PeriodStates
	if err := h.reader.Get(r.Context(), "/api/v1/periode", up, &out); err != nil {
		h.failed(w, "periode", err)
		return
	}

	detail["rows"] = strconv.Itoa(len(out.Rows))
	if h.record(w, r, PermPeriodeRead, "periode", detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// ChartAccount is one account in the chart of accounts, as the accounting application's own Daftar Akun screen
// shows it.
//
// Saldo is that application's accounts.current_balance: the all-time balance ON THE ACCOUNT'S NORMAL SIDE, not a
// signed value and not a period figure. Two things follow, and both matter more than they look:
//
//   - Summing it across accounts whose normal sides differ is not lawful. Accumulated depreciation would ADD to
//     total assets. This list does not add anything up, and must not start.
//   - It is not a position-report figure. The balance sheet and trial balance read those through a different path
//     in that application (its decision D37), and the two answer different questions: this one answers "what is
//     this account's balance now", not "where did it stand at the end of last month".
type ChartAccount struct {
	ID             int         `json:"id"`
	Code           string      `json:"kode"`
	Name           string      `json:"nama"`
	Type           string      `json:"tipe"`
	NormalSide     *string     `json:"saldo_normal"`
	Depth          int         `json:"depth"`
	ParentID       *int        `json:"parent_id"`
	IsHeader       bool        `json:"is_header"`
	Active         bool        `json:"aktif"`
	ApprovalStatus string      `json:"status_approval"`
	Balance        json.Number `json:"saldo"`
}

// ChartOfAccounts is GET /api/v1/akun upstream: master data, not a report — no period, nothing computed from
// journals.
type ChartOfAccounts struct {
	Count    int            `json:"jumlah"`
	Accounts []ChartAccount `json:"akun"`
}

// akun serves the chart of accounts for the Daftar Akun window.
//
// Read-only, like everything here. Creating and changing accounts goes through approval_status and
// pending_changes in the accounting application, and that flow lives in its own screens (ADR-SVC-014 Decision 3).
//
// Not a period report, so it does not go through report(): there is no year or month to bound, and passing one
// would invent a parameter the upstream ignores.
func (h *Handler) akun(w http.ResponseWriter, r *http.Request) {
	var out ChartOfAccounts
	if err := h.reader.Get(r.Context(), "/api/v1/akun", nil, &out); err != nil {
		h.failed(w, "akun", err)
		return
	}

	// How many accounts were read, never which ones: the trail records that someone opened the chart, not what
	// it said.
	detail := map[string]string{"report": "akun", "rows": strconv.Itoa(len(out.Accounts))}
	if h.record(w, r, PermAkunRead, "chart", detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// BillingPayer names the guarantor on a nota. Code and Name are nullable upstream: a nota imported before the
// payer table was complete carries neither.
//
// BPJS arrives as a decision, not as a code to interpret. The rule is trivial upstream — kd_pj 'BPJ' — but it
// belongs to the accounting application, whose constant for it already exists in two places there; a third
// copy here would make that worse. Nothing in this module should compare the payer code itself.
//
// Without it, an empty claim cell means two different things at once: "not one claim has come back" for a
// BPJS nota, and "there will never be a claim" for a patient who paid their own bill. A reader cannot tell
// them apart, and anyone counting outstanding claims off that screen gets a number far too large.
type BillingPayer struct {
	Code *string `json:"kode"`
	Name *string `json:"nama"`
	BPJS bool    `json:"bpjs"`
}

// BillingNota is one billing nota in the register.
//
// This is the first resource in this module that is not a financial aggregate. Every row names an encounter
// (no_rawat), so the register is patient-adjacent in a way the eight reports are not: a report says what the
// hospital earned, this says which visit was billed. It is treated accordingly — its own permission, and an
// audit trail that records how many rows were read and under which filter but never an encounter number and
// never the search text (ADR-SVC-014 Decision 13).
//
// Money is sen as int64, not json.Number. The reports upstream send decimal rupiah as strings and json.Number
// keeps those digits exactly; here the stored form is already an integer number of sen, so int64 is exact by
// construction and needs no care at all. int64 rather than int because the field is money and a 32-bit int
// would cap at about Rp 21 juta.
//
// ClaimSen and PaidSen nil mean NOT ONE CLAIM HAS COME BACK — not zero. 19.9% of 2026 BPJS notas are in that
// state, and printing zero tells the reader BPJS paid nothing when the claim is simply still running. Whatever
// renders this must print a dash.
//
// TariffSen is the hospital's TARIFF, which is neither revenue nor claim. For BPJS patients it measured 1.55x
// the claim value the ledger recognises over Jan-Nov 2026 (Rp 56,08 M against Rp 36,24 M). The gap is hospital
// tariff against INA-CBG package — it is not a shortfall and must never be labelled one.
type BillingNota struct {
	ID          int          `json:"id"`
	Period      string       `json:"periode"`
	EncounterNo string       `json:"no_rawat"`
	NotaNo      *string      `json:"no_nota"`
	NotaDate    *string      `json:"tgl_nota"`
	Payer       BillingPayer `json:"penjamin"`
	Kind        *string      `json:"jenis"`
	TariffSen   int64        `json:"tarif_sen"`
	ClaimSen    *int64       `json:"klaim_sen"`
	PaidSen     *int64       `json:"bayar_sen"`
	SEPCount    int          `json:"sep_jumlah"`
	GuardPassed bool         `json:"penjaga_lolos"`
	Findings    []string     `json:"temuan"`
}

// BillingList is one page of the register.
//
// Count and TotalTariffSen both cover the WHOLE filtered set, not the page on screen. TotalTariffSen is nil
// whenever rejected notas are included: a duplicate-printed nota carries its tariff twice because the source
// rows are genuinely doubled (November 2026: 10 notas, Rp 117.755.172), so a total over an unfiltered set
// overstates by an amount that is invisible anywhere else. No number belongs there, and the screen prints a
// dash.
type BillingList struct {
	Count          int           `json:"jumlah"`
	Page           int           `json:"halaman"`
	PerPage        int           `json:"per_halaman"`
	TotalTariffSen *int64        `json:"total_tarif_sen"`
	Rows           []BillingNota `json:"baris"`
}

// BillingPayerOption is one choice in the payer filter.
type BillingPayerOption struct {
	Code string `json:"kode"`
	Name string `json:"nama"`
}

// BillingFilters are the values the filters can actually take, read once when the window opens. Separate from
// the list because both halves are distinct scans over 59 thousand rows and the screen needs them once, not on
// every page turn.
type BillingFilters struct {
	Periods []string             `json:"periode"`
	Payers  []BillingPayerOption `json:"penjamin"`
}

// billing serves one page of the billing register.
//
// The only paged route in this module, and paged because it has to be: 59 thousand notas. Every other resource
// here returns whole because it fits.
//
// Not a period report, so it does not go through report(): the period here is a filter the caller may leave
// off, not a bound the resource requires.
func (h *Handler) billing(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	guard := q.Get("lolos")
	if guard == "" {
		guard = "lolos"
	}
	if guard != "lolos" && guard != "ditolak" && guard != "semua" {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"lolos must be lolos, ditolak or semua.")
		return
	}

	// Out-of-range paging is refused here rather than clamped. The accounting application clamps, which is the
	// right thing for a screen but the wrong thing for an API: a request for 5.000 rows that quietly returns
	// 100 has answered a question nobody asked.
	page, okPage := intParam(q.Get("halaman"), 1, 1, 1_000_000)
	perPage, okPer := intParam(q.Get("per_halaman"), 25, 1, 100)
	if !okPage || !okPer {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request",
			"halaman must be 1 or more and per_halaman between 1 and 100.")
		return
	}

	up := url.Values{
		"lolos":       {guard},
		"halaman":     {strconv.Itoa(page)},
		"per_halaman": {strconv.Itoa(perPage)},
	}
	for _, key := range []string{"periode", "kd_pj", "jenis", "q"} {
		if v := q.Get(key); v != "" {
			up.Set(key, v)
		}
	}

	var out BillingList
	if err := h.reader.Get(r.Context(), "/api/v1/billing", up, &out); err != nil {
		h.failed(w, "billing", err)
		return
	}

	// What was read and under which filter, never WHICH notas: no encounter numbers, and no q — the search text
	// is free input and the trail is not the place to keep a copy of it.
	detail := map[string]string{
		"report":  "billing",
		"lolos":   guard,
		"page":    strconv.Itoa(page),
		"rows":    strconv.Itoa(len(out.Rows)),
		"matched": strconv.Itoa(out.Count),
	}
	period := q.Get("periode")
	if period != "" {
		detail["periode"] = period
	}
	if v := q.Get("kd_pj"); v != "" {
		detail["kd_pj"] = v
	}
	if q.Get("q") != "" {
		detail["searched"] = "true"
	}

	resource := "billing:" + period
	if period == "" {
		resource = "billing:semua"
	}
	if h.record(w, r, PermBillingRead, resource, detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// billingPilihan serves the filter choices. Audited like the list: it reveals which periods and which payers
// exist, which is little, but "little" is not "nothing" and the trail costs one row.
func (h *Handler) billingPilihan(w http.ResponseWriter, r *http.Request) {
	var out BillingFilters
	if err := h.reader.Get(r.Context(), "/api/v1/billing/pilihan", nil, &out); err != nil {
		h.failed(w, "billing-pilihan", err)
		return
	}

	detail := map[string]string{
		"report":   "billing-pilihan",
		"periods":  strconv.Itoa(len(out.Periods)),
		"payers":   strconv.Itoa(len(out.Payers)),
		"rows":     "0",
		"contains": "filter choices only",
	}
	if h.record(w, r, PermBillingRead, "billing:pilihan", detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// intParam reads an optional bounded integer. Absent means the default; present and out of range is an error,
// not a silent correction.
func intParam(raw string, def, lo, hi int) (int, bool) {
	if raw == "" {
		return def, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < lo || n > hi {
		return 0, false
	}
	return n, true
}

// BandingSummary is the year in six figures.
//
// TariffOtherSen and RevenueOtherSen come from SUBTRACTION — everything minus the three BPJS accounts — until
// the kd_pj mapping is settled with Keuangan, and the ledger side of it holds accounts with no counterpart in
// billing at all (over-the-counter medicine, mortuary, referrals, oxygen). OtherBySubtraction says so, and a
// client must not present those two beside the BPJS figures as if they stood on equally firm ground.
type BandingSummary struct {
	TariffAllSen       int64    `json:"tarif_semua_sen"`
	RevenueAllSen      int64    `json:"pendapatan_semua_sen"`
	TariffBPJSSen      int64    `json:"tarif_bpjs_sen"`
	RevenueBPJSSen     int64    `json:"pendapatan_bpjs_sen"`
	TariffOtherSen     int64    `json:"tarif_lain_sen"`
	RevenueOtherSen    int64    `json:"pendapatan_lain_sen"`
	OtherBySubtraction bool     `json:"lain_dari_pengurangan"`
	MedianRatioBPJS    *float64 `json:"median_rasio_bpjs"`
}

// BandingMonth is one month of tariff beside recognised revenue.
//
// Ratio is nil when revenue is zero: a division that cannot be done, not a ratio of zero. A month empty on
// BOTH sides is absent from the list entirely — a month that has not happened yet is not a finding — so a nil
// ratio here means there was tariff without revenue, which is exactly what has to be visible.
type BandingMonth struct {
	Period     string   `json:"periode"`
	Year       int      `json:"tahun"`
	Month      int      `json:"bulan"`
	Notas      int      `json:"nota"`
	TariffSen  int64    `json:"tarif_sen"`
	RevenueSen int64    `json:"pendapatan_sen"`
	DiffSen    int64    `json:"selisih_tarif_pendapatan_sen"`
	Ratio      *float64 `json:"rasio"`
}

// BandingClaimMonth is the BPJS claim side of a month. ClaimSen and PaidSen nil mean not one claim has come
// back that month — not zero. November 2026 shows it plainly: 4.203 notas, 22 returned.
type BandingClaimMonth struct {
	Period        string `json:"periode"`
	ClaimSen      *int64 `json:"klaim_sen"`
	PaidSen       *int64 `json:"bayar_sen"`
	Returned      int    `json:"kembali"`
	Notas         int    `json:"nota"`
	NotasReturned int    `json:"nota_kembali"`
	Outstanding   int    `json:"belum"`
}

// BandingAccount is one revenue account's tariff beside its recognised revenue.
//
// DiffSen and Ratio are nil when the account has no counterpart in billing at all — the revenue was born from
// a transaction that never produced a nota, such as someone buying medicine without becoming a patient.
// Mapped false marks them. A zero there would claim the tariff was measured and found to be nothing.
type BandingAccount struct {
	Code       string   `json:"kode"`
	Name       string   `json:"nama"`
	TariffSen  int64    `json:"tarif_sen"`
	RevenueSen int64    `json:"pendapatan_sen"`
	DiffSen    *int64   `json:"selisih_tarif_pendapatan_sen"`
	Ratio      *float64 `json:"rasio"`
	Mapped     bool     `json:"terpetakan"`
}

// BandingUnmapped is a payer code the mapping does not reach yet.
type BandingUnmapped struct {
	PayerCode string  `json:"kd_pj"`
	PayerName *string `json:"nama_penjamin"`
	TariffSen int64   `json:"tarif_sen"`
}

// BandingByAccount breaks the non-BPJS side down per account through the kd_pj mapping.
//
// TariffBySubtractionSen and TariffBySumSen are two roads to the same number, and Agrees says whether they
// met. Agrees false does not mean a figure is wrong; it means the mapping does not reach everything yet, so
// the total cannot be asked where it came from.
type BandingByAccount struct {
	Rows                   []BandingAccount  `json:"baris"`
	UnmappedSen            int64             `json:"belum_terpetakan_sen"`
	Unmapped               []BandingUnmapped `json:"belum_terpetakan"`
	NoStatusSen            int64             `json:"tanpa_status_sen"`
	TariffBySubtractionSen int64             `json:"tarif_pengurangan_sen"`
	TariffBySumSen         int64             `json:"tarif_penjumlahan_sen"`
	Agrees                 bool              `json:"cocok"`
}

// BandingRejectedKind is one reason the import guard refused notas.
type BandingRejectedKind struct {
	Kind      string `json:"jenis"`
	Notas     int    `json:"nota"`
	TariffSen int64  `json:"tarif_sen"`
}

// BandingRejected is what was left out of the tariff side, and why.
//
// The breakdown by reason is not decoration. On nota_tercetak_ganda the source rows are genuinely doubled, so
// the stored tariff is a figure that is ALREADY inflated — quoting the total alone overstates what is missing
// by about twice. Any client showing TariffSen must show ByKind with it.
type BandingRejected struct {
	Notas     int                   `json:"nota"`
	TariffSen int64                 `json:"tarif_sen"`
	ByKind    []BandingRejectedKind `json:"per_jenis"`
}

// BandingBilling puts the hospital's TARIFF beside the revenue the ledger recognises, for a whole year.
//
// THE MOST MISREADABLE NUMBERS IN THIS MODULE. The year's difference sits around Rp 17 billion, and anyone
// seeing that without context reads it as money lost. It is not: tariff is the hospital's price, revenue is
// what the ledger recognises, and for BPJS patients that is the INA-CBG package value, which is lower by
// design. Note and ReferenceRatio come from upstream carrying exactly that, and they are passed through
// rather than dropped — the HMS window renders its own localised text, but hms_services is not only read by
// the HMS window.
//
// A YEAR, not a month, and that is the point of the report: what it looks for is whether the ratio is STABLE
// month to month. A single month cannot answer that — 1,46 means nothing until the other eleven are known.
//
// Money is sen as int64, as in the billing register. Ratios stay float64: they are genuinely fractions, not
// money, and nothing is added up from them.
type BandingBilling struct {
	Year           int     `json:"tahun"`
	YearsAvailable []int   `json:"tahun_tersedia"`
	Note           string  `json:"catatan"`
	ReferenceRatio float64 `json:"rasio_acuan"`

	// Where ReferenceRatio was measured. Carried because a benchmark without provenance cannot be judged:
	// for 2026 it was measured from the very data on screen, so the figure always matches itself and says
	// nothing. A client must show this beside it rather than present the ratio as an outside comparison.
	ReferenceRatioPeriod string              `json:"rasio_acuan_periode"`
	Summary              BandingSummary      `json:"ringkas"`
	All                  []BandingMonth      `json:"semua"`
	BPJS                 []BandingMonth      `json:"bpjs"`
	Claims               []BandingClaimMonth `json:"klaim"`
	ByAccount            BandingByAccount    `json:"per_akun"`
	Rejected             BandingRejected     `json:"ditolak"`
}

// bandingBilling serves the tariff-against-revenue comparison for one year.
//
// Its own permission, implied by none of the report permissions and implying none of them. This resource
// places two different sources side by side and its difference is the easiest figure in the module to
// misread, so whoever may read the balance sheet does not get it by virtue of that.
//
// Not through report(): the period here is a year, and report() bounds a month.
func (h *Handler) bandingBilling(w http.ResponseWriter, r *http.Request) {
	year, ok := intParam(r.URL.Query().Get("tahun"), h.now().Year(), 2000, 2100)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request", "tahun must be between 2000 and 2100.")
		return
	}

	var out BandingBilling
	if err := h.reader.Get(r.Context(), "/api/v1/laporan/banding-billing",
		url.Values{"year": {strconv.Itoa(year)}}, &out); err != nil {
		h.failed(w, "banding-billing", err)
		return
	}

	detail := map[string]string{
		"report": "banding-billing",
		"tahun":  strconv.Itoa(year),
		"rows":   strconv.Itoa(len(out.All)),
	}
	if h.record(w, r, PermBandingRead, "banding-billing:"+strconv.Itoa(year), detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// aging has no period: it is a position as of a date, not a month's activity.
func (h *Handler) aging(w http.ResponseWriter, r *http.Request) {
	kind := r.URL.Query().Get("type")
	if kind == "" {
		kind = "receivable"
	}
	if kind != "receivable" && kind != "payable" {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request", "type must be receivable or payable.")
		return
	}

	q := url.Values{"type": {kind}}
	if d := r.URL.Query().Get("as_of_date"); d != "" {
		q.Set("as_of_date", d)
	}

	var out Ageing
	if err := h.reader.Get(r.Context(), "/api/v1/laporan/aging", q, &out); err != nil {
		h.failed(w, "aging", err)
		return
	}

	detail := map[string]string{"report": "aging", "type": kind, "rows": strconv.Itoa(len(out.Rows))}
	if h.record(w, r, PermAgingRead, kind+":"+out.AsOfDate, detail) {
		httpx.WriteJSON(w, http.StatusOK, out)
	}
}

// report is the shared path for the five period reports: read and bound the period, call upstream, audit, and let
// the caller write the body. It returns false when it has already answered.
//
// Shared rather than repeated six times because the audit is the part that must not be forgotten, and a helper
// that writes the body for you is a helper someone will bypass "just this once".
func (h *Handler) report(w http.ResponseWriter, r *http.Request, path, report, action string, out any, extra url.Values) bool {
	year, month, ok := period(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_request", "year 2000-2100 and month 1-12 are required.")
		return false
	}

	q := url.Values{"year": {strconv.Itoa(year)}, "month": {strconv.Itoa(month)}}
	for k, vs := range extra {
		for _, v := range vs {
			q.Add(k, v)
		}
	}

	if err := h.reader.Get(r.Context(), path, q, out); err != nil {
		h.failed(w, report, err)
		return false
	}

	// Detail names the report and the period, never a figure or an account name: the trail records that someone
	// read it, not what it said.
	detail := map[string]string{"report": report}
	if id := extra.Get("account_id"); id != "" {
		detail["account_id"] = id
	}
	return h.record(w, r, action, strconv.Itoa(year)+"-"+strconv.Itoa(month), detail)
}

// period reads and bounds year and month. Out-of-range values are refused here rather than passed on: month 13
// produces an empty report that looks perfectly valid.
func period(r *http.Request) (int, int, bool) {
	q := r.URL.Query()
	year, err1 := strconv.Atoi(q.Get("year"))
	month, err2 := strconv.Atoi(q.Get("month"))
	if err1 != nil || err2 != nil || year < 2000 || year > 2100 || month < 1 || month > 12 {
		return 0, 0, false
	}
	return year, month, true
}

// failed answers one status for every upstream problem and keeps the reason in the log.
//
// The accounting application's error bodies can carry its hosts, its SQL and its own stack traces; none of that
// belongs in a browser. A refused token is logged louder than an outage because it does not fix itself: someone
// has to rotate it or re-grant the permission.
func (h *Handler) failed(w http.ResponseWriter, report string, err error) {
	switch {
	case errors.Is(err, integ.ErrUnauthenticated):
		h.logger.Error("accounting rejected the service token; it has to be reissued", "report", report)
	case errors.Is(err, integ.ErrForbidden):
		// Naming the report is the whole point: it says which permission the service account is missing, and
		// `accounting:periksa-kesehatan --akun=` on the other side will name it exactly.
		h.logger.Error("accounting accepted the token and refused the permission; grant it to the service account",
			"report", report)
	case errors.Is(err, integ.ErrNotFound):
		h.logger.Error("accounting endpoint not found; version mismatch?", "report", report)
	default:
		h.logger.Error("accounting read failed", "report", report, "err", err)
	}
	unavailable(w)
}

// record writes the audit event; false = not written, the caller has answered 503 (fail closed).
func (h *Handler) record(w http.ResponseWriter, r *http.Request, action, resourceID string, detail map[string]string) bool {
	p, _ := iam.PrincipalFrom(r.Context())
	ri := h.iam.RequestInfo(r)
	err := h.audit.WriteAudit(r.Context(), audit.Event{
		OccurredAt: h.now(), Category: audit.CategoryDataAccess, Action: action, Outcome: audit.OutcomeSuccess,
		ActorType: audit.ActorUser, ActorID: p.UserID, OrganizationID: p.OrganizationID, FacilityID: p.FacilityID,
		ResourceType: "AccountingReport", ResourceID: resourceID, Channel: ri.ClientType, RequestID: ri.RequestID,
		ClientAddr: ri.ClientAddr, Detail: detail,
	})
	if err != nil {
		h.logger.Error("audit write failed; data withheld", "action", action, "err", err)
		unavailable(w)
		return false
	}
	return true
}

func unavailable(w http.ResponseWriter) {
	httpx.WriteError(w, http.StatusServiceUnavailable, "service_unavailable", "Temporarily unavailable.")
}
