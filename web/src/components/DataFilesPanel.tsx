import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "../lib/api";
import { useFeatures } from "../lib/useFeatures";
import { APP_NAME } from "../lib/branding";
import { shortenHomePath } from "../lib/format";
import type { DataExportDataset, DataExportFormat, DataFileResult, RuntimeStatus } from "../lib/types";
import { ErrorState, rejectionReason } from "./ErrorState";
import { SettingRow } from "./SettingRow";

const runtimeStatusKey = ["runtime-status"] as const;

const datasetLabels: Record<DataExportDataset, string> = {
  matches: "Matches",
  drafts: "Draft picks",
  economy: "Economy",
};

const formatLabels: Record<DataExportFormat, string> = {
  csv: "CSV",
  json: "JSON",
};

/** A file the panel just wrote or read, with a button to show it in Finder. */
function DataFileLine({ label, path, canReveal }: { label: string; path: string; canReveal: boolean }) {
  const reveal = useMutation({ mutationFn: () => api.revealPath(path) });
  return (
    <span className="settings-data-file" role="status">
      {label}{" "}
      <code className="settings-path" title={path}>
        {shortenHomePath(path)}
      </code>
      {canReveal ? (
        <button type="button" className="settings-text-button" onClick={() => reveal.mutate()} disabled={reveal.isPending}>
          Show in Finder
        </button>
      ) : null}
      {reveal.error ? (
        <ErrorState size="inline" title="Couldn't show the file in Finder." detail={rejectionReason(reveal.error)} />
      ) : null}
    </span>
  );
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Backup, restore, export, and delete for the tracked data. Native save and
 * open dialogs need the desktop app; in a plain browser only export works, as
 * a download.
 */
export function DataFilesPanel({ status }: { status: RuntimeStatus }) {
  const { ai } = useFeatures();
  const queryClient = useQueryClient();
  const native = Boolean(status.capabilities?.pickFile);
  const canReveal = Boolean(status.capabilities?.reveal);
  const [dataset, setDataset] = useState<DataExportDataset>("matches");
  const [format, setFormat] = useState<DataExportFormat>("csv");
  const [confirming, setConfirming] = useState<"restore" | "delete" | null>(null);

  const keepStatus = (result: DataFileResult) => queryClient.setQueryData(runtimeStatusKey, result.status);
  // A restore or delete changes every page's data, so refetch all of it.
  const refreshEverything = (result: DataFileResult) => {
    keepStatus(result);
    void queryClient.invalidateQueries();
  };

  const backup = useMutation({ mutationFn: api.backupData, onSuccess: keepStatus });
  const exportData = useMutation({
    mutationFn: () => api.exportData(dataset, format),
    onSuccess: keepStatus,
  });
  const restore = useMutation({
    mutationFn: api.restoreData,
    onSuccess: (result) => {
      setConfirming(null);
      if (result.path) refreshEverything(result);
    },
  });
  const deleteAll = useMutation({
    mutationFn: api.deleteAllData,
    onSuccess: (result) => {
      setConfirming(null);
      refreshEverything(result);
    },
  });
  const busy = backup.isPending || restore.isPending || deleteAll.isPending;

  const confirm = (action: "restore" | "delete" | null) => {
    restore.reset();
    deleteAll.reset();
    setConfirming(action);
  };

  return (
    <>
      <SettingRow
        label="Back up"
        help={
          <>
            {native
              ? "Save a complete copy of your data. Arena keeps only its last two sessions of logs, so a backup is the only way to get older games back."
              : "Backups need the desktop app's save dialog."}
            {backup.data?.path ? <DataFileLine label="Saved to" path={backup.data.path} canReveal={canReveal} /> : null}
            {backup.error ? (
              <ErrorState size="inline" title="Couldn't save the backup." detail={rejectionReason(backup.error)} />
            ) : null}
          </>
        }
      >
        <button type="button" className="settings-button" onClick={() => backup.mutate()} disabled={!native || busy}>
          {backup.isPending ? "Backing up…" : "Back up…"}
        </button>
      </SettingRow>

      <SettingRow
        label="Restore from backup"
        help={
          <>
            {native
              ? "Replace all tracked data with a backup. Games played since the backup are read again from Arena's logs if they're still there."
              : "Restoring needs the desktop app's file dialog."}
            {restore.data?.path ? (
              <>
                <DataFileLine label="Restored from" path={restore.data.path} canReveal={canReveal} />
                {restore.data.safetyBackupPath ? (
                  <DataFileLine
                    label="Your previous data was saved to"
                    path={restore.data.safetyBackupPath}
                    canReveal={canReveal}
                  />
                ) : null}
              </>
            ) : null}
          </>
        }
      >
        <button
          type="button"
          className="settings-button"
          onClick={() => confirm("restore")}
          disabled={!native || busy || confirming === "restore"}
        >
          Restore…
        </button>
      </SettingRow>
      {confirming === "restore" ? (
        <div className="settings-confirm" role="group" aria-labelledby="settings-restore-confirm-title">
          <p>
            <strong id="settings-restore-confirm-title">Replace your data with a backup?</strong> Everything {APP_NAME}{" "}
            has tracked is replaced by the backup you choose next. A copy of the current data is saved in the backups
            folder first, and tracking pauses until the restore finishes.
          </p>
          {restore.error ? (
            <ErrorState size="inline" title="Couldn't restore the backup." detail={rejectionReason(restore.error)} />
          ) : null}
          <div className="settings-confirm-actions">
            <button type="button" className="settings-button" onClick={() => confirm(null)} disabled={busy} autoFocus>
              Cancel
            </button>
            <button type="button" className="settings-button settings-button--primary" onClick={() => restore.mutate()} disabled={busy}>
              {restore.isPending ? "Restoring…" : "Choose backup…"}
            </button>
          </div>
        </div>
      ) : null}

      <SettingRow
        label="Export"
        htmlFor="settings-export-dataset"
        help={
          <>
            One file per dataset, as a spreadsheet (CSV) or JSON. Draft picks list one row per pick; economy lists every
            inventory change.
            {exportData.data?.path ? (
              <DataFileLine
                label={`Exported ${plural(exportData.data.rows ?? 0, "row")} to`}
                path={exportData.data.path}
                canReveal={canReveal}
              />
            ) : null}
            {exportData.error ? (
              <ErrorState size="inline" title="Couldn't export the data." detail={rejectionReason(exportData.error)} />
            ) : null}
          </>
        }
      >
        <select
          id="settings-export-dataset"
          className="settings-select"
          value={dataset}
          onChange={(event) => setDataset(event.target.value as DataExportDataset)}
        >
          {Object.entries(datasetLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          className="settings-select"
          aria-label="Export format"
          value={format}
          onChange={(event) => setFormat(event.target.value as DataExportFormat)}
        >
          {Object.entries(formatLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {native ? (
          <button type="button" className="settings-button" onClick={() => exportData.mutate()} disabled={exportData.isPending}>
            {exportData.isPending ? "Exporting…" : "Export…"}
          </button>
        ) : (
          <a className="settings-button" href={api.exportDataURL(dataset, format)} download>
            Download
          </a>
        )}
      </SettingRow>

      <SettingRow
        label="Delete all data"
        help={
          <>
            Start fresh: clear every tracked match, game, deck, draft, and economy record. Settings stay.
            {deleteAll.data?.safetyBackupPath ? (
              <DataFileLine
                label="Data deleted. A copy was saved to"
                path={deleteAll.data.safetyBackupPath}
                canReveal={canReveal}
              />
            ) : null}
          </>
        }
      >
        <button
          type="button"
          className="settings-button settings-button--danger"
          onClick={() => confirm("delete")}
          disabled={busy || confirming === "delete"}
        >
          Delete all data…
        </button>
      </SettingRow>
      {confirming === "delete" ? (
        <div className="settings-confirm is-danger" role="group" aria-labelledby="settings-delete-confirm-title">
          <p>
            <strong id="settings-delete-confirm-title">Delete all tracked data?</strong> Matches, games, replays, decks,
            drafts, events, economy and rank history{ai ? ", and AI reviews" : ""} are removed. Games already read from Arena's logs
            aren't imported again; tracking picks up with your next game. A copy of the current data is saved in the
            backups folder first.
          </p>
          {deleteAll.error ? (
            <ErrorState size="inline" title="Couldn't delete the data." detail={rejectionReason(deleteAll.error)} />
          ) : null}
          {backup.data?.path ? <DataFileLine label="Backed up to" path={backup.data.path} canReveal={canReveal} /> : null}
          <div className="settings-confirm-actions">
            <button type="button" className="settings-button" onClick={() => confirm(null)} disabled={busy} autoFocus>
              Cancel
            </button>
            {native ? (
              <button type="button" className="settings-button" onClick={() => backup.mutate()} disabled={busy}>
                {backup.isPending ? "Backing up…" : "Back up first…"}
              </button>
            ) : null}
            <button
              type="button"
              className="settings-button settings-button--danger is-armed"
              onClick={() => deleteAll.mutate()}
              disabled={busy}
            >
              {deleteAll.isPending ? "Deleting…" : "Delete all data"}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
