package accounting

// Full stack over HTTP against PostgreSQL (real sessions, permissions and audit trail) with a stub accounting
// reader. Development/CI database only: HMS_TEST_DATABASE_URL (runtime role) and HMS_TEST_ADMIN_DATABASE_URL
// (superuser, inspection only). Skipped when unset.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"hms/services/core/httpx"
	"hms/services/integrations/legacyhms"
	"hms/services/platform/audit"
	"hms/services/platform/iam"
	"hms/services/platform/tenancy"
)

type staff struct{}

func (staff) Verify(_ context.Context, userID, password string) (legacyhms.Identity, error) {
	if password != "pw" {
		return legacyhms.Identity{}, legacyhms.ErrInvalid
	}
	return legacyhms.Identity{Issuer: legacyhms.IssuerEmployee, Subject: userID, DisplayName: "Staff " + userID}, nil
}

func (staff) Active(context.Context, string, string) (bool, error) { return true, nil }

// stubReader answers every report with the smallest body its struct accepts. The bodies matter only in that they
// must decode: what this test proves is who may read, and that every read leaves a trail.
type stubReader struct{}

func (stubReader) Get(_ context.Context, path string, _ url.Values, out any) error {
	bodies := map[string]string{
		"/api/v1/laporan/neraca": `{"periode":{"tahun":2026,"bulan":11},
			"aset":{"baris":[],"total":0},"kewajiban":{"baris":[],"total":0},"ekuitas":{"baris":[],"total":0},
			"laba_tahun_lalu":0,"laba_rugi_berjalan":0,"total_kewajiban_ekuitas":0,"selisih":0}`,
		"/api/v1/laporan/laba-rugi": `{"periode":{"tahun":2026,"bulan":11},
			"pendapatan":[],"hpp":[],"beban":[],"biaya_lain":[],"pajak":[],
			"total":{"pendapatan":0,"hpp":0,"beban":0,"biaya_lain":0,"pajak":0,"laba_kotor":0,"laba_operasi":0,"laba_rugi":0}}`,
		// One ordinary row and one mixed-direction subtotal, whose balances are null rather than zero. An empty
		// rows array would exercise none of the row shape, and it is in the rows that the awkward cases live.
		"/api/v1/laporan/neraca-saldo": `{"periode":{"tahun":2026,"bulan":11},
			"data":{"rows":[
			  {"account_id":1,"code":"1.110","name":"Kas","type":"asset","normal_side":"debit","is_header":false,
			   "depth":2,"parent_id":9,"opening_balance":100,"debit_amount":50,"credit_amount":20,
			   "closing_balance":130,"subtotal_turunan":false,"subtotal_campuran":false},
			  {"account_id":7,"code":"7.000","name":"Pendapatan & Biaya Lain-Lain","type":"revenue",
			   "normal_side":null,"is_header":true,"depth":1,"parent_id":null,"opening_balance":null,
			   "debit_amount":12,"credit_amount":9,"closing_balance":null,
			   "subtotal_turunan":true,"subtotal_campuran":true}],
			"total_debit":62,"total_credit":29,"is_balanced":false,"period_year":2026,"period_month":11}}`,
		"/api/v1/laporan/neraca-lajur": `{"periode":{"tahun":2026,"bulan":11},
			"data":{"rows":[],
			"totals":{"ns_debit":0,"ns_credit":0,"lr_debit":0,"lr_credit":0,"ner_debit":0,"ner_credit":0},
			"penyeimbang":{"lr_debit":0,"lr_credit":0,"ner_debit":0,"ner_credit":0},
			"totals_akhir":{"ns_debit":0,"ns_credit":0,"lr_debit":0,"lr_credit":0,"ner_debit":0,"ner_credit":0},
			"jembatan":{"ns":0,"lr":0,"ner":0},
			"totals_konvensi":{"ns_debit":0,"ns_credit":0,"lr_debit":0,"lr_credit":0,"ner_debit":0,"ner_credit":0},
			"laba_rugi":0,"laba_tahun_lalu":0,"year":2026,"month":11}}`,
		"/api/v1/laporan/cash-flow": `{"periode":{"tahun":2026,"bulan":11},
			"penerimaan":[],"pengeluaran":[],"total":{"penerimaan":0,"pengeluaran":0,"net":0},
			"saldo_awal":0,"saldo_akhir":0}`,
		"/api/v1/laporan/buku-besar": `{"periode":{"tahun":2026,"bulan":11},"akun":[]}`,
		"/api/v1/akun": `{"jumlah":1,"akun":[
			{"id":3,"kode":"1.110","nama":"Kas Bendahara","tipe":"asset","saldo_normal":"debit","depth":2,
			 "parent_id":9,"is_header":false,"aktif":true,"status_approval":"approved","saldo":0}
		]}`,
		"/api/v1/laporan/banding-billing": `{"tahun":2026,"tahun_tersedia":[2026],"catatan":"x","rasio_acuan":1.3616,"rasio_acuan_periode":"Jan–Nov 2026",
			"ringkas":{"tarif_semua_sen":0,"pendapatan_semua_sen":0,"tarif_bpjs_sen":0,"pendapatan_bpjs_sen":0,
			"tarif_lain_sen":0,"pendapatan_lain_sen":0,"lain_dari_pengurangan":true,"median_rasio_bpjs":null},
			"semua":[],"bpjs":[],"klaim":[],
			"per_akun":{"baris":[],"belum_terpetakan_sen":0,"belum_terpetakan":[],"tanpa_status_sen":0,
			"tarif_pengurangan_sen":0,"tarif_penjumlahan_sen":0,"cocok":true},
			"ditolak":{"nota":0,"tarif_sen":0,"per_jenis":[]}}`,
		"/api/v1/billing":                       `{"jumlah":0,"halaman":1,"per_halaman":25,"total_tarif_sen":0,"baris":[]}`,
		"/api/v1/billing/pilihan":               `{"periode":[],"penjamin":[]}`,
		"/api/v1/laporan/aging":                 agingBody,
		"/api/v1/laporan/buku-pembantu":         subsidiaryBody,
		"/api/v1/laporan/buku-pembantu/pilihan": subsidiaryOptionsBody,
		"/api/v1/piutang":                       piutangBody,
		"/api/v1/hutang":                        hutangBody,
		"/api/v1/pemetaan/penjamin":             penjaminBody,
		"/api/v1/pemetaan/debitur":              debiturBody,
		"/api/v1/periode":                       periodeBody,
	}
	body, ok := bodies[path]
	if !ok {
		return fmt.Errorf("stubReader: no body for %s", path)
	}
	return json.Unmarshal([]byte(body), out)
}

func systemEvent(orgID string) audit.Event {
	return audit.Event{Category: audit.CategoryAdministration, Action: "iam.permission.registered",
		Outcome: audit.OutcomeSuccess, ActorType: audit.ActorSystem, OrganizationID: orgID, Channel: "system"}
}

// report names one endpoint and the permission that opens it.
type report struct {
	path       string
	permission string
}

var reports = []report{
	{"/api/v1/accounting/neraca?year=2026&month=11", PermNeracaRead},
	{"/api/v1/accounting/laba-rugi?year=2026&month=11", PermLabaRugiRead},
	{"/api/v1/accounting/neraca-saldo?year=2026&month=11", PermNeracaSaldoRead},
	{"/api/v1/accounting/neraca-lajur?year=2026&month=11", PermNeracaLajurRead},
	{"/api/v1/accounting/cash-flow?year=2026&month=11", PermCashFlowRead},
	{"/api/v1/accounting/buku-besar?year=2026&month=11&account_id=3", PermBukuBesarRead},
	{"/api/v1/accounting/buku-besar/akun?year=2026&month=11", PermBukuBesarRead},
	{"/api/v1/accounting/buku-pembantu?year=2026&month=11&account_id=3", PermBukuPembantuRead},
	{"/api/v1/accounting/buku-pembantu/pilihan", PermBukuPembantuRead},
	{"/api/v1/accounting/piutang", PermPiutangRead},
	{"/api/v1/accounting/hutang", PermHutangRead},
	{"/api/v1/accounting/pemetaan/penjamin", PermPemetaanPenjaminRead},
	{"/api/v1/accounting/pemetaan/debitur", PermPemetaanDebiturRead},
	{"/api/v1/accounting/periode", PermPeriodeRead},
	{"/api/v1/accounting/aging?type=receivable", PermAgingRead},
	{"/api/v1/accounting/akun", PermAkunRead},
	{"/api/v1/accounting/billing", PermBillingRead},
	{"/api/v1/accounting/billing/pilihan", PermBillingRead},
	{"/api/v1/accounting/banding-billing", PermBandingRead},
}

func TestPGAccountingPermissionsAndAudit(t *testing.T) {
	rtURL, adminURL := os.Getenv("HMS_TEST_DATABASE_URL"), os.Getenv("HMS_TEST_ADMIN_DATABASE_URL")
	if rtURL == "" || adminURL == "" {
		t.Skip("HMS_TEST_DATABASE_URL / HMS_TEST_ADMIN_DATABASE_URL not set")
	}
	ctx := context.Background()
	rt, err := pgxpool.New(ctx, rtURL)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { rt.Close(); admin.Close() })

	b := make([]byte, 4)
	_, _ = rand.Read(b)
	tag := strings.ToUpper(hex.EncodeToString(b))
	org, err := tenancy.Ensure(ctx, rt, tenancy.Setup{OrganizationCode: "A" + tag, OrganizationName: "Accounting test",
		FacilityCode: "A" + tag + "-F", FacilityName: "Facility", Timezone: "Asia/Jakarta"})
	if err != nil {
		t.Fatal(err)
	}

	store := iam.NewPgStore(rt)
	if _, err := store.SyncPermissions(ctx, append(append([]iam.PermissionDef{}, iam.Registry...), Permissions...),
		systemEvent(org.OrganizationID)); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := iam.NewService(store, staff{}, iam.Options{OrganizationID: org.OrganizationID, FacilityID: org.FacilityID,
		IdleTimeout: 15 * time.Minute, AbsoluteTTL: time.Hour,
		Lockout: iam.LockoutPolicy{Failures: 5, Window: time.Minute, Duration: time.Minute}, Logger: logger})
	origin, _ := url.Parse("https://hms.test.invalid")
	ih := iam.NewHandler(svc, iam.HTTPOptions{PublicOrigin: origin, SecureCookies: true, SignInPerIP: 100})
	mux := http.NewServeMux()
	ih.Register(mux)
	NewHandler(stubReader{}, store, ih, logger).Register(mux)
	srv := httptest.NewServer(httpx.Middleware(logger, mux))
	t.Cleanup(srv.Close)

	signIn := func(login string) (string, *http.Cookie) {
		req, _ := http.NewRequest("POST", srv.URL+"/api/v1/auth/sign-in",
			strings.NewReader(fmt.Sprintf(`{"user_id":%q,"password":"pw"}`, login)))
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil || resp.StatusCode != 200 {
			t.Fatalf("sign-in %s: %v %v", login, err, resp)
		}
		defer resp.Body.Close()
		var body struct {
			User struct{ ID string } `json:"user"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&body)
		return body.User.ID, resp.Cookies()[0]
	}

	get := func(c *http.Cookie, path string) (int, string) {
		req, _ := http.NewRequest("GET", srv.URL+path, nil)
		req.AddCookie(c)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	roles := 0
	grant := func(userID string, perms ...string) {
		roles++
		var roleID string
		if err := rt.QueryRow(ctx, `INSERT INTO iam.roles (code,name) VALUES ($1, 'Accounting test') RETURNING id::text`,
			"at-"+strings.ToLower(tag)+"-"+fmt.Sprint(roles)).Scan(&roleID); err != nil {
			t.Fatal(err)
		}
		for _, p := range perms {
			if _, err := rt.Exec(ctx, `INSERT INTO iam.role_permissions (role_id, permission_code) VALUES ($1::uuid, $2)`,
				roleID, p); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := rt.Exec(ctx, `INSERT INTO iam.role_assignments (user_id, role_id, organization_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
			userID, roleID, org.OrganizationID); err != nil {
			t.Fatal(err)
		}
	}

	// A signed-in session with no permission at all reaches none of them.
	userID, c := signIn("ACC" + tag)
	for _, r := range reports {
		if s, _ := get(c, r.path); s != 403 {
			t.Errorf("%s without permission: %d", r.path, s)
		}
	}

	// One permission opens one report and nothing else. This is the whole reason the permissions are granted one
	// by one rather than as a single accounting.read: whoever may see the balance sheet must not thereby see
	// ageing, which names counterparties and what each of them owes.
	grant(userID, PermNeracaRead)
	for _, r := range reports {
		s, body := get(c, r.path)
		want := 403
		if r.permission == PermNeracaRead {
			want = 200
		}
		if s != want {
			t.Errorf("%s with only %s: got %d, want %d (%s)", r.path, PermNeracaRead, s, want, body)
		}
	}

	// Every read left a trail. Checked through the admin pool because the runtime role may not read audit events
	// back — it appends only.
	var n int
	if err := admin.QueryRow(ctx,
		`SELECT count(*) FROM audit.audit_events WHERE organization_id = $1::uuid AND action = 'accounting.neraca.read'`,
		org.OrganizationID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("audit events for the one allowed read: %d", n)
	}

	// A second session holding every permission reads them all, and each leaves its own action.
	user2, c2 := signIn("ACCB" + tag)
	// Deduplicated: two endpoints share the ledger's permission — the ledger itself and the account picker it
	// needs — and role_permissions is keyed on (role, permission), so granting it twice is a constraint error.
	all := make([]string, 0, len(reports))
	seen := map[string]bool{}
	for _, r := range reports {
		if seen[r.permission] {
			continue
		}
		seen[r.permission] = true
		all = append(all, r.permission)
	}
	grant(user2, all...)

	for _, r := range reports {
		if s, body := get(c2, r.path); s != 200 {
			t.Errorf("%s with every permission: %d (%s)", r.path, s, body)
		}
	}

	for _, r := range reports {
		var m int
		if err := admin.QueryRow(ctx,
			`SELECT count(*) FROM audit.audit_events WHERE organization_id = $1::uuid AND action = $2`,
			org.OrganizationID, r.permission).Scan(&m); err != nil {
			t.Fatal(err)
		}
		if m == 0 {
			t.Errorf("%s: no audit event with action %s", r.path, r.permission)
		}
	}
}
