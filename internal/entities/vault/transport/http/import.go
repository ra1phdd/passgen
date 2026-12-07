package http

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"errors"
	"io"
	"net/http"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const importPath = "/api/vault/import"
const importSnapshotHeader = "X-Vault-Import-Snapshot"

// 32 MiB fits 16 MiB of nonce+ciphertext encoded as base64url, plus per-row JSON
// overhead and escaping even for maximum-length IDs on all 10,000 rows.
const maxVaultImportBody = 32 << 20

var errInvalidVaultImport = errors.New("invalid encrypted vault backup")
var errDuplicateImportID = errors.New("duplicate record id")
var errVaultImportLimit = errors.New("vault backup exceeds batch limits")

type vaultImporter interface {
	ImportItems(ctx context.Context, userID string, batch sqlite.VaultImportBatch) (sqlite.VaultImportResult, error)
}

func (h *Handler) importVault(w http.ResponseWriter, r *http.Request, userID string) {
	if r.ContentLength > maxVaultImportBody {
		writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
		return
	}
	var snapshot *[sha256.Size]byte
	if values := r.Header.Values(importSnapshotHeader); len(values) != 0 {
		if len(values) != 1 || len(values[0]) != base64.RawURLEncoding.EncodedLen(sha256.Size) {
			writeError(w, http.StatusBadRequest, "invalid vault import snapshot")
			return
		}
		digest, err := base64.RawURLEncoding.Strict().DecodeString(values[0])
		if err != nil || len(digest) != sha256.Size {
			writeError(w, http.StatusBadRequest, "invalid vault import snapshot")
			return
		}
		snapshot = new([sha256.Size]byte(digest))
	}
	items, err := decodeVaultImport(http.MaxBytesReader(w, r.Body, maxVaultImportBody))
	switch {
	case errors.Is(err, errVaultImportLimit):
		writeError(w, http.StatusRequestEntityTooLarge, err.Error())
		return
	case err != nil:
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	result, err := h.importer.ImportItems(r.Context(), userID, sqlite.VaultImportBatch{Items: items, Snapshot: snapshot})
	switch {
	case errors.Is(err, sqlite.ErrVaultImportSnapshotChanged):
		writeErrorCode(w, http.StatusConflict, "vault_import_snapshot_changed", "Vault changed; reload it before importing again")
	case errors.Is(err, sqlite.ErrVaultFull):
		writeError(w, http.StatusForbidden, "vault is full")
	case err != nil:
		writeVaultUnavailable(w, r, "import vault", err)
	default:
		writeJSON(w, http.StatusOK, result)
	}
}

func decodeVaultImport(body io.Reader) ([]sqlite.Item, error) {
	decoder := jsontext.NewDecoder(body)
	for _, expected := range []jsontext.Kind{jsontext.KindBeginObject, jsontext.KindString, jsontext.KindBeginArray} {
		token, err := decoder.ReadToken()
		if err != nil {
			return nil, importJSONError(err)
		}
		if token.Kind() != expected || (expected == jsontext.KindString && token.String() != "items") {
			return nil, errInvalidVaultImport
		}
	}

	items := make([]sqlite.Item, 0)
	seen := make(map[string]struct{})
	encryptedBytes := 0
	for decoder.PeekKind() == jsontext.KindBeginObject {
		if len(items) == sqlite.MaxVaultItems {
			return nil, errVaultImportLimit
		}
		var row encryptedItemDTO
		if err := json.UnmarshalDecode(decoder, &row, json.RejectUnknownMembers(true)); err != nil {
			return nil, importJSONError(err)
		}
		if !validItemID(row.ID) {
			return nil, errors.New("invalid record id")
		}
		if _, duplicate := seen[row.ID]; duplicate {
			return nil, errDuplicateImportID
		}
		maxCiphertextSize := sqlite.MaxVaultCiphertextSize
		if sqlite.IsSavedVaultItemID(row.ID) {
			maxCiphertextSize = sqlite.MaxSavedVaultCiphertextSize
		}
		item, err := row.decode(maxCiphertextSize)
		if err != nil {
			return nil, err
		}
		encryptedBytes += len(item.Nonce) + len(item.Ciphertext)
		if encryptedBytes > sqlite.MaxVaultEncryptedBytes {
			return nil, errVaultImportLimit
		}
		seen[row.ID] = struct{}{}
		items = append(items, item)
	}

	for _, expected := range []jsontext.Kind{jsontext.KindEndArray, jsontext.KindEndObject} {
		token, err := decoder.ReadToken()
		if err != nil {
			return nil, importJSONError(err)
		}
		if token.Kind() != expected {
			return nil, errInvalidVaultImport
		}
	}
	if _, err := decoder.ReadToken(); !errors.Is(err, io.EOF) {
		return nil, importJSONError(err)
	}
	return items, nil
}

// Do not return parser diagnostics, which may contain attacker-controlled input.
func importJSONError(err error) error {
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return err
	}
	return errInvalidVaultImport
}
