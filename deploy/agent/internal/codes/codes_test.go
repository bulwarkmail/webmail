package codes

import "testing"

// The list is the contract with the console: every code appears once.
func TestAllUnique(t *testing.T) {
	seen := map[Code]bool{}
	for _, c := range All {
		if seen[c.Code] {
			t.Fatalf("%s listed twice", c.Code)
		}
		if c.Meaning == "" {
			t.Fatalf("%s has no meaning", c.Code)
		}
		seen[c.Code] = true
	}
}
