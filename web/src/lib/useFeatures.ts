import { useQuery } from "@tanstack/react-query";

import { api } from "./api";

export const featuresKey = ["features"] as const;

/**
 * Features this build of the app includes. Production builds leave AI out
 * unless they were built with the `developer` tag; nothing at run time can
 * turn it on. Everything reads as off until the answer arrives (or if it
 * fails), so a feature never flashes in and then disappears.
 */
export function useFeatures(): { ai: boolean; isLoading: boolean } {
  const query = useQuery({
    queryKey: featuresKey,
    queryFn: api.features,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  return { ai: query.data?.ai ?? false, isLoading: query.isPending };
}
