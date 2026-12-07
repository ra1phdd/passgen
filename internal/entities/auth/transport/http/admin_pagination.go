package http

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const adminDefaultLimit = 50

type adminCursor struct {
	Resource string `json:"resource"`
	Key      string `json:"key"`
	ID       string `json:"id,omitempty"`
}

func readAdminPage(w http.ResponseWriter, r *http.Request, resource string) (sqlite.AdminPage, bool) {
	var page sqlite.AdminPage
	page.Limit = adminDefaultLimit
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid pagination query")
		return page, false
	}
	if limits, present := query["limit"]; present {
		if len(limits) == 1 {
			page.Limit, err = strconv.Atoi(limits[0])
		}
		if len(limits) != 1 || err != nil || page.Limit < 1 || page.Limit > sqlite.AdminPageMax {
			writeError(w, http.StatusBadRequest, "invalid page limit")
			return page, false
		}
	}
	if cursors, present := query["cursor"]; present {
		if len(cursors) != 1 {
			writeError(w, http.StatusBadRequest, "invalid page cursor")
			return page, false
		}
		position, ok := readAdminCursor(cursors[0], resource)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid page cursor")
			return page, false
		}
		page.After = position
	}
	return page, true
}

func readAdminCursor(value, resource string) (sqlite.AdminPosition, bool) {
	var position sqlite.AdminPosition
	if len(value) > 1024 {
		return position, false
	}
	data, err := base64.RawURLEncoding.DecodeString(value)
	var cursor adminCursor
	if err != nil || json.Unmarshal(data, &cursor) != nil || cursor.Resource != resource || cursor.Key == "" {
		return position, false
	}
	if resource == "users" {
		if cursor.ID != "" {
			return position, false
		}
	} else if _, err := time.Parse(time.RFC3339Nano, cursor.Key+"Z"); err != nil || cursor.ID == "" {
		return position, false
	}
	return sqlite.AdminPosition{Key: cursor.Key, ID: cursor.ID}, true
}

func writeAdminPage[T any](w http.ResponseWriter, resource string, items []T, next *sqlite.AdminPosition) {
	body := map[string]any{resource: items}
	if next != nil {
		data, err := json.Marshal(adminCursor{Resource: resource, Key: next.Key, ID: next.ID})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "cannot encode page cursor")
			return
		}
		body["next_cursor"] = base64.RawURLEncoding.EncodeToString(data)
	}
	writeJSON(w, http.StatusOK, body)
}
