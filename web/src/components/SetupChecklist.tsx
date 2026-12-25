import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import "./SetupChecklist.css";
import { ErrorState, rejectionReason } from "./ErrorState";
import { ExternalLink } from "./ExternalLink";
import { OrbLogo } from "./OrbLogo";
import { SettingToggle } from "./SettingToggle";
import { api } from "../lib/api";
import { APP_NAME } from "../lib/branding";
import { DEFAULT_OVERLAY_SETTINGS, overlayShortcutLabel } from "../lib/overlaySettings";
import { currentSetupStep, setupSteps, type SetupAction, type SetupStep, type SetupStepState } from "../lib/setupChecklist";

const SETUP_POLL_MS = 3_000;
// How long "Waiting for Arena to start…" shows after Open Arena if Arena never
// reports running.
const ARENA_LAUNCH_WAIT_MS = 60_000;
const autostartKey = ["autostart-status"] as const;

const STATE_LABELS: Record<SetupStepState, string> = {
  done: "Done",
  action: "Needs you",
  waiting: "Waiting",
  checking: "Checking",
};

/** Renders the **bold** spans used in step instructions. */
function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split("**").map((part, index) =>
        index % 2 === 1 ? <strong key={index}>{part}</strong> : <Fragment key={index}>{part}</Fragment>,
      )}
    </>
  );
}

function StepMarker({ state, index }: { state: SetupStepState; index: number }) {
  return (
    <span className={`setup-marker is-${state}`} aria-hidden="true">
      {state === "done" ? (
        <svg viewBox="0 0 16 16">
          <path d="M3.5 8.4 6.6 11.4 12.5 4.8" />
        </svg>
      ) : state === "action" ? (
        <svg viewBox="0 0 16 16">
          <path d="M8 4.2v4.6" />
          <path d="M8 11.6v.1" />
        </svg>
      ) : (
        <span className="setup-marker-index">{index + 1}</span>
      )}
    </span>
  );
}

function ActionButton({
  action,
  primary,
  pending,
  onLaunchArena,
  onStartLive,
}: {
  action: SetupAction;
  primary: boolean;
  pending: boolean;
  onLaunchArena: () => void;
  onStartLive: () => void;
}) {
  const className = `control-button setup-action${primary ? " control-button--primary" : " control-button--quiet"}`;
  switch (action.kind) {
    case "link":
      return (
        <ExternalLink href={action.href} className={className}>
          {action.label} <span aria-hidden="true">↗</span>
        </ExternalLink>
      );
    case "settings":
      return (
        <Link to={`/settings#${action.section}`} className={className}>
          {action.label}
        </Link>
      );
    case "launchArena":
      return (
        <button type="button" className={className} onClick={onLaunchArena} disabled={pending}>
          {pending ? "Opening…" : action.label}
        </button>
      );
    case "startLive":
      return (
        <button type="button" className={className} onClick={onStartLive} disabled={pending}>
          {pending ? "Starting…" : action.label}
        </button>
      );
  }
}

function SetupStepRow({
  step,
  index,
  current,
  children,
}: {
  step: SetupStep;
  index: number;
  current: boolean;
  children?: ReactNode;
}) {
  const titleId = `setup-step-${step.id}`;
  return (
    <li
      className={`setup-step is-${step.state}${current ? " is-current" : ""}`}
      aria-labelledby={titleId}
      aria-current={current ? "step" : undefined}
    >
      <StepMarker state={step.state} index={index} />
      <div className="setup-step-body">
        <div className="setup-step-head">
          <h3 id={titleId}>{step.title}</h3>
          <span className={`setup-state is-${step.state}`}>{STATE_LABELS[step.state]}</span>
        </div>
        <p className="setup-step-summary">{step.summary}</p>
        {step.help && step.state !== "done" ? (
          <p className="setup-step-help">
            <ExternalLink href={step.help.href}>
              {step.help.label} <span aria-hidden="true">↗</span>
            </ExternalLink>
          </p>
        ) : null}
        {step.state === "action" && (step.instructions?.length || step.actions?.length || children) ? (
          <div className="setup-step-detail">
            {step.instructions?.length ? (
              <ol className="setup-instructions">
                {step.instructions.map((line) => (
                  <li key={line}>
                    <span>
                      <RichText text={line} />
                    </span>
                  </li>
                ))}
              </ol>
            ) : null}
            {children}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function ProgressMeter({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter((step) => step.state === "done").length;
  return (
    <div className="setup-progress">
      <div
        className="setup-progress-track"
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={done}
        aria-valuetext={`${done} of ${steps.length} steps done`}
      >
        {steps.map((step) => (
          <span key={step.id} className={`setup-progress-segment is-${step.state}`} />
        ))}
      </div>
      <span className="setup-progress-label">
        <strong>{done}</strong>/{steps.length} ready
      </span>
    </div>
  );
}

function LaunchAtLoginRow() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: autostartKey, queryFn: api.autostartStatus });
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => api.setAutostart(enabled),
    onSuccess: (status) => queryClient.setQueryData(autostartKey, status),
  });
  const status = query.data;
  const enabled = mutation.isPending ? Boolean(mutation.variables) : Boolean(status?.enabled);
  const unavailable = !status?.supported;

  return (
    <li className="setup-extra">
      <div className="setup-extra-copy">
        <h3 id="setup-launch-at-login">Launch at login</h3>
        <p>
          {query.isPending
            ? "Checking…"
            : unavailable
              ? "Works in the installed app."
              : status?.requiresApproval && status.note
                ? status.note
                : `${APP_NAME} starts quietly in the menu bar, so every match is caught.`}
        </p>
        {mutation.error ? (
          <ErrorState size="inline" title="Couldn’t change launch at login" detail={rejectionReason(mutation.error)} />
        ) : null}
      </div>
      <SettingToggle
        checked={enabled}
        onChange={(next) => mutation.mutate(next)}
        disabled={unavailable || mutation.isPending}
        aria-label="Launch Ponder at login"
      />
    </li>
  );
}

function OverlayShortcutRow() {
  const query = useQuery({ queryKey: ["overlay-settings"], queryFn: api.overlaySettings });
  const shortcut = query.data?.shortcut || DEFAULT_OVERLAY_SETTINGS.shortcut;
  const keys = [...overlayShortcutLabel(shortcut)];
  return (
    <li className="setup-extra">
      <div className="setup-extra-copy">
        <h3>Overlay shortcut</h3>
        <p>During a match, show or hide the in-game overlay, even while Arena has focus.</p>
      </div>
      <div className="setup-extra-control">
        <span className="setup-keys" aria-label={`Shortcut ${overlayShortcutLabel(shortcut, false)}`}>
          {keys.map((key, index) => (
            <kbd key={`${key}-${index}`}>{key}</kbd>
          ))}
        </span>
        <Link className="text-link setup-extra-link" to="/settings#settings-overlay">
          Change
        </Link>
      </div>
    </li>
  );
}

/**
 * First-run setup, shown on the Overview until a match is tracked. Each step
 * reads live status, so the list ticks itself off as the user works through it.
 */
export function SetupChecklist() {
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    queryKey: ["runtime-status"],
    queryFn: api.runtimeStatus,
    refetchInterval: SETUP_POLL_MS,
  });
  const arenaQuery = useQuery({
    queryKey: ["arena-status"],
    queryFn: api.arenaStatus,
    refetchInterval: SETUP_POLL_MS,
    retry: false,
  });
  const [launchRequested, setLaunchRequested] = useState(false);
  useEffect(() => {
    if (!launchRequested) return;
    const timer = window.setTimeout(() => setLaunchRequested(false), ARENA_LAUNCH_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [launchRequested]);
  // Once Arena is running the log step explains what's next on its own.
  const waitingForArena = launchRequested && arenaQuery.data?.running !== true;
  const launchArena = useMutation({
    mutationFn: api.launchArena,
    onSuccess: (arena) => {
      setLaunchRequested(true);
      queryClient.setQueryData(["arena-status"], arena);
    },
  });
  const startLive = useMutation({
    mutationFn: api.startLive,
    onSuccess: (status) => queryClient.setQueryData(["runtime-status"], status),
  });

  const steps = setupSteps(statusQuery.data, arenaQuery.data);
  const current = currentSetupStep(steps);
  const ready = steps.every((step) => step.state === "done");
  const actionError = launchArena.error
    ? { title: "Couldn’t open Arena", error: launchArena.error }
    : startLive.error
      ? { title: "Couldn’t start live tracking", error: startLive.error }
      : null;

  return (
    <section className={`setup${ready ? " is-ready" : ""}`} aria-labelledby="setup-title">
      <header className="setup-hero">
        <div className="setup-orb" aria-hidden="true">
          <OrbLogo className="setup-orb-mark" />
        </div>
        <div className="setup-hero-copy">
          <span className="setup-kicker">{ready ? "Setup complete" : "Welcome to Ponder"}</span>
          <h2 id="setup-title">{ready ? "You’re ready to play" : "Let’s get you tracking"}</h2>
          <p>
            {ready
              ? "Everything checks out. Play a match in Arena and your record, decks, and rank start filling in here."
              : `${APP_NAME} reads the log Arena already writes. Work through these checks once and every match after is recorded automatically.`}
          </p>
          <ProgressMeter steps={steps} />
        </div>
      </header>

      <ol className="setup-steps">
        {steps.map((step, index) => (
          <SetupStepRow key={step.id} step={step} index={index} current={step === current}>
            {step.actions?.length ? (
              <div className="setup-actions">
                {step.actions.map((action, actionIndex) => (
                  <ActionButton
                    key={action.label}
                    action={action}
                    primary={step === current && actionIndex === 0}
                    pending={
                      (action.kind === "launchArena" && launchArena.isPending) ||
                      (action.kind === "startLive" && startLive.isPending)
                    }
                    onLaunchArena={() => launchArena.mutate()}
                    onStartLive={() => startLive.mutate()}
                  />
                ))}
                {step.id === "log" && waitingForArena ? (
                  <span className="setup-hint" role="status">
                    Waiting for Arena to start…
                  </span>
                ) : null}
              </div>
            ) : null}
          </SetupStepRow>
        ))}
      </ol>

      {actionError ? (
        <ErrorState size="inline" title={actionError.title} detail={rejectionReason(actionError.error)} />
      ) : null}

      {ready ? (
        <div className="setup-waiting" role="status">
          <span className="sync-dot is-live" aria-hidden="true" />
          Waiting for your first match
        </div>
      ) : null}

      <div className="setup-extras-block">
        <div className="setup-extras-head">
          <h3>Optional</h3>
          <p>Small things that make {APP_NAME} feel invisible.</p>
        </div>
        <ul className="setup-extras">
          <LaunchAtLoginRow />
          <OverlayShortcutRow />
        </ul>
      </div>

      <p className="setup-privacy">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
          <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
        </svg>
        Everything stays on this Mac. {APP_NAME} only reads Arena’s log. It never touches the game or your account.
      </p>
    </section>
  );
}
