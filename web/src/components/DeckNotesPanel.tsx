import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { DeckMarkdown } from "./DeckMarkdown";
import { ErrorState, QueryErrorState, rejectionReason } from "./ErrorState";
import { LoadingMessage } from "./LoadingMessage";
import { api } from "../lib/api";
import { canRetryDeckNoteDraft, isDeckNoteDraftUnsaved, type DeckNoteDraft } from "../lib/deckNoteDrafts";
import {
  DECK_NOTE_DEFAULT_TITLES,
  DECK_NOTE_KINDS,
  DECK_NOTE_KIND_DESCRIPTIONS,
  DECK_NOTE_KIND_LABELS,
  MAX_DECK_NOTE_TITLE_LENGTH,
  deckNoteInputTitle,
  deckNoteTemplate,
  isDeckNoteBehind,
} from "../lib/deckNotes";
import { formatDateTime, formatRelativeTime } from "../lib/format";
import type { PrimerCard } from "../lib/primerCards";
import type { DeckNote, DeckNoteKind } from "../lib/types";
import { deckNotesKey, updateDeckNotesCache, useDeckNoteDrafts, useDeckNoteDraftStore } from "../lib/useDeckNoteDrafts";
import { useQueryError } from "../lib/useQueryError";

const GROUP_LABELS: Record<DeckNoteKind, string> = {
  primer: "Primers",
  sideboard: "Sideboard guides",
  general: "Notes",
};

type TemplateCard = { section: string; cardName?: string; quantity: number };

function compareNotes(a: DeckNote, b: DeckNote): number {
  return (
    DECK_NOTE_KINDS.indexOf(a.kind) - DECK_NOTE_KINDS.indexOf(b.kind) ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id - b.id
  );
}

// API errors arrive ready to show ("Couldn't save the note.").
function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}

function saveStatus(edited: DeckNoteDraft): { label: string; tone: "idle" | "saving" | "saved" | "error" } {
  if (edited.saving) return { label: "Saving…", tone: "saving" };
  if (edited.failure) return { label: "Not saved", tone: "error" };
  if (edited.savedOnce && !isDeckNoteDraftUnsaved(edited)) return { label: "Saved", tone: "saved" };
  return { label: "", tone: "idle" };
}

function NewNoteMenu({ onCreate, disabled }: { onCreate: (kind: DeckNoteKind) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="deck-notes-new" ref={rootRef}>
      <button
        type="button"
        className="btn btn--sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        New note
        <svg className="btn-chevron" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>
      {open ? (
        <div className="deck-notes-new-menu" id={menuId} role="menu">
          {DECK_NOTE_KINDS.map((kind) => (
            <button
              type="button"
              role="menuitem"
              className="deck-notes-new-option"
              key={kind}
              onClick={() => {
                setOpen(false);
                onCreate(kind);
              }}
            >
              <span className="deck-notes-new-option-label">{DECK_NOTE_KIND_LABELS[kind]}</span>
              <span className="deck-notes-new-option-detail">{DECK_NOTE_KIND_DESCRIPTIONS[kind]}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NoteEditor({
  value,
  onChange,
  onDone,
}: {
  value: string;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  // Grow with the text so the page scrolls, not a box inside it.
  useLayoutEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight + 2}px`;
  }, [value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onDone();
    }
  };

  return (
    <textarea
      ref={ref}
      className="deck-notes-editor"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      aria-label="Note text"
      spellCheck
      placeholder="Write in markdown: ## for a heading, - for a list, **bold**."
    />
  );
}

export function DeckNotesPanel({
  deckId,
  cards,
  currentCards,
  currentVersion,
  selectedNoteId,
  onSelectNote,
}: {
  deckId: number;
  /** Cards whose names become previews in a note. */
  cards: readonly PrimerCard[];
  /** The deck's newest list, which seeds the sideboard guide template. */
  currentCards: readonly TemplateCard[];
  currentVersion: number | undefined;
  selectedNoteId: number | null;
  onSelectNote: (noteId: number | null) => void;
}) {
  const queryClient = useQueryClient();
  const notesQuery = useQuery({
    queryKey: deckNotesKey(deckId),
    queryFn: () => api.deckNotes(deckId),
    enabled: Number.isFinite(deckId),
  });
  const notesError = useQueryError(notesQuery);

  // What's being typed lives in the store, so it survives this panel and any failed save.
  const store = useDeckNoteDraftStore();
  const { drafts: allDrafts } = useDeckNoteDrafts();
  const drafts = useMemo(
    () => new Map(allDrafts.filter(({ note }) => note.deckId === deckId).map((edited) => [edited.note.id, edited])),
    [allDrafts, deckId],
  );

  const [actionError, setActionError] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<{ action: "delete" | "discard"; noteId: number } | null>(null);
  const [focusTitleFor, setFocusTitleFor] = useState<number | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const notes = useMemo(() => {
    const listed = notesQuery.data ?? [];
    // Text typed into a note that's since been deleted elsewhere is still worth copying.
    const unlisted = [...drafts.values()].map(({ note }) => note).filter(({ id }) => !listed.some((note) => note.id === id));
    return [...listed, ...unlisted].sort(compareNotes);
  }, [drafts, notesQuery.data]);
  const shown = notes.find((note) => note.id === selectedNoteId) ?? notes[0] ?? null;
  const shownId = shown?.id ?? null;
  const edited = shown ? drafts.get(shown.id) : undefined;
  const draft = edited?.draft;

  // Going to another note, tab, deck or page finishes this one.
  useEffect(() => {
    if (shownId == null) return;
    return () => store.close(shownId);
  }, [shownId, store]);

  useEffect(() => {
    if (focusTitleFor != null && draft && shownId === focusTitleFor) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
      setFocusTitleFor(null);
    }
  }, [draft, focusTitleFor, shownId]);

  // A failed refresh mustn't take the editor away.
  const loadFailed = notesError.error != null && (notesQuery.data === undefined || drafts.size === 0);
  const isShowingDrafts = !loadFailed && !notesQuery.isLoading;
  useEffect(() => (isShowingDrafts ? store.showDeck(deckId) : undefined), [deckId, isShowingDrafts, store]);

  const startEditing = (note: DeckNote) => {
    setActionError("");
    // Without a selection the first note is shown, and an edit can change which that is.
    onSelectNote(note.id);
    store.open(note);
  };

  const selectNote = (noteId: number) => {
    setConfirm(null);
    setActionError("");
    onSelectNote(noteId);
  };

  const createNote = async (kind: DeckNoteKind) => {
    setCreating(true);
    setActionError("");
    try {
      const created = await api.createDeckNote(deckId, deckNoteTemplate(kind, currentCards));
      updateDeckNotesCache(queryClient, deckId, (current) => [...(current ?? []), created]);
      startEditing(created);
      setFocusTitleFor(created.id);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setCreating(false);
    }
  };

  const deleteNote = async (note: DeckNote) => {
    setActionError("");
    try {
      await api.deleteDeckNote(deckId, note.id);
      const remaining = notes.filter((candidate) => candidate.id !== note.id);
      updateDeckNotesCache(queryClient, deckId, (current) => current?.filter((candidate) => candidate.id !== note.id));
      const index = notes.findIndex((candidate) => candidate.id === note.id);
      onSelectNote(remaining[Math.min(index, remaining.length - 1)]?.id ?? null);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setConfirm(null);
    }
  };

  const discardDraft = (noteId: number) => {
    setConfirm(null);
    store.discard(noteId);
    // A save that reported an error may still have been stored.
    void queryClient.invalidateQueries({ queryKey: deckNotesKey(deckId) });
  };

  if (notesQuery.isLoading) {
    return (
      <section className="panel deck-notes-panel">
        <LoadingMessage>Loading notes…</LoadingMessage>
      </section>
    );
  }
  if (loadFailed) {
    return <QueryErrorState view={notesError} title="Couldn't load this deck's notes" />;
  }

  const head = (
    <div className="panel-head">
      <div>
        <h3>Notes</h3>
        <p>Primers, sideboard plans and anything else you want to remember about this deck</p>
      </div>
      {notes.length > 0 ? <NewNoteMenu onCreate={(kind) => void createNote(kind)} disabled={creating} /> : null}
    </div>
  );

  if (notes.length === 0) {
    return (
      <section className="panel deck-notes-panel">
        {head}
        {actionError ? <div className="ai-content-error">{actionError}</div> : null}
        <div className="deck-notes-starters">
          {DECK_NOTE_KINDS.map((kind) => (
            <button
              type="button"
              className="deck-notes-starter"
              key={kind}
              disabled={creating}
              onClick={() => void createNote(kind)}
            >
              <span className="deck-notes-starter-label">New {DECK_NOTE_KIND_LABELS[kind].toLowerCase()}</span>
              <span className="deck-notes-starter-detail">{DECK_NOTE_KIND_DESCRIPTIONS[kind]}</span>
            </button>
          ))}
        </div>
        <p className="deck-notes-footnote">Notes are stored on this computer with the rest of your Ponder data.</p>
      </section>
    );
  }

  const groups = DECK_NOTE_KINDS.map((kind) => ({
    kind,
    notes: notes.filter((note) => (drafts.get(note.id)?.draft.kind ?? note.kind) === kind),
  })).filter((group) => group.notes.length > 0);

  const shownKind = draft?.kind ?? shown?.kind ?? "general";
  const shownTitle = draft ? deckNoteInputTitle(draft) : shown?.title ?? "";
  const behind = shown ? isDeckNoteBehind(shown, currentVersion) : false;
  const status = edited ? saveStatus(edited) : null;
  const finishEditing = () => {
    if (shown) store.close(shown.id);
  };

  return (
    <section className="panel deck-notes-panel">
      {head}
      <div className="deck-notes-layout">
        <nav className="deck-notes-rail" aria-label="Notes for this deck">
          {groups.map((group) => (
            <div className="deck-notes-group" key={group.kind}>
              <div className="deck-notes-group-label">{GROUP_LABELS[group.kind]}</div>
              <ul>
                {group.notes.map((note) => {
                  const active = note.id === shown?.id;
                  const noteDraft = drafts.get(note.id);
                  const title = noteDraft ? deckNoteInputTitle(noteDraft.draft) : note.title;
                  return (
                    <li key={note.id}>
                      <button
                        type="button"
                        className={`deck-notes-item ${active ? "is-active" : ""}`}
                        aria-current={active ? "true" : undefined}
                        onClick={() => selectNote(note.id)}
                      >
                        <span className="deck-notes-item-title">{title}</span>
                        <span className="deck-notes-item-meta">
                          {noteDraft?.failure ? (
                            <span className="deck-notes-item-unsaved">Not saved</span>
                          ) : (
                            formatRelativeTime(note.updatedAt)
                          )}
                          {isDeckNoteBehind(note, currentVersion) ? (
                            <span className="deck-notes-item-behind"> · v{note.deckVersion}</span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {shown ? (
          <article className="deck-notes-doc" aria-label={shownTitle}>
            <header className="deck-notes-doc-head">
              <div className="deck-notes-doc-identity">
                {draft ? (
                  <>
                    <input
                      ref={titleInputRef}
                      className="deck-notes-title-input"
                      value={draft.title}
                      maxLength={MAX_DECK_NOTE_TITLE_LENGTH}
                      placeholder={DECK_NOTE_DEFAULT_TITLES[draft.kind]}
                      aria-label="Note title"
                      onChange={(event) => store.edit(shown.id, { title: event.target.value })}
                    />
                    <div className="tabs tabs--sm deck-notes-kind-toggle" role="group" aria-label="Note type">
                      {DECK_NOTE_KINDS.map((kind) => (
                        <button
                          type="button"
                          key={kind}
                          className={`tab ${draft.kind === kind ? "is-active" : ""}`}
                          aria-pressed={draft.kind === kind}
                          onClick={() => store.edit(shown.id, { kind })}
                        >
                          {DECK_NOTE_KIND_LABELS[kind]}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <span className="deck-notes-kind">{DECK_NOTE_KIND_LABELS[shownKind]}</span>
                    <h4 className="deck-notes-doc-title">{shownTitle}</h4>
                    <p className="deck-notes-meta">
                      <span title={formatDateTime(shown.updatedAt)}>Edited {formatRelativeTime(shown.updatedAt)}</span>
                      {shown.deckVersion > 0 ? <span> · written for deck v{shown.deckVersion}</span> : null}
                      {behind ? (
                        <span className="ai-content-stale-badge" title={`The deck is now on v${currentVersion}`}>
                          Older list
                        </span>
                      ) : null}
                    </p>
                  </>
                )}
              </div>
              <div className="deck-notes-doc-actions">
                {draft ? (
                  <>
                    <span className={`deck-notes-save-state is-${status?.tone}`} role="status" aria-live="polite">
                      {status?.label}
                    </span>
                    <button type="button" className="btn btn--sm btn--primary" onClick={finishEditing}>
                      Done
                    </button>
                  </>
                ) : confirm?.action === "delete" && confirm.noteId === shown.id ? (
                  <>
                    <span className="deck-notes-confirm">Delete this note?</span>
                    <button type="button" className="btn btn--sm btn--danger" onClick={() => void deleteNote(shown)}>
                      Delete
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirm(null)} autoFocus>
                      Keep
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn btn--sm" onClick={() => startEditing(shown)}>
                      Edit
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirm({ action: "delete", noteId: shown.id })}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </header>

            {actionError ? <div className="ai-content-error">{actionError}</div> : null}
            {edited?.failure ? (
              <div className="deck-notes-save-error">
                <ErrorState
                  size="inline"
                  title="Couldn't save this note. Your text is still here."
                  detail={rejectionReason(edited.failure.error)}
                  onRetry={edited.saving || canRetryDeckNoteDraft(edited) ? () => store.retry(shown.id) : undefined}
                  retrying={edited.saving}
                  actions={
                    edited.saving ? null : confirm?.action === "discard" && confirm.noteId === shown.id ? (
                      <>
                        <span className="deck-notes-confirm">Lose what you typed?</span>
                        <button type="button" className="btn btn--sm btn--danger" onClick={() => discardDraft(shown.id)}>
                          Discard
                        </button>
                        <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirm(null)} autoFocus>
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="error-state__text-button"
                        onClick={() => setConfirm({ action: "discard", noteId: shown.id })}
                      >
                        Discard changes
                      </button>
                    )
                  }
                />
              </div>
            ) : null}

            {draft ? (
              <>
                <NoteEditor
                  value={draft.content}
                  onChange={(content) => store.edit(shown.id, { content })}
                  onDone={finishEditing}
                />
                <p className="deck-notes-footnote">
                  Markdown. Names of this deck's cards show a preview on hover. Saves as you type; ⌘↵ to finish.
                </p>
              </>
            ) : shown.content.trim() ? (
              <div className="ai-content-body deck-notes-body">
                <DeckMarkdown content={shown.content} cards={cards} />
              </div>
            ) : (
              <p className="ai-content-stream-note">
                This note is empty.{" "}
                <button type="button" className="deck-notes-inline-action" onClick={() => startEditing(shown)}>
                  Start writing
                </button>
              </p>
            )}
          </article>
        ) : null}
      </div>
    </section>
  );
}
