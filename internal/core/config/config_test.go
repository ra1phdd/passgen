package config

import "testing"

func TestValidateBasePathAgreesWithDeploymentMount(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		path  string
		valid bool
	}{
		{path: "", valid: true},
		{path: "/passgen", valid: true},
		{path: "/nested/item.v2", valid: true},
		{path: "/passgen/", valid: false},
		{path: "/nested//passgen", valid: false},
		{path: "/nested/../passgen", valid: false},
		{path: "/nested/custom path", valid: false},
	} {
		t.Run(tc.path, func(t *testing.T) {
			t.Parallel()
			cfg := defaults()
			cfg.BasePath = tc.path
			if err := cfg.Validate(); (err == nil) != tc.valid {
				t.Fatalf("Validate() = %v; want valid = %v", err, tc.valid)
			}
		})
	}
}
