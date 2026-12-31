import { useEffect } from "react";
import { Link } from "react-router-dom";

import { canRetryDeckNoteDraft, isDeckNoteDraftUnsaved } from "../lib/deckNoteDrafts";
import { deckNoteInputTitle } from "../lib/deckNotes";
import { useDeckNoteDrafts, useDeckNoteDraftStore } from "../lib/useDeckNoteDrafts";
import { rejectionReason } from "./ErrorState";

/**
 * App-wide notice for deck notes whose save failed after their page was left.
 * The notes panel reports its own failures, so this leaves out the deck on
 * screen there. It also warns before a reload that would lose unsaved text.
 */
export function UnsavedDeckNotesNotice() {
  const store = useDeckNoteDraftStore();
  const { drafts, shownDeckId } = useDeckNoteDrafts();

  const hasUnsaved = drafts.some(isDeckNoteDraftUnsaved);
  useEffect(() => {
    if (!hasUnsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      store.flush();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsaved, store]);

  const failed = drafts.filter(({ failure, note }) => failure && note.deckId !== shownDeckId);
  if (failed.length === 0) return null;
  const retryable = failed.filter(canRetryDeckNoteDraft);
  const retrying = failed.some(({ saving }) => saving);

  return (
    <section className="config-reset-notice" role="alert" aria-labelledby="unsaved-notes-notice-title">
      <div className="config-reset-notice-text">
        <span className="config-reset-notice-kicker">Not saved</span>
        <h2 id="unsaved-notes-notice-title">
          {failed.length === 1 ? "A deck note couldn’t be saved" : `${failed.length} deck notes couldn’t be saved`}
        </h2>
        <ul>
          {failed.map(({ note, draft, failure }) => {
            const reason = rejectionReason(failure?.error);
            return (
              <li key={note.id}>
                <p>
                  <Link className="text-link" to={`/decks/${note.deckId}?tab=notes&note=${note.id}`}>
                    {deckNoteInputTitle(draft)}
                  </Link>
                  {reason ? `: ${reason}` : null}
                </p>
              </li>
            );
          })}
        </ul>
        <p>What you typed is kept until you quit Ponder.</p>
      </div>
      {retryable.length > 0 || retrying ? (
        <div className="config-reset-notice-actions">
          <button
            type="button"
            className="settings-button"
            onClick={() => retryable.forEach(({ note }) => store.retry(note.id))}
            disabled={retrying}
          >
            {retrying ? "Retrying…" : "Retry"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
