import { formatRelativeTime, shortenHomePath } from "./format";
import type { ArenaStatus, RuntimeStatus } from "./types";

export const DETAILED_LOGS_HELP_URL =
  "https://mtgarena-support.wizards.com/hc/en-us/articles/360000726823-Creating-Log-Files-on-PC-Mac-Steam";
export const ARENA_DOWNLOAD_URL = "https://magic.wizards.com/en/mtgarena";

/**
 * done: nothing to do. action: the user has to do something. waiting: blocked
 * on an earlier step. checking: no status yet.
 */
export type SetupStepState = "done" | "action" | "waiting" | "checking";

export type SetupAction =
  | { kind: "launchArena"; label: string }
  | { kind: "startLive"; label: string }
  | { kind: "settings"; section: string; label: string }
  | { kind: "link"; href: string; label: string };

export type SetupStep = {
  id: "arena" | "log" | "detailedLogs" | "live";
  title: string;
  state: SetupStepState;
  /** One line under the title: what Ponder found, or what's wrong. */
  summary: string;
  /** What to do next, for steps that need the user. */
  instructions?: string[];
  actions?: SetupAction[];
  /** A link to read more, shown under the summary until the step is done. */
  help?: { href: string; label: string };
};

const DETAILED_LOGS_INSTRUCTIONS = [
  "In Arena, open **Options** (the gear), then **Account**.",
  "Check **Detailed Logs (Plugin Support)**.",
  "**Restart Arena.** The setting only takes effect on a fresh launch.",
];

function arenaStep(status: RuntimeStatus | undefined, arena: ArenaStatus | undefined): SetupStep {
  const base = { id: "arena", title: "MTG Arena is installed" } as const;
  if (arena?.installed) {
    const where = arena.appPath ? shortenHomePath(arena.appPath) : "this Mac";
    return { ...base, state: "done", summary: arena.running ? `Running now · ${where}` : `Found at ${where}` };
  }
  // A log means Arena has run here, even from a folder Ponder doesn't know.
  if (status?.activeLogPathExists) {
    return { ...base, state: "done", summary: "Arena has written its log on this Mac" };
  }
  if (!arena) return { ...base, state: "checking", summary: "Looking for MTG Arena…" };
  return {
    ...base,
    state: "action",
    summary: "Ponder couldn’t find MTG Arena on this Mac.",
    instructions: [
      "Install Arena from Wizards of the Coast, Steam, or the Epic Games Store.",
      "Launch it once and sign in.",
    ],
    actions: [{ kind: "link", href: ARENA_DOWNLOAD_URL, label: "Get MTG Arena" }],
  };
}

function logStep(status: RuntimeStatus | undefined, arena: ArenaStatus | undefined, arenaFound: boolean): SetupStep {
  const base = { id: "log", title: "Arena’s log file was found" } as const;
  if (!status) return { ...base, state: "checking", summary: "Checking for Player.log…" };
  const path = shortenHomePath(status.activeLogPath);
  if (status.activeLogPathExists) return { ...base, state: "done", summary: `Reading ${path}` };

  if (status.config.logPath.trim() !== "") {
    return {
      ...base,
      state: "action",
      summary: `The log file set in Settings doesn’t exist: ${path}`,
      instructions: ["Choose Arena’s Player.log again, or reset to the default location."],
      actions: [{ kind: "settings", section: "settings-tracking", label: "Fix log location" }],
    };
  }
  if (!arenaFound) {
    return { ...base, state: "waiting", summary: "Arena creates its log the first time it runs." };
  }
  if (arena?.running) {
    return {
      ...base,
      state: "action",
      summary: `Arena is running, but there’s no log at ${path}.`,
      instructions: ["If Arena writes its log somewhere else, point Ponder at that Player.log."],
      actions: [{ kind: "settings", section: "settings-tracking", label: "Choose log file" }],
    };
  }
  return {
    ...base,
    state: "action",
    summary: "Arena hasn’t written a log yet.",
    instructions: ["Open Arena once. It writes Player.log as it starts, and Ponder picks it up right away."],
    actions: arena?.canLaunch ? [{ kind: "launchArena", label: "Open Arena" }] : [],
  };
}

function detailedLogsStep(status: RuntimeStatus | undefined): SetupStep {
  const base = { id: "detailedLogs", title: "Detailed Logs is turned on" } as const;
  if (!status) return { ...base, state: "checking", summary: "Checking Arena’s log settings…" };
  if (status.detailedLogs === "enabled") {
    return { ...base, state: "done", summary: "Arena is logging the matches, drafts, and ranks Ponder reads" };
  }
  if (!status.activeLogPathExists) {
    return {
      ...base,
      state: "waiting",
      summary: "Ponder checks this as soon as Arena writes its log. You can turn it on in Arena now.",
      help: { href: DETAILED_LOGS_HELP_URL, label: "How to turn on Detailed Logs" },
    };
  }
  const help = { kind: "link", href: DETAILED_LOGS_HELP_URL, label: "Arena help article" } as const;
  if (status.detailedLogs === "disabled") {
    return {
      ...base,
      state: "action",
      summary: "Arena’s log says Detailed Logs is off, so it records nothing for trackers.",
      instructions: DETAILED_LOGS_INSTRUCTIONS,
      actions: [help],
    };
  }
  return {
    ...base,
    state: "action",
    summary: "Ponder couldn’t confirm this from the log yet.",
    instructions: DETAILED_LOGS_INSTRUCTIONS,
    actions: [help],
  };
}

function liveStep(status: RuntimeStatus | undefined): SetupStep {
  const base = { id: "live", title: "Live tracking is running" } as const;
  if (!status) return { ...base, state: "checking", summary: "Checking the live tracker…" };
  if (status.lastError) {
    return {
      ...base,
      state: "action",
      summary: status.lastError,
      instructions: ["Check the log location and tracking options, then start tracking again."],
      actions: [{ kind: "settings", section: "settings-tracking", label: "Open tracking settings" }],
    };
  }
  if (status.liveRunning) {
    const lastTick = status.lastLiveActivity?.completedAt;
    return {
      ...base,
      state: "done",
      summary: !status.activeLogPathExists
        ? "Running · waiting for Arena’s log to appear"
        : lastTick
          ? `Running · last activity ${formatRelativeTime(lastTick)}`
          : "Running · watching for your next match",
    };
  }
  return {
    ...base,
    state: "action",
    summary: "Live tracking is off, so new matches won’t be recorded.",
    instructions: ["Start it now. Ponder keeps tracking with the window closed, from the menu bar."],
    actions: [{ kind: "startLive", label: "Start live tracking" }],
  };
}

/** The required first-run steps, in the order a new user works through them. */
export function setupSteps(status: RuntimeStatus | undefined, arena: ArenaStatus | undefined): SetupStep[] {
  const arenaCheck = arenaStep(status, arena);
  return [
    arenaCheck,
    logStep(status, arena, arenaCheck.state === "done"),
    detailedLogsStep(status),
    liveStep(status),
  ];
}

/** The step to expand and point at: the first one that needs the user. */
export function currentSetupStep(steps: SetupStep[]): SetupStep | undefined {
  return steps.find((step) => step.state === "action");
}
