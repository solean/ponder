import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { LoadingMark } from "./LoadingMessage";
import { StartupFailureCard } from "./StartupFailureCard";
import { api } from "../lib/api";
import { StartupError, StartupTimeout } from "../lib/startup";
import { useQueryError } from "../lib/useQueryError";

export function StartupGate({ children }: { children: ReactNode }) {
  const startup = useQuery({
    queryKey: ["startup"],
    queryFn: ({ signal }) => api.waitForStartup(signal),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // Keeps the instructions on screen while a retry runs.
  const view = useQueryError(startup);
  const [restarting, setRestarting] = useState(false);

  if (startup.data) return children;

  const failure = view.error instanceof StartupError ? view.error.failure : undefined;
  if (failure) {
    // Checking again can't help once startup has failed: it has to run again.
    const restart = async () => {
      setRestarting(true);
      try {
        // If this fails, the health check below says why.
        await api.retryStartup().catch(() => {});
        await view.retry();
      } finally {
        setRestarting(false);
      }
    };
    return (
      <main className="startup-screen">
        <div className="startup-card is-failure">
          <StartupFailureCard
            failure={failure}
            retrying={restarting || view.retrying}
            tries={view.tries}
            onRetry={() => void restart()}
          />
        </div>
      </main>
    );
  }

  const error = !startup.isFetching && startup.error;
  const timedOut = error instanceof StartupTimeout;
  return (
    <main className="startup-screen">
      <div className="startup-card">
        {error ? (
          <>
            <div role="alert">
              <h1>{timedOut ? "Ponder is still starting" : "Ponder couldn’t start"}</h1>
              <p>
                {timedOut
                  ? "This is taking longer than usual. Keep waiting, or quit and reopen Ponder if this continues."
                  : "Try again. If this continues, restart the app."}
              </p>
              <details className="startup-details">
                <summary>Show details</summary>
                <pre className="app-error-message">{error.message}</pre>
              </details>
            </div>
            <button type="button" className="app-error-button is-primary" onClick={() => void startup.refetch()}>
              {timedOut ? "Keep waiting" : "Try again"}
            </button>
          </>
        ) : (
          <div role="status" aria-live="polite">
            <LoadingMark />
            <h1>Starting Ponder…</h1>
            <p>Getting things ready.</p>
          </div>
        )}
      </div>
    </main>
  );
}
