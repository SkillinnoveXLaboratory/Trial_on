import { useEffect } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// GET helper bound to react-query. The header's refresh button refetches every active query.
export function useApi(path, params, { enabled = true, keepPrevious = false, refetchInterval } = {}) {
  const query = useQuery({
    queryKey: [path, params || {}],
    queryFn: () => api(path, { params }),
    enabled: enabled && Boolean(path),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
    refetchInterval,
  });
  const { refetch } = query;
  useEffect(() => {
    const handler = () => refetch();
    window.addEventListener("admin:refresh", handler);
    return () => window.removeEventListener("admin:refresh", handler);
  }, [refetch]);
  return query;
}

// Mutation that refreshes the given query prefixes afterwards.
export function useAction(fn, { invalidate = [], onSuccess, onError } = {}) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (data, vars) => {
      await Promise.all(invalidate.map((key) => client.invalidateQueries({ queryKey: [key] })));
      onSuccess?.(data, vars);
    },
    onError,
  });
}
