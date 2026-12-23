import { useQuery } from "@tanstack/react-query";

import { getDashboard } from "@/lib/api/portfolio.functions";

/** The whole portfolio. The server refreshes prices older than 5 minutes on its own. */
export function useDashboard() {
  return useQuery({
    queryKey: ["dashboard"],
    queryFn: () => getDashboard({ data: { force: false } }),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    retry: 1,
  });
}
