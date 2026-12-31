import { useEffect, useState, type ReactNode } from "react";

import { api } from "../lib/api";
import { buildStartupDiagnostics } from "../lib/diagnostics";
import { copyTextToClipboard } from "../lib/clipboard";
import { formatBytes, formatShortDateTime } from "../lib/format";
import type { StartupFailureDetails, StartupTarget } from "../lib/startup";
import { ErrorState } from "./ErrorState";
import { LoadingMark } from "./LoadingMessage";

type Guidance = { title: string; body: ReactNode; steps?: ReactNode[]; canUpdate?: boolean };

/** How to get back to a working database without losing the one that failed. */
function startFreshSteps(failure: StartupFailureDetails): ReactNode[] {
  const backup = failure.newestBackup;
  return [
    <>
      Choose <strong>Show data folder</strong>, then move <code>ponder.db</code> and any file starting with{" "}
      <code>ponder.db-</code> to another folder. Keep them: they hold your match history.
    </>,
    <>
      Choose <strong>Try again</strong>. Ponder starts with an empty history.
    </>,
    backup ? (
      <>
        In Settings, choose <strong>Restore from backup</strong>. Your newest backup is from{" "}
        {formatShortDateTime(backup.modifiedAt)} ({formatBytes(backup.sizeBytes)}).
      </>
    ) : (
      <>
        If you saved a backup, choose <strong>Restore from backup</strong> in Settings.
      </>
    ),
  ];
}

function guidanceFor(failure: StartupFailureDetails): Guidance {
  switch (failure.kind) {
    case "newer":
      return {
        title: "Update Ponder to open your data",
        body: `A newer version of Ponder last used your match history. This one (${failure.version}) can’t read it, and hasn’t changed it.`,
        steps: ["Download the latest version.", "Quit Ponder, install the new version, then open it."],
        canUpdate: true,
      };
    case "legacy":
      return {
        title: "Your data is from an early version of Ponder",
        body: "This version can’t upgrade it, and hasn’t changed it. To use Ponder now, start a new history:",
        steps: startFreshSteps(failure),
      };
    case "damaged":
      return {
        title: "Ponder’s database is damaged",
        body: "Ponder can’t read your match history, and hasn’t changed the file. To get going again:",
        steps: startFreshSteps(failure),
      };
    case "storage":
      return {
        title: "Ponder can’t use its data folder",
        body: "If the folder is on an external drive, connect the drive. Otherwise, check in Finder that you can read and write the folder and the files in it. Then try again.",
      };
    case "full":
      return { title: "Your disk is full", body: "Ponder needs some free space to open your match history. Free some up, then try again." };
    case "busy":
      return {
        title: "Another app is using Ponder’s data",
        body: "Close any other copy of Ponder, and any app that has its database open. Then try again.",
      };
    default:
      return {
        title: "Ponder couldn’t start",
        body: "Try again. If it keeps failing, copy the diagnostics and include them in a bug report.",
      };
  }
}

export function StartupFailureCard({
  failure,
  retrying,
  tries,
  onRetry,
}: {
  failure: StartupFailureDetails;
  retrying: boolean;
  /** Failed attempts so far. From 2 on, the card says a retry didn't help. */
  tries: number;
  onRetry: () => void;
}) {
  const { title, body, steps, canUpdate } = guidanceFor(failure);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const run = async (action: () => Promise<unknown>, failed: string) => {
    setActionError(null);
    try {
      await action();
      return true;
    } catch {
      setActionError(failed);
      return false;
    }
  };
  const open = (target: StartupTarget) => void run(() => api.openFromStartup(target), "Couldn’t open that.");
  const copy = async () =>
    setCopied(await run(() => copyTextToClipboard(buildStartupDiagnostics(failure)), "Couldn’t copy to the clipboard."));

  return (
    <div className="startup-failure">
      <div role="alert">
        <h1>{title}</h1>
        <p>{body}</p>
        {steps ? (
          <ol className="startup-steps">
            {steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        ) : null}
      </div>

      <div className="startup-actions">
        {canUpdate ? (
          <button type="button" className="btn btn--primary" onClick={() => open("update")}>
            Get the latest version
          </button>
        ) : null}
        <button type="button" className={`btn${canUpdate ? "" : " btn--primary"}`} onClick={onRetry} disabled={retrying}>
          {retrying ? (
            <>
              <LoadingMark />
              Trying again…
            </>
          ) : (
            "Try again"
          )}
        </button>
        <button type="button" className="btn" onClick={() => void run(api.quitFromStartup, "Couldn’t quit Ponder.")}>
          Quit Ponder
        </button>
      </div>
      <p className="startup-note" role="status">
        {!retrying && tries > 1 ? `Still not working after ${tries} tries.` : ""}
      </p>

      <dl className="startup-facts">
        {failure.databasePath ? (
          <div>
            <dt>Your data</dt>
            <dd>
              <span className="startup-path">{failure.databasePath}</span>
              <button type="button" className="btn" onClick={() => open("database")}>
                Show data folder
              </button>
            </dd>
          </div>
        ) : null}
        {failure.newestBackup ? (
          <div>
            <dt>{failure.backupCount === 1 ? "1 backup" : `${failure.backupCount} backups`}</dt>
            <dd>
              <span>Newest: {formatShortDateTime(failure.newestBackup.modifiedAt)}</span>
              <button type="button" className="btn" onClick={() => open("backups")}>
                Show backups
              </button>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Bug report</dt>
          <dd>
            <span>Leaves out your account name and match data</span>
            <button type="button" className="btn" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy diagnostics"}
            </button>
            {failure.appLogPath ? (
              <button type="button" className="btn" onClick={() => open("log")}>
                Show log
              </button>
            ) : null}
          </dd>
        </div>
      </dl>
      {actionError ? <ErrorState size="inline" title={actionError} /> : null}

      <details className="startup-details">
        <summary>Show details</summary>
        <pre className="app-error-message">{failure.message}</pre>
      </details>
    </div>
  );
}
