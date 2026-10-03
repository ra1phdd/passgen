package service

import "testing"

// TestSymbolAlphabetConstant ensures the symbol alphabet matches the specification.
func TestSymbolAlphabetConstant(t *testing.T) {
	t.Parallel()
	const expected = "!@#$%^&*_-+="
	if SymbolAlphabet != expected {
		t.Errorf("SymbolAlphabet = %q, want %q", SymbolAlphabet, expected)
	}
}

// TestSymbolAlphabetLength verifies the alphabet has the expected number of symbols.
func TestSymbolAlphabetLength(t *testing.T) {
	t.Parallel()
	const expectedLength = 12
	if len(SymbolAlphabet) != expectedLength {
		t.Errorf("len(SymbolAlphabet) = %d, want %d", len(SymbolAlphabet), expectedLength)
	}
}

// TestSymbolAlphabetUniqueness ensures no duplicate characters.
func TestSymbolAlphabetUniqueness(t *testing.T) {
	t.Parallel()
	seen := make(map[rune]bool)
	for _, char := range SymbolAlphabet {
		if seen[char] {
			t.Errorf("SymbolAlphabet contains duplicate character: %c", char)
		}
		seen[char] = true
	}
}
