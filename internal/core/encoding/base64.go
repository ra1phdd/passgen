package encoding

import (
	"encoding/base64"
	"errors"
)

var ErrInvalidBase64 = errors.New("invalid base64 encoding")

// DecodeRawURL decodes base64url without padding.
func DecodeRawURL(value string) ([]byte, error) {
	if value == "" {
		return nil, errors.New("empty base64 string")
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil, ErrInvalidBase64
	}
	return decoded, nil
}

// EncodeRawURL encodes to base64url without padding.
func EncodeRawURL(value []byte) string {
	return base64.RawURLEncoding.EncodeToString(value)
}
