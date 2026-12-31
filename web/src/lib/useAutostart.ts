import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "./api";
import type { AutostartStatus } from "./types";

const autostartKey = ["autostart-status"] as const;
// The user can change the login item in System Settings while Ponder is open.
const AUTOSTART_POLL_MS = 3_000;

/**
 * Whether Ponder opens at login, and a way to change it. `enabled` is what
 * macOS reports, except while a change is being made.
 */
export function useAutostart({ onChanged }: { onChanged?: (status: AutostartStatus) => void } = {}) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: api.setAutostart,
    // A poll already on its way would bring back the old state.
    onMutate: () => queryClient.cancelQueries({ queryKey: autostartKey }),
    onSuccess: (status) => {
      queryClient.setQueryData(autostartKey, status);
      onChanged?.(status);
    },
  });
  const query = useQuery({
    queryKey: autostartKey,
    queryFn: api.autostartStatus,
    refetchInterval: mutation.isPending ? false : AUTOSTART_POLL_MS,
  });
  const status = query.data;
  return {
    status,
    enabled: mutation.isPending ? mutation.variables : Boolean(status?.enabled),
    available: Boolean(status?.supported),
    isChecking: query.isPending,
    isSaving: mutation.isPending,
    error: mutation.error,
    setEnabled: (enabled: boolean) => mutation.mutate(enabled),
    retry: () => {
      if (mutation.variables !== undefined) mutation.mutate(mutation.variables);
    },
  };
}
