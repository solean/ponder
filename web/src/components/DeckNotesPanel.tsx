import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { DeckMarkdown } from "./DeckMarkdown";
import { QueryErrorState } from "./ErrorState";
import { LoadingMessage } from "./LoadingMessage";
import { api } from "../lib/api";
import {
  DECK_NOTE_DEFAULT_TITLES,
  DECK_NOTE_KINDS,
  DECK_NOTE_KIND_DESCRIPTIONS,
  DECK_NOTE_KIND_LABELS,
  MAX_DECK_NOTE_TITLE_LENGTH,
  deckNoteTemplate,
  isDeckNoteBehind,
  sameDeckNoteInput,
} from "../lib/deckNotes";
import { formatDateTime, formatRelativeTime } from "../lib/format";
import type { PrimerCard } from "../lib/primerCards";
import type { DeckNote, DeckNoteInput, DeckNoteKind } from "../lib/types";
import { useQueryError } from "../lib/useQueryError";

const AUTOSAVE_DELAY_MS = 700;

const GROUP_LABELS: Record<DeckNoteKind, string> = {
  primer: "Primers",
  sideboard: "Sideboard guides",
  general: "Notes",
};

type TemplateCard = { section: string; cardName?: string; quantity: number };
type SaveState = "idle" | "saving" | "saved" | "error";
type Editing = { noteId: number; draft: DeckNoteInput };

function deckNotesKey(deckId: number) {
  return ["deck-notes", deckId] as const;
}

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

  const [editing, setEditingState] = useState<Editing | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [actionError, setActionError] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [focusTitleFor, setFocusTitleFor] = useState<number | null>(null);

  // Saves run one at a time, in order; lastSent is what the server last accepted per note.
  const editingRef = useRef<Editing | null>(null);
  const saveTimer = useRef<number | null>(null);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const lastSent = useRef(new Map<number, DeckNoteInput>());
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const setEditing = useCallback((next: Editing | null) => {
    editingRef.current = next;
    setEditingState(next);
  }, []);

  const replaceNote = useCallback(
    (saved: DeckNote) => {
      queryClient.setQueryData<DeckNote[]>(deckNotesKey(deckId), (current) =>
        current?.map((note) => (note.id === saved.id ? saved : note)),
      );
    },
    [deckId, queryClient],
  );

  const queueSave = useCallback(
    (noteId: number, draft: DeckNoteInput) => {
      saveChain.current = saveChain.current.then(async () => {
        const previous = lastSent.current.get(noteId);
        if (previous && sameDeckNoteInput(previous, draft)) return;
        setSaveState("saving");
        try {
          const saved = await api.updateDeckNote(deckId, noteId, draft);
          lastSent.current.set(noteId, draft);
          replaceNote(saved);
          setSaveState("saved");
          setActionError("");
        } catch (error) {
          setSaveState("error");
          setActionError(errorText(error));
        }
      });
      return saveChain.current;
    },
    [deckId, replaceNote],
  );

  const flushSave = useCallback(() => {
    if (saveTimer.current != null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const current = editingRef.current;
    return current ? queueSave(current.noteId, current.draft) : saveChain.current;
  }, [queueSave]);

  // Debounced autosave while typing.
  useEffect(() => {
    if (saveTimer.current != null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!editing) return;
    const previous = lastSent.current.get(editing.noteId);
    if (previous && sameDeckNoteInput(previous, editing.draft)) return;
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void queueSave(editing.noteId, editing.draft);
    }, AUTOSAVE_DELAY_MS);
  }, [editing, queueSave]);

  // Leaving the tab or the deck keeps what was typed.
  useEffect(() => () => void flushSave(), [flushSave]);

  useEffect(() => {
    if (focusTitleFor != null && editing?.noteId === focusTitleFor) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
      setFocusTitleFor(null);
    }
  }, [editing, focusTitleFor]);

  const notes = useMemo(() => [...(notesQuery.data ?? [])].sort(compareNotes), [notesQuery.data]);
  const selectedNote = notes.find((note) => note.id === selectedNoteId) ?? notes[0] ?? null;
  const isEditingSelected = editing != null && selectedNote != null && editing.noteId === selectedNote.id;

  const startEditing = (note: DeckNote) => {
    const draft: DeckNoteInput = { kind: note.kind, title: note.title, content: note.content };
    lastSent.current.set(note.id, draft);
    setSaveState("idle");
    setActionError("");
    setEditing({ noteId: note.id, draft });
  };

  const finishEditing = () => {
    void flushSave();
    setEditing(null);
  };

  const updateDraft = (patch: Partial<DeckNoteInput>) => {
    const current = editingRef.current;
    if (!current) return;
    setEditing({ noteId: current.noteId, draft: { ...current.draft, ...patch } });
  };

  const selectNote = (noteId: number) => {
    if (editing && editing.noteId !== noteId) finishEditing();
    setConfirmDeleteId(null);
    onSelectNote(noteId);
  };

  const createNote = async (kind: DeckNoteKind) => {
    if (editing) finishEditing();
    setCreating(true);
    setActionError("");
    try {
      const created = await api.createDeckNote(deckId, deckNoteTemplate(kind, currentCards));
      queryClient.setQueryData<DeckNote[]>(deckNotesKey(deckId), (current) => [...(current ?? []), created]);
      onSelectNote(created.id);
      startEditing(created);
      setFocusTitleFor(created.id);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setCreating(false);
    }
  };

  const deleteNote = async (note: DeckNote) => {
    if (editingRef.current?.noteId === note.id) {
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      setEditing(null);
    }
    setActionError("");
    try {
      await saveChain.current;
      await api.deleteDeckNote(deckId, note.id);
      lastSent.current.delete(note.id);
      const remaining = notes.filter((candidate) => candidate.id !== note.id);
      queryClient.setQueryData<DeckNote[]>(deckNotesKey(deckId), (current) =>
        current?.filter((candidate) => candidate.id !== note.id),
      );
      const index = notes.findIndex((candidate) => candidate.id === note.id);
      onSelectNote(remaining[Math.min(index, remaining.length - 1)]?.id ?? null);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setConfirmDeleteId(null);
    }
  };

  if (notesQuery.isLoading) {
    return (
      <section className="panel deck-notes-panel">
        <LoadingMessage>Loading notes…</LoadingMessage>
      </section>
    );
  }
  if (notesError.error) {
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
    notes: notes.filter((note) => (editing?.noteId === note.id ? editing.draft.kind : note.kind) === kind),
  })).filter((group) => group.notes.length > 0);

  const shown = selectedNote;
  const draft = isEditingSelected ? editing.draft : null;
  const shownKind = draft?.kind ?? shown?.kind ?? "general";
  const shownTitle = draft ? draft.title.trim() || DECK_NOTE_DEFAULT_TITLES[draft.kind] : shown?.title ?? "";
  const behind = shown ? isDeckNoteBehind(shown, currentVersion) : false;

  const saveLabel =
    saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? "Not saved" : "";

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
                  const title =
                    editing?.noteId === note.id
                      ? editing.draft.title.trim() || DECK_NOTE_DEFAULT_TITLES[editing.draft.kind]
                      : note.title;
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
                          {formatRelativeTime(note.updatedAt)}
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
                      onChange={(event) => updateDraft({ title: event.target.value })}
                    />
                    <div className="tabs tabs--sm deck-notes-kind-toggle" role="group" aria-label="Note type">
                      {DECK_NOTE_KINDS.map((kind) => (
                        <button
                          type="button"
                          key={kind}
                          className={`tab ${draft.kind === kind ? "is-active" : ""}`}
                          aria-pressed={draft.kind === kind}
                          onClick={() => updateDraft({ kind })}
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
                    <span className={`deck-notes-save-state is-${saveState}`} role="status" aria-live="polite">
                      {saveLabel}
                    </span>
                    <button type="button" className="btn btn--sm btn--primary" onClick={finishEditing}>
                      Done
                    </button>
                  </>
                ) : confirmDeleteId === shown.id ? (
                  <>
                    <span className="deck-notes-confirm">Delete this note?</span>
                    <button type="button" className="btn btn--sm btn--danger" onClick={() => void deleteNote(shown)}>
                      Delete
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDeleteId(null)} autoFocus>
                      Keep
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn btn--sm" onClick={() => startEditing(shown)}>
                      Edit
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDeleteId(shown.id)}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </header>

            {actionError ? <div className="ai-content-error">{actionError}</div> : null}

            {draft ? (
              <>
                <NoteEditor
                  value={draft.content}
                  onChange={(content) => updateDraft({ content })}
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
