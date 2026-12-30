package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"hms/services/accounting"
	"hms/services/core/config"
	accountingintegration "hms/services/integrations/accounting"
)

// checkAccountingContracts asks the accounting application for every report this service reads and compares the
// answer against the structs that receive it.
//
// It exists because the tests cannot do this. A fixture is written from this side, so it can only ever contain
// what this side already knows, and it will never hold the field that breaks us. On 23 December the ageing
// contract was found four fields out of date, having answered 503 to every real request since it was written,
// with every test green. On 24 December two balances that the books send as null were found arriving as zero.
// Both were found by reading the other side's source by hand. This command does that comparison on demand, and
// against the running system rather than against a copy of it.
//
// Three disagreements are reported. A field we do not know discards the whole response (503). A field we expect
// and no longer receive arrives as a zero value in silence. A null answered with a value turns "there is no
// answer" into "the answer is nothing". The first is loud and the other two are not, which is why they are worth
// a command of their own.
//
// It prints paths and counts. No value from any response is printed, so a report can be pasted into a chat or an
// issue without carrying a patient, a counterparty or an amount with it.
func checkAccountingContracts(ctx context.Context, lookup config.Lookup, args []string) error {
	fs := flag.NewFlagSet("check-accounting-contracts", flag.ContinueOnError)
	year := fs.Int("year", 0, "period year to ask for (default: last month's year)")
	month := fs.Int("month", 0, "period month to ask for (default: last month)")
	accountID := fs.String("account-id", "", "account id for the ledger report; without it that one is skipped")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *year == 0 || *month == 0 {
		// Last month rather than this one: a period still being posted to can be legitimately empty, and an
		// empty report has no rows, and rows are where the awkward fields live.
		t := time.Now().AddDate(0, -1, 0)
		if *year == 0 {
			*year = t.Year()
		}
		if *month == 0 {
			*month = int(t.Month())
		}
	}
	if *year < 2000 || *year > 2100 || *month < 1 || *month > 12 {
		return errors.New("-year must be 2000-2100 and -month 1-12")
	}

	cfg, err := config.Load(lookup)
	if err != nil {
		return err
	}
	client := accountingintegration.NewClient(cfg.Accounting)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()

	period := url.Values{"year": {strconv.Itoa(*year)}, "month": {strconv.Itoa(*month)}}

	// The same upstream paths and parameters the handler uses. Kept in one list so the command can be read
	// against the handler side by side; a path that drifts here is itself worth noticing.
	type contract struct {
		name  string
		path  string
		query url.Values
		into  func() any
	}
	contracts := []contract{
		{"neraca", "/api/v1/laporan/neraca", period, func() any { return new(accounting.BalanceSheet) }},
		{"laba-rugi", "/api/v1/laporan/laba-rugi", period, func() any { return new(accounting.IncomeStatement) }},
		{"neraca-saldo", "/api/v1/laporan/neraca-saldo", period, func() any { return new(accounting.TrialBalance) }},
		{"neraca-lajur", "/api/v1/laporan/neraca-lajur", period, func() any { return new(accounting.Worksheet) }},
		{"cash-flow", "/api/v1/laporan/cash-flow", period, func() any { return new(accounting.CashFlow) }},
		{"akun", "/api/v1/akun", nil, func() any { return new(accounting.ChartOfAccounts) }},
		// "lolos" takes lolos, ditolak or semua — not a boolean. The first run of this command sent "1" and
		// got a 422, which is the command being wrong rather than the contract, and worth the comment.
		{"billing", "/api/v1/billing", url.Values{
			"lolos": {"lolos"}, "halaman": {"1"}, "per_halaman": {"25"},
		}, func() any { return new(accounting.BillingList) }},
		{"billing/pilihan", "/api/v1/billing/pilihan", nil, func() any { return new(accounting.BillingFilters) }},
		{"piutang", "/api/v1/piutang", url.Values{
			"halaman": {"1"}, "per_halaman": {"25"},
		}, func() any { return new(accounting.Receivables) }},
		{"hutang", "/api/v1/hutang", url.Values{
			"halaman": {"1"}, "per_halaman": {"25"},
		}, func() any { return new(accounting.Payables) }},
		{"pemetaan/penjamin", "/api/v1/pemetaan/penjamin", nil,
			func() any { return new(accounting.PayerMappings) }},
		{"pemetaan/debitur", "/api/v1/pemetaan/debitur", url.Values{
			"halaman": {"1"}, "per_halaman": {"25"},
		}, func() any { return new(accounting.DebtorMappings) }},
		{"periode", "/api/v1/periode", nil, func() any { return new(accounting.PeriodStates) }},
		{"banding-billing", "/api/v1/laporan/banding-billing",
			url.Values{"year": {strconv.Itoa(*year)}}, func() any { return new(accounting.BandingBilling) }},
		{"aging/piutang", "/api/v1/laporan/aging",
			url.Values{"type": {"receivable"}}, func() any { return new(accounting.Ageing) }},
		{"aging/hutang", "/api/v1/laporan/aging",
			url.Values{"type": {"payable"}}, func() any { return new(accounting.Ageing) }},
	}
	contracts = append(contracts, contract{
		"buku-pembantu/pilihan", "/api/v1/laporan/buku-pembantu/pilihan", nil,
		func() any { return new(accounting.SubsidiaryAccounts) },
	})
	if *accountID != "" {
		contracts = append(contracts,
			contract{
				"buku-besar", "/api/v1/laporan/buku-besar",
				url.Values{"account_id": {*accountID}}, func() any { return new(accounting.Ledger) },
			},
			contract{
				"buku-pembantu", "/api/v1/laporan/buku-pembantu",
				url.Values{"account_id": {*accountID}}, func() any { return new(accounting.Subsidiary) },
			},
		)
	}

	fmt.Printf("accounting contracts, period %d-%02d\n\n", *year, *month)
	var disagreed, failed int
	for _, c := range contracts {
		// json.RawMessage keeps the bytes as they arrived. DisallowUnknownFields does not apply to it, so a
		// response this service currently refuses is still fetched and still gets compared — which is the
		// case most worth seeing.
		var raw json.RawMessage
		if err := client.Get(ctx, c.path, c.query, &raw); err != nil {
			fmt.Printf("%-16s could not be read: %v\n", c.name, err)
			failed++
			continue
		}

		into := c.into()
		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.UseNumber() // as the reader does, so this decode behaves the same way the live one does
		dec.DisallowUnknownFields()
		strict := dec.Decode(into)
		if strict != nil {
			// Decode leniently so the field list is still comparable; the strict error says what would
			// happen in production, and the findings below say which fields caused it.
			if err := json.Unmarshal(raw, into); err != nil {
				fmt.Printf("%-16s cannot be decoded at all: %v\n", c.name, err)
				failed++
				continue
			}
		}

		findings, err := accountingintegration.Diff(raw, into)
		if err != nil {
			fmt.Printf("%-16s %v\n", c.name, err)
			failed++
			continue
		}
		if len(findings) == 0 {
			fmt.Printf("%-16s matches\n", c.name)
			continue
		}
		disagreed++
		fmt.Printf("%-16s %d finding(s)", c.name, len(findings))
		if strict != nil {
			fmt.Printf("  — THIS ENDPOINT CURRENTLY ANSWERS 503")
		}
		fmt.Println()
		for _, f := range findings {
			fmt.Println("    ", f)
		}
	}

	fmt.Println()
	switch {
	case failed > 0:
		return fmt.Errorf("%d contract(s) could not be read and %d disagree", failed, disagreed)
	case disagreed > 0:
		return fmt.Errorf("%d contract(s) disagree with the accounting application", disagreed)
	}
	fmt.Println("every contract matches.")
	return nil
}
