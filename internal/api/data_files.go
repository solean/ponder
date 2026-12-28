package api

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
)

// deleteAllConfirmation must be sent in the delete request body, so a stray
// or replayed POST can't wipe the database.
const deleteAllConfirmation = "delete all data"

var databaseFileFilters = []FileFilter{
	{DisplayName: "Ponder backups (*.db)", Pattern: "*.db;*.sqlite;*.sqlite3"},
	{DisplayName: "All files", Pattern: "*"},
}

var exportDatasetNames = map[string]string{
	db.ExportMatches: "matches",
	db.ExportDrafts:  "draft picks",
	db.ExportEconomy: "economy",
}

func dataFileDate() string {
	return time.Now().Format("2006-01-02")
}

// requireDataFileRequest checks what every data-file endpoint needs: runtime
// controls, POST, and (when native) the desktop shell's dialogs.
func (s *Server) requireDataFileRequest(w http.ResponseWriter, r *http.Request, needsDesktop bool) bool {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return false
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return false
	}
	if needsDesktop && s.desktop == nil {
		writeError(w, http.StatusBadRequest, "file dialogs are only available in the desktop app")
		return false
	}
	return true
}

// writeDataFileError reports the problems users can fix (a wrong or damaged
// file) as bad requests with their message, and anything else as internal.
func writeDataFileError(w http.ResponseWriter, action string, err error) {
	var newer *db.NewerSchemaError
	switch {
	case errors.Is(err, db.ErrNotPonderBackup),
		errors.Is(err, db.ErrBackupDamaged),
		errors.Is(err, db.ErrSameFileAsDatabase),
		errors.As(err, &newer):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeInternalError(w, action, err)
	}
}

func (s *Server) handleRuntimeDataBackup(w http.ResponseWriter, r *http.Request) {
	if !s.requireDataFileRequest(w, r, true) {
		return
	}
	path, err := s.desktop.ChooseSavePath(FileDialog{
		Title:       "Back up Ponder data",
		ButtonText:  "Back Up",
		DefaultName: "Ponder backup " + dataFileDate() + ".db",
		Filters:     databaseFileFilters,
	})
	if err != nil {
		writeInternalError(w, "open the save dialog", err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, appstate.DataFileResult{Status: s.appState.Status()})
		return
	}
	result, err := s.appState.BackupDatabase(r.Context(), path)
	if err != nil {
		writeDataFileError(w, "save the backup", err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRuntimeDataRestore(w http.ResponseWriter, r *http.Request) {
	if !s.requireDataFileRequest(w, r, true) {
		return
	}
	path, err := s.desktop.ChooseOpenPath(FileDialog{
		Title:      "Restore Ponder data from a backup",
		ButtonText: "Restore",
		Filters:    databaseFileFilters,
	})
	if err != nil {
		writeInternalError(w, "open the file dialog", err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, appstate.DataFileResult{Status: s.appState.Status()})
		return
	}
	result, err := s.appState.RestoreDatabase(r.Context(), path)
	if err != nil {
		writeDataFileError(w, "restore the backup", err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRuntimeDataDelete(w http.ResponseWriter, r *http.Request) {
	if !s.requireDataFileRequest(w, r, false) {
		return
	}
	payload := struct {
		Confirm string `json:"confirm"`
	}{}
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return
	}
	if payload.Confirm != deleteAllConfirmation {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("confirm must be %q", deleteAllConfirmation))
		return
	}
	result, err := s.appState.DeleteAllData(r.Context())
	if err != nil {
		writeDataFileError(w, "delete the data", err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// handleRuntimeDataExport saves an export through a native save dialog (POST,
// desktop app) or sends it as a download (GET, headless serve mode, where
// there is no dialog to show).
func (s *Server) handleRuntimeDataExport(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	switch r.Method {
	case http.MethodGet:
		s.downloadExport(w, r)
		return
	case http.MethodPost:
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requireDataFileRequest(w, r, true) {
		return
	}
	payload := struct {
		Dataset string `json:"dataset"`
		Format  string `json:"format"`
	}{}
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return
	}
	if !db.ValidExport(payload.Dataset, payload.Format) {
		writeError(w, http.StatusBadRequest, "dataset must be matches, drafts, or economy, and format csv or json")
		return
	}
	filter := FileFilter{DisplayName: "CSV (*.csv)", Pattern: "*.csv"}
	if payload.Format == db.ExportJSON {
		filter = FileFilter{DisplayName: "JSON (*.json)", Pattern: "*.json"}
	}
	path, err := s.desktop.ChooseSavePath(FileDialog{
		Title:       "Export " + exportDatasetNames[payload.Dataset],
		ButtonText:  "Export",
		DefaultName: exportFileName(payload.Dataset, payload.Format),
		Filters:     []FileFilter{filter},
	})
	if err != nil {
		writeInternalError(w, "open the save dialog", err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, appstate.DataFileResult{Status: s.appState.Status()})
		return
	}
	result, err := s.appState.ExportData(r.Context(), payload.Dataset, payload.Format, path)
	if err != nil {
		writeInternalError(w, "export "+exportDatasetNames[payload.Dataset], err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) downloadExport(w http.ResponseWriter, r *http.Request) {
	dataset := strings.TrimSpace(r.URL.Query().Get("dataset"))
	format := strings.TrimSpace(r.URL.Query().Get("format"))
	if !db.ValidExport(dataset, format) {
		writeError(w, http.StatusBadRequest, "dataset must be matches, drafts, or economy, and format csv or json")
		return
	}
	contentType := "text/csv; charset=utf-8"
	if format == db.ExportJSON {
		contentType = "application/json"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", exportFileName(dataset, format)))
	w.Header().Set("Cache-Control", "no-store")
	if _, err := s.store.Export(r.Context(), dataset, format, w); err != nil {
		// Headers are gone; all that's left is to cut the download short.
		log.Printf("export %s download: %v", dataset, err)
	}
}

func exportFileName(dataset, format string) string {
	return fmt.Sprintf("Ponder %s %s.%s", exportDatasetNames[dataset], dataFileDate(), format)
}
