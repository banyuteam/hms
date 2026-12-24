package accounting

import (
	"encoding/json"
	"fmt"
	"sort"
)

// Kind is how a contract and a response disagree. The three differ in how loudly they fail, and the quiet ones
// are the expensive ones.
type Kind int

const (
	// Unknown: the server sends a field this package does not know. The reader uses DisallowUnknownFields, so
	// the WHOLE response is discarded and the endpoint answers 503. Loud, immediate, cheap to find.
	Unknown Kind = iota
	// Missing: this package expects a field the server does not send. It arrives as a zero value, no error is
	// raised, every test stays green, and an empty column appears where a figure belongs.
	Missing
	// Flat: the server sends null and this package answers with a value. "There is no answer" becomes "the
	// answer is nothing" — which in a ledger is a different and entirely plausible statement.
	Flat
)

// Finding is one disagreement, named by its path in the document. Paths only: no values are carried, so a report
// can be pasted into a chat or an issue without leaking a patient, a counterparty or an amount.
type Finding struct {
	Path string
	Kind Kind
}

func (f Finding) String() string {
	switch f.Kind {
	case Unknown:
		return fmt.Sprintf("UNKNOWN   %s — sent by the server, not in the contract; the whole response is discarded (503)", f.Path)
	case Missing:
		return fmt.Sprintf("MISSING   %s — in the contract, not sent; arrives as a zero value with no error", f.Path)
	default:
		return fmt.Sprintf("FLATTENED %s — null from the server, a value from us", f.Path)
	}
}

// walk records every key path in a JSON document and whether every value seen at that path was null.
//
// Array elements are merged rather than indexed. A field absent from one row and present in another counts as
// present, and a path is "all null" only if it was null in every row that had it — the question being what the
// contract can carry, not what one row happened to hold.
func walk(v any, path string, allNull map[string]bool) {
	switch t := v.(type) {
	case map[string]any:
		for k, child := range t {
			p := k
			if path != "" {
				p = path + "." + k
			}
			previous, had := allNull[p]
			allNull[p] = (!had || previous) && child == nil
			walk(child, p, allNull)
		}
	case []any:
		for _, child := range t {
			walk(child, path+"[]", allNull)
		}
	}
}

func paths(b []byte) (map[string]bool, error) {
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, err
	}
	allNull := map[string]bool{}
	walk(v, "", allNull)
	return allNull, nil
}

// Diff compares what the accounting application sent against what this package would answer with after decoding
// it — the decoded value marshalled again, which is exactly what the handler writes to the client.
//
// Comparing the two renderings rather than reading the struct by reflection is deliberate: it measures the answer
// that actually reaches a reader, including whatever the json tags, pointers and omitted fields do to it.
func Diff(raw []byte, decoded any) ([]Finding, error) {
	server, err := paths(raw)
	if err != nil {
		return nil, fmt.Errorf("the server's response is not valid JSON: %w", err)
	}
	out, err := json.Marshal(decoded)
	if err != nil {
		return nil, fmt.Errorf("the decoded value cannot be written back: %w", err)
	}
	ours, err := paths(out)
	if err != nil {
		return nil, err
	}

	var found []Finding
	for p, serverNull := range server {
		ourNull, have := ours[p]
		switch {
		case !have:
			found = append(found, Finding{p, Unknown})
		case serverNull && !ourNull:
			found = append(found, Finding{p, Flat})
		}
	}
	for p := range ours {
		if _, have := server[p]; !have {
			found = append(found, Finding{p, Missing})
		}
	}
	sort.Slice(found, func(i, j int) bool {
		if found[i].Kind != found[j].Kind {
			return found[i].Kind < found[j].Kind
		}
		return found[i].Path < found[j].Path
	})
	return found, nil
}
