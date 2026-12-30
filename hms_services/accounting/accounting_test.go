package accounting

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	integ "hms/services/integrations/accounting"
	"hms/services/platform/audit"
	"hms/services/platform/iam"
)

// fakeReader stands in for the HTTP client. body is written into out; err is returned instead when set.
type fakeReader struct {
	err    error
	body   string
	gotQ   url.Values
	gotPth string
}

func (r *fakeReader) Get(_ context.Context, path string, q url.Values, out any) error {
	r.gotPth, r.gotQ = path, q
	if r.err != nil {
		return r.err
	}
	return json.Unmarshal([]byte(r.body), out)
}

type fakeAudit struct {
	fail   bool
	events []audit.Event
}

func (a *fakeAudit) WriteAudit(_ context.Context, ev audit.Event) error {
	if a.fail {
		return errors.New("audit down")
	}
	a.events = append(a.events, ev)
	return nil
}

func newHandler() (*Handler, *fakeReader, *fakeAudit) {
	u, _ := url.Parse("https://hms.test.invalid")
	rd, au := &fakeReader{}, &fakeAudit{}
	return NewHandler(rd, au, iam.NewHandler(nil, iam.HTTPOptions{PublicOrigin: u}),
		slog.New(slog.NewTextHandler(io.Discard, nil))), rd, au
}

func call(fn http.HandlerFunc, target string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, target, nil)
	req = req.WithContext(iam.WithPrincipal(req.Context(),
		iam.Principal{UserID: "user-1", OrganizationID: "org-1", FacilityID: "fac-1"}))
	w := httptest.NewRecorder()
	fn(w, req)
	return w
}

const neracaBody = `{
  "periode": {"tahun": 2026, "bulan": 11},
  "aset": {"baris": [{"kode":"1.110","nama":"Kas Bendahara","tipe":"asset","saldo_normal":"debit","depth":2,"is_header":false,"nilai":-14257592}], "total": 146077986967.78},
  "kewajiban": {"baris": [], "total": 0},
  "ekuitas": {"baris": [], "total": 0},
  "laba_tahun_lalu": 0,
  "laba_rugi_berjalan": 76750000,
  "total_kewajiban_ekuitas": 146077986967.78,
  "selisih": 0
}`

func TestNeracaReadsAndAudits(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = neracaBody

	w := call(h.neraca, "/api/v1/accounting/neraca?year=2026&month=11")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	if rd.gotPth != "/api/v1/laporan/neraca" || rd.gotQ.Get("year") != "2026" || rd.gotQ.Get("month") != "11" {
		t.Errorf("upstream call: %s %v", rd.gotPth, rd.gotQ)
	}

	// The period is in the resource id and the row count in the detail, but no figure and no account name:
	// the trail records that someone read the balance sheet, not what it said.
	if len(au.events) != 1 {
		t.Fatalf("audit events: %d", len(au.events))
	}
	ev := au.events[0]
	if ev.Action != "accounting.neraca.read" || ev.ResourceID != "2026-11" || ev.Detail["lines"] != "1" {
		t.Errorf("audit: %+v", ev)
	}
	for _, v := range ev.Detail {
		if strings.Contains(v, "Kas Bendahara") || strings.Contains(v, "14257592") {
			t.Errorf("audit detail carries report content: %+v", ev.Detail)
		}
	}

	// Contra accounts arrive negative and the sign is passed through: a reader needs it to add the column up.
	var out BalanceSheet
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if out.Assets.Lines[0].Amount.String() != "-14257592" || out.Assets.Total.String() != "146077986967.78" {
		t.Errorf("digits changed: %s / %s", out.Assets.Lines[0].Amount, out.Assets.Total)
	}
}

func TestPeriodIsBounded(t *testing.T) {
	// Month 13 produces an empty report that looks perfectly valid, so it is refused here rather than passed on.
	h, rd, _ := newHandler()
	rd.body = neracaBody

	for _, target := range []string{
		"/x?year=2026&month=13",
		"/x?year=2026&month=0",
		"/x?year=1999&month=1",
		"/x?year=2101&month=1",
		"/x?month=11",
		"/x?year=2026",
		"/x?year=dua&month=11",
	} {
		if w := call(h.neraca, target); w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d", target, w.Code)
		}
	}
}

func TestUpstreamFailureIsOpaque(t *testing.T) {
	for _, upstream := range []error{integ.ErrUpstream, integ.ErrUnauthenticated, integ.ErrForbidden, integ.ErrNotFound} {
		h, rd, au := newHandler()
		rd.err = upstream

		w := call(h.neraca, "/x?year=2026&month=11")
		if w.Code != http.StatusServiceUnavailable {
			t.Errorf("%v: status %d", upstream, w.Code)
		}

		// One status for every upstream problem, and nothing of the upstream reason in the body: a refused
		// token and an outage are different jobs for whoever reads the log, not different answers to the browser.
		if strings.Contains(w.Body.String(), "token") || strings.Contains(w.Body.String(), "not found") {
			t.Errorf("%v: leaked into %s", upstream, w.Body)
		}

		// Nothing was read, so nothing is recorded.
		if len(au.events) != 0 {
			t.Errorf("%v: audited a read that did not happen", upstream)
		}
	}
}

func TestFailsClosedWhenAuditFails(t *testing.T) {
	// The whole point of auditing a financial read: if the trail cannot be written, the data is withheld.
	h, rd, au := newHandler()
	rd.body, au.fail = neracaBody, true

	w := call(h.neraca, "/x?year=2026&month=11")
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d", w.Code)
	}
	if strings.Contains(w.Body.String(), "Kas Bendahara") || strings.Contains(w.Body.String(), "146077986967") {
		t.Errorf("data returned without an audit trail: %s", w.Body)
	}
}

func TestAllRoutesAreRegistered(t *testing.T) {
	// This proves the routes exist, not that each carries the right permission: RequirePermission calls
	// svc.Authorize, which needs a database. The permission check belongs to the PostgreSQL integration tests
	// (ADR-SVC-014, still open).
	h, _, _ := newHandler()
	mux := http.NewServeMux()
	h.Register(mux)

	for _, path := range []string{
		"/api/v1/accounting/neraca",
		"/api/v1/accounting/laba-rugi",
		"/api/v1/accounting/neraca-saldo",
		"/api/v1/accounting/neraca-lajur",
		"/api/v1/accounting/cash-flow",
		"/api/v1/accounting/buku-besar",
		"/api/v1/accounting/buku-besar/akun",
		"/api/v1/accounting/aging",
		"/api/v1/accounting/akun",
	} {
		if _, pattern := mux.Handler(httptest.NewRequest(http.MethodGet, path, nil)); pattern == "" {
			t.Errorf("%s: not registered", path)
		}
	}

	// Without this the loop above would pass on a mux with no routes at all: mux.Handler answers every path,
	// falling back to its own 404 handler.
	if _, pattern := mux.Handler(httptest.NewRequest(http.MethodGet, "/api/v1/accounting/tidak-ada", nil)); pattern != "" {
		t.Errorf("unregistered path matched %q — the loop above proves nothing", pattern)
	}
}

func TestBukuBesarRequiresAccount(t *testing.T) {
	// October 2026 without an account is 5.225 rows across 156 accounts. The accounting application's own PDF
	// route already refuses "all accounts"; an API looser than the UI only moves the failure out of sight.
	h, rd, au := newHandler()
	rd.body = `{"periode":{"tahun":2026,"bulan":11},"akun":[]}`

	for _, target := range []string{
		"/x?year=2026&month=11",
		"/x?year=2026&month=11&account_id=0",
		"/x?year=2026&month=11&account_id=-1",
		"/x?year=2026&month=11&account_id=abc",
	} {
		w := call(h.bukuBesar, target)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d", target, w.Code)
		}
	}

	// Nothing was read, so nothing was recorded and upstream was never called.
	if len(au.events) != 0 || rd.gotPth != "" {
		t.Errorf("refused request still called upstream or audited")
	}

	w := call(h.bukuBesar, "/x?year=2026&month=11&account_id=3")
	if w.Code != http.StatusOK {
		t.Fatalf("with account: status %d", w.Code)
	}
	if rd.gotQ.Get("account_id") != "3" {
		t.Errorf("account_id not forwarded: %v", rd.gotQ)
	}
	if au.events[0].Detail["account_id"] != "3" {
		t.Errorf("account_id not audited: %+v", au.events[0].Detail)
	}
}

// A mixed-direction subtotal has no lawful figure, so the accounting application sends null for its balances
// rather than zero. This package must hand that null onward untouched.
//
// Decoding alone proves nothing here, which is why this test marshals as well: JSON null decoded into a
// json.Number is a no-op that leaves "", and "" marshals back out as 0. The reader would accept the response,
// every field would be present, nothing would error — and the API would answer "the balance is nothing" where
// the books say "there is no answer". A screen of our own happens to ignore the figure on these rows, so the
// lie was invisible from inside HMS; it would not have been from any other reader of the API.
func TestMixedSubtotalBalancesStayNullThroughTheHandler(t *testing.T) {
	const row = `{"account_id":7,"code":"7.000","name":"Pendapatan & Biaya Lain-Lain","type":"revenue",
	  "normal_side":null,"is_header":true,"depth":1,"parent_id":null,
	  "opening_balance":null,"debit_amount":1200.5,"credit_amount":900,"closing_balance":null,
	  "subtotal_turunan":true,"subtotal_campuran":true}`

	dec := json.NewDecoder(strings.NewReader(row))
	dec.DisallowUnknownFields()
	var in TrialBalanceRow
	if err := dec.Decode(&in); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if in.OpeningBalance != nil || in.ClosingBalance != nil {
		t.Errorf("a balance that is absent must stay absent, got opening=%v closing=%v",
			in.OpeningBalance, in.ClosingBalance)
	}
	// Debit is debit whichever way the children run, so the movement columns are still figures.
	if in.DebitAmount.String() != "1200.5" {
		t.Errorf("debit: %q", in.DebitAmount)
	}

	out, err := json.Marshal(in)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, want := range []string{`"opening_balance":null`, `"closing_balance":null`} {
		if !strings.Contains(string(out), want) {
			t.Errorf("want %s in the handler's answer, got %s", want, out)
		}
	}
	if strings.Contains(string(out), `"opening_balance":0`) {
		t.Errorf("zero is a real amount and this row has none: %s", out)
	}
}

// subsidiaryBody is the shape LaporanApiController::bukuPembantu() sends, with synthetic figures. Two
// counterparties, a total, the general ledger's own position beside it, and the difference between them — the
// three that D70 requires to travel together.
const subsidiaryBody = `{
  "periode": {"tahun":2026,"bulan":1},
  "akun": {"id":3,"kode":"2.111","nama":"Hutang Obat","saldo_normal":"credit"},
  "batas_saldo_awal": "2025-12-31",
  "baris": [
    {"kode":"PT. ANTARMITRA SEMBADA","awal":100,"debet":53.5,"kredit":76,"akhir":122.5},
    {"kode":"PT. AOMA PRIMA MEDIKA","awal":0,"debet":1.5,"kredit":0,"akhir":-1.5}],
  "jumlah": {"awal":100,"debet":55,"kredit":76,"akhir":121},
  "buku_besar": {"awal":100,"debet":55,"kredit":76,"akhir":121},
  "selisih": 0
}`

// subsidiaryOptionsBody is the account picker, derived by the accounting application from what exists.
const subsidiaryOptionsBody = `{
  "akun": [{"id":3,"kode":"2.111","nama":"Hutang Obat"}],
  "batas_saldo_awal": "2025-12-31"
}`

// The same guard the ageing contract has, for the same reason: a fixture written from this side can only hold
// what this side already knows.
func TestSubsidiaryContractReadsTheWholePayload(t *testing.T) {
	dec := json.NewDecoder(strings.NewReader(subsidiaryBody))
	dec.DisallowUnknownFields()
	var out Subsidiary
	if err := dec.Decode(&out); err != nil {
		t.Fatalf("the accounting payload no longer fits this package's contract: %v", err)
	}
	// D70: the comparison is part of the answer, not an extra. A reader must be able to tell "agrees" from
	// "not checked", and only a figure that is always present can do that.
	if out.Total.Closing.String() != "121" || out.Ledger.Closing.String() != "121" {
		t.Errorf("total %q, ledger %q", out.Total.Closing, out.Ledger.Closing)
	}
	if out.Difference.String() != "0" {
		t.Errorf("difference should be present even when it is zero, got %q", out.Difference)
	}
	// Null here means the per-counterparty opening balances were never imported, which is why every opening
	// figure would be zero. A reader cannot judge the opening column without it.
	if out.OpeningFrom == nil || *out.OpeningFrom != "2025-12-31" {
		t.Errorf("opening boundary: %v", out.OpeningFrom)
	}
}

func TestSubsidiaryRefusesARequestWithoutAnAccount(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = subsidiaryBody

	// Without an account this is every counterparty in every account at once — refused here rather than
	// answered slowly, the same rule the general ledger already follows.
	w := call(h.bukuPembantu, "/api/v1/accounting/buku-pembantu?year=2026&month=1")
	if w.Code != http.StatusBadRequest {
		t.Errorf("no account_id: status %d, want 400", w.Code)
	}
	if rd.gotPth != "" {
		t.Errorf("it should not have asked upstream at all, but asked for %q", rd.gotPth)
	}
}

func TestSubsidiaryAuditNamesTheAccountAndNotItsCounterparties(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = subsidiaryBody

	if w := call(h.bukuPembantu, "/api/v1/accounting/buku-pembantu?year=2026&month=1&account_id=3"); w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if len(au.events) != 1 {
		t.Fatalf("audit %+v", au.events)
	}
	ev := au.events[0]
	if ev.Action != PermBukuPembantuRead {
		t.Errorf("action %q", ev.Action)
	}
	// The trail records that someone read this account's breakdown, never whose names were in it. Counterparty
	// names are the whole point of this report and exactly what must not end up in the audit row.
	for k, v := range ev.Detail {
		if strings.Contains(v, "ANTARMITRA") || strings.Contains(v, "AOMA") {
			t.Errorf("detail %s carries a counterparty name: %q", k, v)
		}
	}
	if ev.Detail["account_id"] != "3" {
		t.Errorf("detail should name the account: %+v", ev.Detail)
	}
}

// piutangBody is what HutangPiutangApiController::piutang() sends, with synthetic figures: one ordinary
// arrears row, one overpaid row, one with no usable invoice date, and the shared coverage block.
const piutangBody = `{
  "jumlah": 3, "halaman": 1, "per_halaman": 25,
  "total_nilai": 1150, "total_dibayar": 350,
  "total_sisa": 800, "total_kelebihan_bayar": -50,
  "cakupan": {
    "rincian":[{"code":"1.141","name":"Piutang Pasien Umum","saldo":209,"tercatat":0,"tercatat_baris":0}],
    "tercatat_luar":2949,"tercatat_luar_baris":1198,
    "buku_besar":8705,"bpjs":6910,"buku_tanpa_bpjs":1795,
    "daftar":2949,"selisih":5756,"sisa_selisih":-1154,"periode":"2026-11"},
  "baris": [
    {"id":1,"nomor_faktur":"INV-A","pihak":"PT MENUNGGAK","penjamin":"-","jenis":"RJ",
     "akun":{"id":9,"kode":"1.150","nama":"Piutang Lain-Lain"},
     "tanggal_faktur":"2026-01-31","jatuh_tempo":"2026-02-28","tanggal_bayar":null,
     "nilai":1000,"dibayar":200,"sisa":800,"status":"partial",
     "status_persetujuan":"draft","catatan":"baris 41 LAP KEU 10 2026"},
    {"id":2,"nomor_faktur":"INV-B","pihak":"PT KELEBIHAN","penjamin":null,"jenis":"RI",
     "akun":{"id":9,"kode":"1.150","nama":"Piutang Lain-Lain"},
     "tanggal_faktur":"2026-02-01","jatuh_tempo":null,"tanggal_bayar":null,
     "nilai":100,"dibayar":150,"sisa":-50,"status":"paid",
     "status_persetujuan":"draft","catatan":null},
    {"id":3,"nomor_faktur":"INV-C","pihak":"PT TANPA TANGGAL","penjamin":null,"jenis":null,
     "akun":null,"tanggal_faktur":null,"jatuh_tempo":null,"tanggal_bayar":null,
     "nilai":50,"dibayar":0,"sisa":50,"status":"unpaid",
     "status_persetujuan":"draft","catatan":"6 ,13,19 febuari 2024"}]
}`

// hutangBody differs in exactly one way that matters: its coverage answers a different question, so it has a
// different shape. Everything else is the same twin row.
const hutangBody = `{
  "jumlah": 1, "halaman": 1, "per_halaman": 25,
  "total_nilai": 500, "total_dibayar": 0,
  "total_sisa": 500, "total_kelebihan_bayar": 0,
  "cakupan": {
    "rincian":[{"code":"2.110","name":"Hutang Usaha","saldo":4836}],
    "buku_besar":4836,"tercatat":500,"jumlah_baris":1,
    "kode_awal":"2.110","kode_akhir":"2.130","periode":"2026-11"},
  "baris": [
    {"id":7,"nomor_faktur":"INV-H","pihak":"PT PEMASOK","penjamin":null,"jenis":null,
     "akun":{"id":20,"kode":"2.110","nama":"Hutang Usaha"},
     "tanggal_faktur":"2026-11-02","jatuh_tempo":null,"tanggal_bayar":null,
     "nilai":500,"dibayar":0,"sisa":500,"status":"unpaid",
     "status_persetujuan":"draft","catatan":null}]
}`

// The same guard the ageing and subsidiary contracts have, for the same reason.
func TestTagihanContractsReadTheWholePayload(t *testing.T) {
	var piutang Receivables
	dec := json.NewDecoder(strings.NewReader(piutangBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&piutang); err != nil {
		t.Fatalf("receivables payload no longer fits this package's contract: %v", err)
	}

	var hutang Payables
	dec = json.NewDecoder(strings.NewReader(hutangBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&hutang); err != nil {
		t.Fatalf("payables payload no longer fits this package's contract: %v", err)
	}

	// D78: apart, never netted. Netting these two gives 750 and loses the fact that Rp 50 belongs to someone
	// else and is being held.
	if piutang.Outstanding.String() != "800" || piutang.Overpaid.String() != "-50" {
		t.Errorf("outstanding %q, overpaid %q", piutang.Outstanding, piutang.Overpaid)
	}
	// An invoice the worksheet records without a usable date keeps a null, not a guess (D74).
	if piutang.Rows[2].InvoiceDate != nil {
		t.Errorf("undated invoice should stay undated, got %q", *piutang.Rows[2].InvoiceDate)
	}
	// The coverage is what makes this register honest about standing 3,4x its parent account.
	if piutang.Coverage == nil || piutang.Coverage.RemainingDifference.String() != "-1154" {
		t.Errorf("receivable coverage: %+v", piutang.Coverage)
	}
	if hutang.Coverage == nil || hutang.Coverage.CodeFrom != "2.110" {
		t.Errorf("payable coverage: %+v", hutang.Coverage)
	}
}

func TestTagihanRefusesPagingItCannotServe(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = piutangBody

	for _, query := range []string{"?per_halaman=5000", "?halaman=0", "?status=lunas"} {
		w := call(h.piutang, "/api/v1/accounting/piutang"+query)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", query, w.Code)
		}
	}
	if rd.gotPth != "" {
		t.Errorf("none of those should have reached upstream, but %q did", rd.gotPth)
	}
}

func TestTagihanAuditKeepsNoCounterpartyNameAndNoSearchText(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = piutangBody

	if w := call(h.piutang, "/api/v1/accounting/piutang?q=MENUNGGAK&status=partial"); w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if len(au.events) != 1 {
		t.Fatalf("audit %+v", au.events)
	}
	ev := au.events[0]

	// Every row names a counterparty, and the search text is free input. The trail records that someone read
	// the register and under which filter — not whom they were looking for.
	for k, v := range ev.Detail {
		if strings.Contains(v, "MENUNGGAK") || strings.Contains(v, "PEMASOK") {
			t.Errorf("detail %s carries a name or the search text: %q", k, v)
		}
	}
	if ev.Detail["searched"] != "true" {
		t.Errorf("that a search happened is worth recording: %+v", ev.Detail)
	}
	if ev.Detail["status"] != "partial" || ev.Detail["matched"] != "3" {
		t.Errorf("detail %+v", ev.Detail)
	}
}

// penjaminBody and debiturBody are what ReferensiApiController sends. Two payers, one decided and one not;
// two debtors, one of them settled.
const penjaminBody = `{
  "jumlah": 2, "belum_diputuskan": 1,
  "baris": [
    {"kd_pj":"BPJ","nama":"BPJS KESEHATAN",
     "akun_ranap":{"id":12,"kode":"1.142","nama":"Piutang Pasien Bpjs"},
     "akun_ralan":{"id":12,"kode":"1.142","nama":"Piutang Pasien Bpjs"},
     "sudah_diputuskan":true,"diputuskan_pada":"2026-12-24T10:00:00+07:00","catatan":null},
    {"kd_pj":"UMU","nama":"UMUM","akun_ranap":null,"akun_ralan":null,
     "sudah_diputuskan":false,"diputuskan_pada":null,"catatan":null}]
}`

const debiturBody = `{
  "jumlah": 2, "total": 2, "belum_diputuskan": 1, "halaman": 1, "per_halaman": 25,
  "baris": [
    {"nama":"ASURANSI BRI LIFE RJ",
     "akun":{"id":14,"kode":"1.144","nama":"Piutang Pasien Asuransi"},
     "sudah_diputuskan":true,"diputuskan_pada":"2026-12-24T10:00:00+07:00",
     "catatan":null,"sisa_piutang":10000},
    {"nama":"ASURANSI BRI LIFE RJ ","akun":null,
     "sudah_diputuskan":false,"diputuskan_pada":null,
     "catatan":null,"sisa_piutang":0}]
}`

func TestMappingContractsReadTheWholePayload(t *testing.T) {
	var payers PayerMappings
	dec := json.NewDecoder(strings.NewReader(penjaminBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payers); err != nil {
		t.Fatalf("payer mapping payload no longer fits this package's contract: %v", err)
	}

	var debtors DebtorMappings
	dec = json.NewDecoder(strings.NewReader(debiturBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&debtors); err != nil {
		t.Fatalf("debtor mapping payload no longer fits this package's contract: %v", err)
	}

	// Undecided is the figure the screen exists to show, and it is sent, not counted here.
	if payers.Undecided != 1 {
		t.Errorf("undecided payers %d, want 1", payers.Undecided)
	}
	// "No account decided" and "decided to be nothing" must stay distinguishable.
	if payers.Rows[1].Inpatient != nil || payers.Rows[1].Decided || payers.Rows[1].DecidedAt != nil {
		t.Errorf("an undecided payer should carry no account and no date: %+v", payers.Rows[1])
	}
	// D71: two spellings are two debtors. The trailing space is the whole of the difference, and dropping it
	// here would merge a decision that Keuangan has not made.
	if debtors.Rows[0].Name == debtors.Rows[1].Name {
		t.Errorf("debtor names must survive verbatim, got %q twice", debtors.Rows[0].Name)
	}
	// A settled debtor still needs a mapping for the next invoice, so zero is a figure, not an absence.
	if debtors.Rows[1].Outstanding.String() != "0" {
		t.Errorf("settled debtor outstanding %q, want 0", debtors.Rows[1].Outstanding)
	}
	// Total must not follow the filter, or the screen reads "1 of 1 undecided" and loses the good half.
	if debtors.Total != 2 || debtors.Undecided != 1 {
		t.Errorf("total %d undecided %d, want 2 and 1", debtors.Total, debtors.Undecided)
	}
}

func TestDebtorMappingRefusesAFlagItCannotRead(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = debiturBody

	// "belum_diputuskan=0" meant as "only the undecided ones" would otherwise answer with the whole table.
	for _, query := range []string{"?belum_diputuskan=0", "?belum_diputuskan=no", "?per_halaman=5000"} {
		w := call(h.pemetaanDebitur, "/api/v1/accounting/pemetaan/debitur"+query)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", query, w.Code)
		}
	}
	if rd.gotPth != "" {
		t.Errorf("none of those should have reached upstream, but %q did", rd.gotPth)
	}
}

func TestMappingAuditNamesNoDebtorAndNoPayer(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = debiturBody
	if w := call(h.pemetaanDebitur, "/api/v1/accounting/pemetaan/debitur?belum_diputuskan=1"); w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	rd.body = penjaminBody
	if w := call(h.pemetaanPenjamin, "/api/v1/accounting/pemetaan/penjamin"); w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	if len(au.events) != 2 {
		t.Fatalf("audit %+v", au.events)
	}
	for _, ev := range au.events {
		for k, v := range ev.Detail {
			// A trail that lists who has no account decided yet is a working list, and this is not the place.
			if strings.Contains(v, "ASURANSI") || strings.Contains(v, "BPJS") || strings.Contains(v, "UMUM") {
				t.Errorf("%s detail %s names a counterparty: %q", ev.Detail["report"], k, v)
			}
		}
	}
	if au.events[0].Detail["undecided_only"] != "true" {
		t.Errorf("that the request asked only for the undecided is worth recording: %+v", au.events[0].Detail)
	}
	if au.events[1].Detail["undecided"] != "1" {
		t.Errorf("the count is the point of the payer screen: %+v", au.events[1].Detail)
	}
}

// periodeBody is what ReferensiApiController::periode() sends: three months of 2026, one closed, one with a
// closing sent back, one still open. April is absent on purpose — no journal ever reached it.
const periodeBody = `{
  "jumlah": 3,
  "baris": [
    {"tahun":2026,"bulan":1,"periode":"2026-01","terkunci":true,"status":"locked",
     "dikunci_pada":"2026-02-10T09:00:00+07:00",
     "closing_diajukan_pada":"2026-02-08T09:00:00+07:00","closing_ditolak":false},
    {"tahun":2026,"bulan":2,"periode":"2026-02","terkunci":false,"status":"open",
     "dikunci_pada":null,
     "closing_diajukan_pada":"2026-03-05T09:00:00+07:00","closing_ditolak":true},
    {"tahun":2026,"bulan":3,"periode":"2026-03","terkunci":true,"status":"pending_approval",
     "dikunci_pada":null,
     "closing_diajukan_pada":"2026-12-22T09:00:00+07:00","closing_ditolak":false}]
}`

func TestPeriodeContractReadsTheWholePayload(t *testing.T) {
	var out PeriodStates
	dec := json.NewDecoder(strings.NewReader(periodeBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&out); err != nil {
		t.Fatalf("period payload no longer fits this package's contract: %v", err)
	}

	// A rejected closing is a flag; the sentence explaining it never leaves the accounting application. A
	// period sent back is open again, which is the whole consequence of the rejection.
	if !out.Rows[1].ClosingRejected || out.Rows[1].Locked || out.Rows[1].Status != "open" {
		t.Errorf("a period whose closing was sent back is open: %+v", out.Rows[1])
	}
	// D52: three rows for a year that has twelve months. The gap is a fact, not a hole to fill here.
	if out.Count != 3 {
		t.Errorf("count %d, want 3 — periods exist only where a journal arrived", out.Count)
	}
	// March stops posting and has no locking date: submitted, not closed. Locked alone cannot say that, and
	// a reader who tried would call it closed and read the null date as a fault.
	if out.Rows[2].Status != "pending_approval" || !out.Rows[2].Locked || out.Rows[2].LockedAt != nil {
		t.Errorf("a submitted closing is locked, undated and pending: %+v", out.Rows[2])
	}
}

func TestPeriodeRefusesAYearItCannotRead(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = periodeBody

	// Upstream reads an unparsable year as 0 and answers with every period it has. A caller who asked for one
	// year and silently got eleven has been told something false.
	for _, query := range []string{"?tahun=abc", "?tahun=0", "?tahun=12026"} {
		w := call(h.periode, "/api/v1/accounting/periode"+query)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", query, w.Code)
		}
	}
	if rd.gotPth != "" {
		t.Errorf("none of those should have reached upstream, but %q did", rd.gotPth)
	}
}

func TestPeriodeAuditNamesNobody(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = periodeBody

	if w := call(h.periode, "/api/v1/accounting/periode?tahun=2026"); w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if len(au.events) != 1 {
		t.Fatalf("audit %+v", au.events)
	}
	if got := au.events[0].Detail; got["year"] != "2026" || got["rows"] != "3" {
		t.Errorf("detail %+v", got)
	}
}

// agingBody is the shape LaporanApiController::aging() really sends, with synthetic figures: six buckets including
// the undated one (accounting decision D74), the D76 coverage block and the overpayment list. grand_total carries
// no name or penjamin and as_of_date is written out for a reader, both exactly as the accounting application sends
// them.
const agingBody = `{
  "type": "receivable",
  "rows": [{"name":"PT CONTOH","penjamin":"-","current":0,"b31_60":0,"b61_90":0,
    "b91_180":0,"over180":0,"tanpa_tanggal":125000.5,"total":125000.5}],
  "grand_total": {"current":0,"b31_60":0,"b61_90":0,"b91_180":0,"over180":0,
    "tanpa_tanggal":125000.5,"total":125000.5},
  "buckets": {
    "current":{"label":"Current (0-30 hari)","min":0,"max":30},
    "b31_60":{"label":"31-60 hari","min":31,"max":60},
    "b61_90":{"label":"61-90 hari","min":61,"max":90},
    "b91_180":{"label":"91-180 hari","min":91,"max":180},
    "over180":{"label":"> 180 hari","min":181,"max":99999},
    "tanpa_tanggal":{"label":"TANPA TANGGAL","min":null,"max":null}},
  "as_of_date": "30 September 2026",
  "cakupan": {
    "rincian":[{"code":"1.141","name":"Piutang Contoh","saldo":1700,"tercatat":1600,"tercatat_baris":42}],
    "tercatat_luar":125,"tercatat_luar_baris":3,
    "buku_besar":1700,"bpjs":1200,"buku_tanpa_bpjs":500,
    "daftar":441,"selisih":1259,"sisa_selisih":59,"periode":"2026-09"},
  "cakupan_hutang": null,
  "kelebihan_bayar": [
    {"debtor_name":"CONTOH","invoice_date":"03/11/2026","kelebihan":-25},
    {"debtor_name":"CONTOH TANPA TANGGAL","invoice_date":null,"kelebihan":-1}]
}`

// The accounting reader decodes with DisallowUnknownFields, so one field the accounting application sends and this
// package does not know discards the whole response and the endpoint answers 503. A stub body written by hand from
// this side cannot catch that, because it only ever contains what this side already knows — which is how the
// ageing contract went four fields out of date without a single test going red. This one decodes the real shape
// the way the real client does.
func TestAgeingContractReadsTheWholePayload(t *testing.T) {
	dec := json.NewDecoder(strings.NewReader(agingBody))
	dec.DisallowUnknownFields()
	var out Ageing
	if err := dec.Decode(&out); err != nil {
		t.Fatalf("the accounting payload no longer fits this package's contract: %v", err)
	}
	// What cannot be aged must survive the trip; D74 keeps it in a band of its own so that it stays visible.
	if got := out.GrandTotal.Undated.String(); got != "125000.5" {
		t.Errorf("grand total undated: %q", got)
	}
	if b, ok := out.Buckets["tanpa_tanggal"]; !ok || b.Min != nil || b.Max != nil {
		t.Errorf("undated bucket should have no bounds at all, got %+v (present=%v)", b, ok)
	}
	// D76 travels with the figures; a screen that shows the total without it invites a real difference to be
	// read as a fault.
	if out.Coverage == nil || out.Coverage.RemainingDifference.String() != "59" {
		t.Errorf("coverage: %+v", out.Coverage)
	}
	if out.PayableCoverage != nil {
		t.Errorf("payable coverage should be absent for a receivable ageing: %+v", out.PayableCoverage)
	}
	if len(out.Overpayments) != 2 || out.Overpayments[1].InvoiceDate != nil {
		t.Errorf("overpayments: %+v", out.Overpayments)
	}
}

func TestAgingTypeIsBounded(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = agingBody

	if w := call(h.aging, "/x?type=sembarang"); w.Code != http.StatusBadRequest {
		t.Errorf("status %d", w.Code)
	}

	// Defaults to receivable, and the audit says which kind was read — payable and receivable are different
	// people's names.
	w := call(h.aging, "/x")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if rd.gotQ.Get("type") != "receivable" || au.events[0].Detail["type"] != "receivable" {
		t.Errorf("type: query %v, audit %+v", rd.gotQ, au.events[0].Detail)
	}

	// Counterparty names are in the response but must not reach the trail.
	if strings.Contains(au.events[0].ResourceID, "nama") {
		t.Errorf("resource id carries content: %s", au.events[0].ResourceID)
	}
}

func TestEveryReportAudits(t *testing.T) {
	// Every endpoint audits once, with the action equal to its permission. The integration test catches a
	// wrong action too, but only when a database is at hand; this one catches it on every `go test`.
	//
	// It is not hypothetical: four of these carried a hand-typed action string with a hyphen after the
	// permissions moved to underscores, and the earlier version of this test passed because it covered only the
	// two that happened to be right.
	for _, r := range reports {
		h, rd, au := newHandler()
		h.reader = stubReader{}
		_ = rd

		path := strings.TrimPrefix(r.path, "/api/v1/accounting")

		// Keyed on the endpoint, not the permission: the ledger and its account picker share one permission, so
		// a map keyed on permission silently sends the picker to the ledger's handler, which then refuses for
		// want of an account_id.
		bare := r.path
		if i := strings.Index(bare, "?"); i >= 0 {
			bare = bare[:i]
		}
		fn := map[string]http.HandlerFunc{
			"/api/v1/accounting/neraca":                h.neraca,
			"/api/v1/accounting/laba-rugi":             h.labaRugi,
			"/api/v1/accounting/neraca-saldo":          h.neracaSaldo,
			"/api/v1/accounting/neraca-lajur":          h.neracaLajur,
			"/api/v1/accounting/cash-flow":             h.cashFlow,
			"/api/v1/accounting/buku-besar":            h.bukuBesar,
			"/api/v1/accounting/buku-besar/akun":       h.bukuBesarAkun,
			"/api/v1/accounting/aging":                 h.aging,
			"/api/v1/accounting/piutang":               h.piutang,
			"/api/v1/accounting/hutang":                h.hutang,
			"/api/v1/accounting/pemetaan/penjamin":     h.pemetaanPenjamin,
			"/api/v1/accounting/pemetaan/debitur":      h.pemetaanDebitur,
			"/api/v1/accounting/periode":               h.periode,
			"/api/v1/accounting/buku-pembantu":         h.bukuPembantu,
			"/api/v1/accounting/buku-pembantu/pilihan": h.bukuPembantuPilihan,
			"/api/v1/accounting/akun":                  h.akun,
			"/api/v1/accounting/billing":               h.billing,
			"/api/v1/accounting/billing/pilihan":       h.billingPilihan,
			"/api/v1/accounting/banding-billing":       h.bandingBilling,
		}[bare]
		if fn == nil {
			t.Errorf("%s: no handler in this test; add it", bare)
			continue
		}

		if w := call(fn, path); w.Code != http.StatusOK {
			t.Errorf("%s: status %d: %s", bare, w.Code, w.Body)
			continue
		}
		if len(au.events) != 1 || au.events[0].Action != r.permission {
			t.Errorf("%s: audit %+v, want action %s", bare, au.events, r.permission)
		}
	}
}

// trialBalanceBody has one postable account and one group row.
const trialBalanceBody = `{
  "periode": {"tahun": 2026, "bulan": 11},
  "data": {
    "rows": [
      {"account_id": 3, "code": "1.110", "name": "Kas Bendahara", "type": "asset", "normal_side": "debit",
       "is_header": false, "depth": 2, "parent_id": 9, "opening_balance": 0, "debit_amount": 0,
       "credit_amount": 0, "closing_balance": 0, "subtotal_turunan": false, "subtotal_campuran": false},
      {"account_id": 9, "code": "1.100", "name": "Aktiva Lancar", "type": "asset", "normal_side": "debit",
       "is_header": true, "depth": 1, "parent_id": null, "opening_balance": 0, "debit_amount": 0,
       "credit_amount": 0, "closing_balance": 0, "subtotal_turunan": true, "subtotal_campuran": false}
    ],
    "total_debit": 0, "total_credit": 0, "is_balanced": true, "period_year": 2026, "period_month": 11
  }
}`

func TestBukuBesarAkunListsPostableAccountsOnly(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = trialBalanceBody

	w := call(h.bukuBesarAkun, "/x?year=2026&month=11")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	// The list is composed from the trial balance, because the accounting application has no account-list
	// endpoint and the ledger refuses a request that does not name an account.
	if rd.gotPth != "/api/v1/laporan/neraca-saldo" {
		t.Errorf("upstream path: %s", rd.gotPth)
	}

	var out LedgerAccounts
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// A group row carries no postings of its own, so its ledger is always empty: offering it would be offering a
	// dead end.
	if len(out.Accounts) != 1 || out.Accounts[0].ID != 3 || out.Accounts[0].Code != "1.110" {
		t.Fatalf("accounts: %+v", out.Accounts)
	}

	// Names only. A picker that carried balances would be a second trial balance behind the ledger's permission.
	if strings.Contains(w.Body.String(), "closing_balance") || strings.Contains(w.Body.String(), "saldo") {
		t.Errorf("picker carries figures: %s", w.Body)
	}

	// Audited under the ledger's own action, with the detail saying which of the two reads it was.
	if len(au.events) != 1 || au.events[0].Action != PermBukuBesarRead {
		t.Fatalf("audit: %+v", au.events)
	}
	if au.events[0].Detail["report"] != "buku-besar-akun" {
		t.Errorf("audit detail does not distinguish the picker from the ledger: %+v", au.events[0].Detail)
	}
}

func TestAkunIsMasterDataNotAReport(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = `{"jumlah":2,"akun":[
		{"id":9,"kode":"1.100","nama":"Aktiva Lancar","tipe":"asset","saldo_normal":"debit","depth":1,
		 "parent_id":null,"is_header":true,"aktif":true,"status_approval":"approved","saldo":0},
		{"id":3,"kode":"1.110","nama":"Kas Bendahara","tipe":"asset","saldo_normal":"debit","depth":2,
		 "parent_id":9,"is_header":false,"aktif":true,"status_approval":"approved","saldo":20767215}
	]}`

	w := call(h.akun, "/x")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	// No year or month is sent upstream. The chart of accounts has no period, and inventing one would be a
	// parameter the accounting application ignores and a reader here might believe in.
	if rd.gotPth != "/api/v1/akun" || len(rd.gotQ) != 0 {
		t.Errorf("upstream call: %s %v", rd.gotPth, rd.gotQ)
	}

	var out ChartOfAccounts
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if out.Count != 2 || len(out.Accounts) != 2 {
		t.Fatalf("accounts: %+v", out)
	}

	// Header rows stay: the chart of accounts is the tree, and leaving them out would hide the structure. That
	// is the opposite of the ledger's picker, which drops them because their ledger is always empty.
	if !out.Accounts[0].IsHeader {
		t.Errorf("header row dropped: %+v", out.Accounts[0])
	}

	// Digits survive: balances pass through as sent, not through float64.
	if out.Accounts[1].Balance.String() != "20767215" {
		t.Errorf("balance changed: %s", out.Accounts[1].Balance)
	}

	// The trail says how many were read, never which.
	if len(au.events) != 1 || au.events[0].Action != PermAkunRead || au.events[0].Detail["rows"] != "2" {
		t.Fatalf("audit: %+v", au.events)
	}
	for _, v := range au.events[0].Detail {
		if strings.Contains(v, "Kas Bendahara") {
			t.Errorf("audit detail names an account: %+v", au.events[0].Detail)
		}
	}
}

// billingBody is one nota whose claim has come back and one whose has not.
const billingBody = `{
  "jumlah": 2, "halaman": 1, "per_halaman": 25, "total_tarif_sen": 3000000,
  "baris": [
    {"id":1,"periode":"2026-11","no_rawat":"2026/11/16/000002","no_nota":"NOTA-2","tgl_nota":"2026-11-16",
     "penjamin":{"kode":"BPJ","nama":"BPJS KESEHATAN","bpjs":true},"jenis":"Ranap","tarif_sen":2000000,
     "klaim_sen":1800000,"bayar_sen":1700000,"sep_jumlah":2,"penjaga_lolos":true,"temuan":[]},
    {"id":2,"periode":"2026-11","no_rawat":"2026/11/15/000001","no_nota":null,"tgl_nota":"2026-11-15",
     "penjamin":{"kode":"UMU","nama":"UMUM","bpjs":false},"jenis":"Ralan","tarif_sen":1000000,
     "klaim_sen":null,"bayar_sen":null,"sep_jumlah":1,"penjaga_lolos":true,"temuan":["nota_tercetak_ganda"]}
  ]
}`

func TestBillingPassesNullClaimsThroughUntouched(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = billingBody

	w := call(h.billing, "/x")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	var out BillingList
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// NULL means not one claim has come back, not zero. A *int64 that arrived nil and leaves as 0 would tell
	// the reader BPJS paid nothing on a claim that is simply still running — 19,9% of 2026 BPJS notas.
	if out.Rows[1].ClaimSen != nil || out.Rows[1].PaidSen != nil {
		t.Errorf("null claim became a number: %+v", out.Rows[1])
	}
	if !strings.Contains(w.Body.String(), `"klaim_sen":null`) {
		t.Errorf("response does not carry the null through: %s", w.Body)
	}

	// Sen as integers: exact by construction, no float anywhere on the path.
	if out.Rows[0].ClaimSen == nil || *out.Rows[0].ClaimSen != 1800000 || out.Rows[0].TariffSen != 2000000 {
		t.Errorf("amounts: %+v", out.Rows[0])
	}
	if out.TotalTariffSen == nil || *out.TotalTariffSen != 3000000 {
		t.Errorf("total: %+v", out.TotalTariffSen)
	}
}

func TestBillingGuardDefaultsOnAndTotalIsWithheldWithoutIt(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = billingBody

	// Default is the guarded set. A duplicate-printed nota carries its tariff twice because the source rows are
	// genuinely doubled, so an unguarded list overstates by an amount invisible everywhere else.
	call(h.billing, "/x")
	if rd.gotQ.Get("lolos") != "lolos" {
		t.Errorf("default guard: %v", rd.gotQ)
	}

	// All three settings are passed through — a nota missing from the list cannot be told apart from a nota
	// that never existed, so the rejected ones must stay reachable.
	for _, v := range []string{"lolos", "ditolak", "semua"} {
		if w := call(h.billing, "/x?lolos="+v); w.Code != http.StatusOK {
			t.Errorf("lolos=%s: %d", v, w.Code)
		} else if rd.gotQ.Get("lolos") != v {
			t.Errorf("lolos=%s not forwarded: %v", v, rd.gotQ)
		}
	}

	if w := call(h.billing, "/x?lolos=sembarang"); w.Code != http.StatusBadRequest {
		t.Errorf("unknown guard setting: %d", w.Code)
	}

	// When the upstream withholds the total, it arrives and leaves as null. Nothing here invents a zero.
	rd.body = `{"jumlah":1,"halaman":1,"per_halaman":25,"total_tarif_sen":null,"baris":[]}`
	w := call(h.billing, "/x?lolos=semua")
	var out BillingList
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if out.TotalTariffSen != nil {
		t.Errorf("withheld total became a number: %v", *out.TotalTariffSen)
	}
	if !strings.Contains(w.Body.String(), `"total_tarif_sen":null`) {
		t.Errorf("null total not carried through: %s", w.Body)
	}
}

func TestBillingPagingIsRefusedNotClamped(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = billingBody

	// Absent means the default.
	call(h.billing, "/x")
	if rd.gotQ.Get("halaman") != "1" || rd.gotQ.Get("per_halaman") != "25" {
		t.Errorf("defaults: %v", rd.gotQ)
	}

	// Out of range is refused rather than quietly corrected: a request for 5.000 rows that returns 100 has
	// answered a question nobody asked. The accounting application clamps, which is right for a screen and
	// wrong for an API.
	for _, target := range []string{"/x?per_halaman=5000", "/x?per_halaman=0", "/x?halaman=0", "/x?halaman=abc"} {
		if w := call(h.billing, target); w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d", target, w.Code)
		}
	}
}

func TestBillingAuditNamesNoEncounterAndNoSearchText(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = billingBody

	w := call(h.billing, "/x?periode=2026-11&kd_pj=BPJ&q=Sumarni")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	// Every row of this resource names an encounter, which the eight reports never do. The trail records that
	// someone read the register and under which filter — not which visits they saw, and not what they typed
	// into the search box.
	if len(au.events) != 1 {
		t.Fatalf("audit events: %d", len(au.events))
	}
	ev := au.events[0]
	if ev.Action != PermBillingRead || ev.Detail["matched"] != "2" || ev.Detail["rows"] != "2" {
		t.Errorf("audit: %+v", ev)
	}
	if ev.Detail["searched"] != "true" {
		t.Errorf("audit does not record that a search ran: %+v", ev.Detail)
	}
	for k, v := range ev.Detail {
		if strings.Contains(v, "Sumarni") || strings.Contains(v, "2026/11/") {
			t.Errorf("audit detail %s carries patient-level content: %q", k, v)
		}
	}
	if strings.Contains(ev.ResourceID, "2026/11/") || strings.Contains(ev.ResourceID, "Sumarni") {
		t.Errorf("resource id carries content: %s", ev.ResourceID)
	}

	// But the search text does reach the accounting application, because that is where the filtering happens.
	if rd.gotQ.Get("q") != "Sumarni" || rd.gotQ.Get("periode") != "2026-11" || rd.gotQ.Get("kd_pj") != "BPJ" {
		t.Errorf("filters not forwarded: %v", rd.gotQ)
	}
}

// bandingBody is one month with a ratio, one revenue account with no counterpart in billing, and a month
// whose claims have not come back — the three nullable shapes this resource carries.
const bandingBody = `{
  "tahun": 2026, "tahun_tersedia": [2026, 2025],
  "catatan": "Selisih tarif terhadap pendapatan BUKAN kekurangan bayar.",
  "rasio_acuan": 1.3616, "rasio_acuan_periode": "Jan–Nov 2026",
  "ringkas": {"tarif_semua_sen": 6582759810136, "pendapatan_semua_sen": 4834601593639,
    "tarif_bpjs_sen": 5474646256490, "pendapatan_bpjs_sen": 3624280992100,
    "tarif_lain_sen": 1108113553646, "pendapatan_lain_sen": 1210320601539,
    "lain_dari_pengurangan": true, "median_rasio_bpjs": 1.5211},
  "semua": [
    {"periode":"2026-01","tahun":2026,"bulan":1,"nota":5204,"tarif_sen":583851239852,
     "pendapatan_sen":438032997866,"selisih_tarif_pendapatan_sen":145818241986,"rasio":1.3329},
    {"periode":"2026-03","tahun":2026,"bulan":3,"nota":12,"tarif_sen":50000000,
     "pendapatan_sen":0,"selisih_tarif_pendapatan_sen":50000000,"rasio":null}
  ],
  "bpjs": [],
  "klaim": [
    {"periode":"2026-11","klaim_sen":null,"bayar_sen":null,"kembali":0,"nota":4203,
     "nota_kembali":0,"belum":4203}
  ],
  "per_akun": {
    "baris": [
      {"kode":"4.100","nama":"Rawat Inap Pasien Umum","tarif_sen":191629060600,
       "pendapatan_sen":314099318462,"selisih_tarif_pendapatan_sen":-122470257862,
       "rasio":0.6101,"terpetakan":true},
      {"kode":"4.500","nama":"Penjualan Obat Umum","tarif_sen":0,"pendapatan_sen":25660155930,
       "selisih_tarif_pendapatan_sen":null,"rasio":null,"terpetakan":false}
    ],
    "belum_terpetakan_sen": 0, "belum_terpetakan": [], "tanpa_status_sen": 0,
    "tarif_pengurangan_sen": 1108113553646, "tarif_penjumlahan_sen": 1108113553646, "cocok": true
  },
  "ditolak": {"nota": 116, "tarif_sen": 145260667120, "per_jenis": [
    {"jenis":"nota_tercetak_ganda","nota":111,"tarif_sen":138450667200},
    {"jenis":"subtotal_tak_cocok","nota":5,"tarif_sen":6809999920}
  ]}
}`

func TestBandingIsAYearNotAMonth(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = bandingBody

	// What this report looks for is whether the ratio is stable month to month, so the period is a year.
	// A month parameter here would invent something the upstream ignores.
	call(h.bandingBilling, "/x?tahun=2026")
	if rd.gotQ.Get("year") != "2026" || rd.gotQ.Has("month") {
		t.Errorf("forwarded: %v", rd.gotQ)
	}

	for _, target := range []string{"/x?tahun=1899", "/x?tahun=2101", "/x?tahun=dua-ribu"} {
		if w := call(h.bandingBilling, target); w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d", target, w.Code)
		}
	}
}

func TestBandingCarriesItsOwnExplanation(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = bandingBody

	w := call(h.bandingBilling, "/x?tahun=2026")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}

	var out BandingBilling
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// The year's difference sits around Rp 17 billion and reads as money lost to anyone without the context.
	// The HMS window renders its own localised text, but hms_services is not only read by the HMS window, so
	// dropping these two on the way through would strip the only explanation another client ever sees.
	if !strings.Contains(out.Note, "BUKAN kekurangan bayar") {
		t.Errorf("note not carried through: %q", out.Note)
	}
	if out.ReferenceRatio != 1.3616 {
		t.Errorf("reference ratio: %v", out.ReferenceRatio)
	}

	// A benchmark without provenance cannot be judged. For 2026 it was measured from the data on screen,
	// so it always matches itself — the reader has to be told that, not left to conclude the ratio is fine.
	if out.ReferenceRatioPeriod != "Jan–Nov 2026" {
		t.Errorf("reference period: %q", out.ReferenceRatioPeriod)
	}

	// Sen as int64, exact: Rp 65.827.598.101,36 survives with its last two digits.
	if out.Summary.TariffAllSen != 6582759810136 {
		t.Errorf("tariff: %d", out.Summary.TariffAllSen)
	}
	if !out.Summary.OtherBySubtraction {
		t.Error("the non-BPJS side comes from subtraction and must say so")
	}
}

func TestBandingKeepsEveryNull(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = bandingBody

	w := call(h.bandingBilling, "/x?tahun=2026")
	var out BandingBilling
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// A month with tariff and no revenue: a division that cannot be done, not a ratio of zero. Months empty
	// on both sides are absent entirely, so this one is a finding and must stay visible as one.
	if out.All[1].Ratio != nil {
		t.Errorf("ratio of a revenue-less month became a number: %v", *out.All[1].Ratio)
	}
	if out.All[1].TariffSen != 50000000 {
		t.Errorf("tariff: %d", out.All[1].TariffSen)
	}

	// Not one claim back that month — not zero paid.
	if out.Claims[0].ClaimSen != nil || out.Claims[0].PaidSen != nil {
		t.Errorf("claims: %+v", out.Claims[0])
	}
	if out.Claims[0].Outstanding != 4203 {
		t.Errorf("outstanding: %d", out.Claims[0].Outstanding)
	}

	// An account whose revenue never passed through billing at all: no tariff was measured, so there is no
	// difference and no ratio. Zero there would claim it was measured and found to be nothing.
	obat := out.ByAccount.Rows[1]
	if obat.Mapped || obat.DiffSen != nil || obat.Ratio != nil {
		t.Errorf("unmapped account: %+v", obat)
	}

	if !strings.Contains(w.Body.String(), `"rasio":null`) ||
		!strings.Contains(w.Body.String(), `"klaim_sen":null`) {
		t.Errorf("nulls not carried through the wire: %s", w.Body)
	}
}

func TestBandingAuditNamesTheYear(t *testing.T) {
	h, rd, au := newHandler()
	rd.body = bandingBody

	if w := call(h.bandingBilling, "/x?tahun=2026"); w.Code != http.StatusOK {
		t.Fatalf("status %d", w.Code)
	}

	if len(au.events) != 1 {
		t.Fatalf("audit events: %d", len(au.events))
	}
	ev := au.events[0]
	if ev.Action != PermBandingRead || ev.Detail["tahun"] != "2026" || ev.ResourceID != "banding-billing:2026" {
		t.Errorf("audit: %+v", ev)
	}
}

func TestBillingPayerSaysWhetherItIsBPJS(t *testing.T) {
	h, rd, _ := newHandler()
	rd.body = billingBody

	w := call(h.billing, "/x")
	var out BillingList
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	if !out.Rows[0].Payer.BPJS {
		t.Errorf("BPJ nota not marked as BPJS: %+v", out.Rows[0].Payer)
	}
	if out.Rows[1].Payer.BPJS {
		t.Errorf("self-paying nota marked as BPJS: %+v", out.Rows[1].Payer)
	}

	// The second nota has no claim and never will have one — the patient paid their own bill. Its null is
	// the same null a BPJS nota carries while its claim is still running, so the amount cannot tell the two
	// apart and the flag is the only thing that can.
	if out.Rows[1].ClaimSen != nil {
		t.Errorf("self-paying nota should carry null: %v", *out.Rows[1].ClaimSen)
	}
	if out.Rows[0].ClaimSen == nil || *out.Rows[0].ClaimSen != 1800000 {
		t.Errorf("returned claim: %v", out.Rows[0].ClaimSen)
	}

	// The decision travels; the code behind it is not re-derived here. Nothing in this module may compare
	// the payer code itself — the constant for it lives in the accounting application, twice already.
	if !strings.Contains(w.Body.String(), `"bpjs":true`) ||
		!strings.Contains(w.Body.String(), `"bpjs":false`) {
		t.Errorf("flag not carried through the wire: %s", w.Body)
	}
}
