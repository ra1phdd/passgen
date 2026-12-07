package http

import (
	"context"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
)

const (
	vaultMasterStartPath  = "/api/auth/vault-import/start"
	vaultMasterFinishPath = "/api/auth/vault-import/finish"
	vaultImportPath       = "/api/vault/import"
	vaultImportHeader     = "X-Vault-Import-Proof"
	maxVaultMasterBody    = 2048
)

// Keep the vault-import proof capability separate from login and session ports.
type vaultMasterAuth interface {
	StartVaultMasterProof(ctx context.Context, message []byte) (string, []byte, error)
	FinishVaultMasterProof(ctx context.Context, proof service.VaultMasterProof) (service.VaultMasterConfirmation, error)
	ConsumeVaultImportGrant(ctx context.Context, grant string) error
}

var _ vaultMasterAuth = (*service.Service)(nil)

func (h *Handler) vaultMasterStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Message string `json:"message"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxVaultMasterBody)
	if !decodeJSON(w, r, &req) {
		return
	}
	message, err := encoding.DecodeRawURL(req.Message)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: message must be valid base64")
		return
	}
	auth, ok := h.auth.(vaultMasterAuth)
	if !ok {
		writeVaultMasterError(w, r, service.ErrInfrastructure)
		return
	}
	transaction, response, err := auth.StartVaultMasterProof(r.Context(), message)
	if err != nil {
		writeVaultMasterError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"transaction": transaction, "message": encoding.EncodeRawURL(response)})
}

func (h *Handler) vaultMasterFinish(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxVaultMasterBody)
	var req loginFinishRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	id, err := uuid.Parse(req.Transaction)
	if err != nil || id.String() != req.Transaction {
		writeError(w, http.StatusBadRequest, "invalid transaction")
		return
	}
	message, err := encoding.DecodeRawURL(req.Message)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: message must be valid base64")
		return
	}
	auth, ok := h.auth.(vaultMasterAuth)
	if !ok {
		writeVaultMasterError(w, r, service.ErrInfrastructure)
		return
	}
	result, err := auth.FinishVaultMasterProof(r.Context(), service.VaultMasterProof{Transaction: req.Transaction, Message: message})
	if err != nil {
		writeVaultMasterError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"user_id": result.UserID, "envelope": encoding.EncodeRawURL(result.Envelope), "grant": result.Grant})
}

func (h *Handler) authorizeVaultImport(w http.ResponseWriter, r *http.Request) bool {
	auth, ok := h.auth.(vaultMasterAuth)
	if !ok {
		writeVaultMasterError(w, r, service.ErrInfrastructure)
		return false
	}
	grants := r.Header.Values(vaultImportHeader)
	if len(grants) == 1 {
		err := auth.ConsumeVaultImportGrant(r.Context(), grants[0])
		if err == nil {
			return true
		}
		if !errors.Is(err, service.ErrUnauthorized) {
			writeVaultMasterError(w, r, err)
			return false
		}
	}
	writeErrorCode(w, http.StatusForbidden, "vault_import_proof_required", "Подтвердите текущий мастер-пароль для импорта резервной копии")
	return false
}

func writeVaultMasterError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, service.ErrInfrastructure):
		writeAuthUnavailable(w, r, "vault import master proof", err)
	case errors.Is(err, service.ErrVaultMasterMFA):
		writeErrorCode(w, http.StatusForbidden, "mfa_reauthentication_required", "Войдите заново с двухфакторной аутентификацией")
	case errors.Is(err, service.ErrVaultMasterRateLimit):
		writeErrorCode(w, http.StatusTooManyRequests, "rate_limit_exceeded", "rate limit exceeded")
	default:
		writeErrorCode(w, http.StatusUnauthorized, "vault_master_proof_invalid", "Не удалось подтвердить текущий мастер-пароль")
	}
}
