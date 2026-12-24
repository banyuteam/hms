package accounting

import (
	"encoding/json"
	"strings"
	"testing"
)

type diffRow struct {
	Code    string       `json:"code"`
	Opening *json.Number `json:"opening_balance"`
	Debit   json.Number  `json:"debit_amount"`
}

type diffDoc struct {
	Period struct {
		Year int `json:"tahun"`
	} `json:"periode"`
	Rows []diffRow `json:"rows"`
}

// decode mirrors what the reader does: strict, and on failure still lenient enough to produce something to
// compare. A response that fails the strict decode is exactly the case worth reporting in full.
func decode(t *testing.T, raw string) diffDoc {
	t.Helper()
	var d diffDoc
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		if err := json.Unmarshal([]byte(raw), &d); err != nil {
			t.Fatalf("lenient decode: %v", err)
		}
	}
	return d
}

func TestDiff(t *testing.T) {
	for _, c := range []struct {
		name string
		raw  string
		want []Finding
	}{
		{
			name: "a response that matches reports nothing",
			raw:  `{"periode":{"tahun":2026},"rows":[{"code":"7.000","opening_balance":null,"debit_amount":12}]}`,
		},
		{
			name: "a field we do not know is the 503",
			raw:  `{"periode":{"tahun":2026},"rows":[{"code":"7.000","opening_balance":null,"debit_amount":12,"catatan":"x"}]}`,
			want: []Finding{{"rows[].catatan", Unknown}},
		},
		{
			name: "a field we expect and no longer receive is the quiet one",
			raw:  `{"periode":{"tahun":2026},"rows":[{"code":"7.000","opening_balance":null}]}`,
			want: []Finding{{"rows[].debit_amount", Missing}},
		},
		{
			// The defect found on 24 December: a null decoded into json.Number leaves "", which marshals as 0.
			name: "a null answered with a value",
			raw:  `{"periode":{"tahun":2026},"rows":[{"code":"7.000","opening_balance":null,"debit_amount":null}]}`,
			want: []Finding{{"rows[].debit_amount", Flat}},
		},
		{
			// Rows are merged, so a balance null in one row and present in another is not a disagreement.
			// Reporting per row would drown the real findings in noise on any real report.
			name: "rows are merged, not compared one by one",
			raw: `{"periode":{"tahun":2026},"rows":[` +
				`{"code":"a","opening_balance":null,"debit_amount":1},` +
				`{"code":"b","opening_balance":5,"debit_amount":2}]}`,
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := Diff([]byte(c.raw), decode(t, c.raw))
			if err != nil {
				t.Fatalf("Diff: %v", err)
			}
			if len(got) != len(c.want) {
				t.Fatalf("got %v, want %v", got, c.want)
			}
			for i := range got {
				if got[i] != c.want[i] {
					t.Errorf("finding %d: got %v, want %v", i, got[i], c.want[i])
				}
			}
		})
	}
}

func TestDiffRefusesAResponseThatIsNotJSON(t *testing.T) {
	// A sign-in page or a proxy error instead of the report: say so, rather than reporting every field missing.
	if _, err := Diff([]byte("<html>"), diffDoc{}); err == nil {
		t.Fatal("want an error for a response that is not JSON")
	}
}
