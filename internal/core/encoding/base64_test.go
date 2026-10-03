package encoding

import (
	"errors"
	"testing"
)

func TestDecodeRawURL(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		input   string
		want    []byte
		wantErr bool
	}{
		{
			name:    "valid base64url",
			input:   "SGVsbG8gV29ybGQ",
			want:    []byte("Hello World"),
			wantErr: false,
		},
		{
			name:    "empty string",
			input:   "",
			want:    nil,
			wantErr: true,
		},
		{
			name:    "invalid base64",
			input:   "not-valid-base64!!!",
			want:    nil,
			wantErr: true,
		},
		{
			name:    "valid with url-safe chars",
			input:   "ab-_cQ",
			want:    []byte{0x69, 0xbf, 0xbf, 0x71},
			wantErr: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := DecodeRawURL(tt.input)
			if (err != nil) != tt.wantErr {
				t.Errorf("DecodeRawURL() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			if tt.wantErr && err != nil && !errors.Is(err, ErrInvalidBase64) && err.Error() != "empty base64 string" {
				t.Errorf("DecodeRawURL() unexpected error type = %v", err)
			}
			if !tt.wantErr && string(got) != string(tt.want) {
				t.Errorf("DecodeRawURL() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestEncodeRawURL(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		input []byte
		want  string
	}{
		{
			name:  "simple text",
			input: []byte("Hello World"),
			want:  "SGVsbG8gV29ybGQ",
		},
		{
			name:  "empty bytes",
			input: []byte{},
			want:  "",
		},
		{
			name:  "binary data",
			input: []byte{0x69, 0xbf, 0xbf, 0x71},
			want:  "ab-_cQ",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got := EncodeRawURL(tt.input)
			if got != tt.want {
				t.Errorf("EncodeRawURL() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestRoundTrip(t *testing.T) {
	t.Parallel()
	original := []byte("test data with special chars: !@#$%^&*()")
	encoded := EncodeRawURL(original)
	decoded, err := DecodeRawURL(encoded)
	if err != nil {
		t.Fatalf("DecodeRawURL() failed: %v", err)
	}
	if string(decoded) != string(original) {
		t.Errorf("Round trip failed: got %v, want %v", decoded, original)
	}
}
