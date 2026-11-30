"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { Transaction, CsvTransaction, ManualTransactionInput, SpendingPlan } from "@csp/shared";

/** Fetch transactions for a plan */
export function useTransactions(planId: string) {
  return useQuery<Transaction[]>({
    queryKey: ["transactions", planId],
    queryFn: () => api.get(`/plans/${planId}/transactions`),
    enabled: !!planId,
  });
}

/** Import CSV transactions */
export function useImportTransactions(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (transactions: CsvTransaction[]) =>
      api.post(`/plans/${planId}/import`, { transactions }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId] });
      // Server-side auto-categorize on insert can tag income, which recomputes
      // net income on the plan — the plan detail page and Plans list need to
      // pick that up, not just the transactions list.
      queryClient.invalidateQueries({ queryKey: ["plan"] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

/** Update a single transaction's category — optimistic update, no refetch */
export function useAssignCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      transactionId,
      spendingCategory,
      spendingSubcategory,
    }: {
      transactionId: string;
      spendingCategory: string | null;
      spendingSubcategory: string | null;
    }) =>
      api.put(`/transactions/${transactionId}`, {
        spendingCategory,
        spendingSubcategory,
      }),
    onMutate: async ({ transactionId, spendingCategory, spendingSubcategory }) => {
      await queryClient.cancelQueries({ queryKey: ["transactions"] });
      const snapshots = queryClient.getQueriesData<Transaction[]>({ queryKey: ["transactions"] });
      queryClient.setQueriesData<Transaction[]>(
        { queryKey: ["transactions"] },
        (old) => old?.map((t) =>
          t.id === transactionId ? { ...t, spendingCategory, spendingSubcategory } : t
        )
      );
      return { snapshots };
    },
    onError: (_err, _vars, context) => {
      context?.snapshots.forEach(([key, data]) => queryClient.setQueryData(key, data));
    },
    onSettled: () => {
      // Assigning/clearing "income" recomputes the plan's net income server-
      // side — refresh the plan detail page and Plans list either way.
      queryClient.invalidateQueries({ queryKey: ["plan"] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

/** Delete a single transaction — optimistic update, no refetch */
export function useDeleteTransaction(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (transactionId: string) =>
      api.delete(`/transactions/${transactionId}`),
    onMutate: async (transactionId) => {
      await queryClient.cancelQueries({ queryKey: ["transactions", planId] });
      const previous = queryClient.getQueryData<Transaction[]>(["transactions", planId]);
      queryClient.setQueryData<Transaction[]>(
        ["transactions", planId],
        (old) => old?.filter((t) => t.id !== transactionId)
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["transactions", planId], context.previous);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId, "deleted"] });
    },
    onSettled: () => {
      // Deleting an income-tagged transaction recomputes this plan's net income.
      queryClient.invalidateQueries({ queryKey: ["plan", planId] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

/** Delete several transactions at once — optimistic update, no refetch */
export function useBulkDeleteTransactions(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (transactionIds: string[]) =>
      api.post(`/transactions/bulk-delete`, { transactionIds }),
    onMutate: async (transactionIds) => {
      await queryClient.cancelQueries({ queryKey: ["transactions", planId] });
      const previous = queryClient.getQueryData<Transaction[]>(["transactions", planId]);
      const idSet = new Set(transactionIds);
      queryClient.setQueryData<Transaction[]>(
        ["transactions", planId],
        (old) => old?.filter((t) => !idSet.has(t.id))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["transactions", planId], context.previous);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId, "deleted"] });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["plan", planId] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

/** Fetch soft-deleted transactions for a plan */
export function useDeletedTransactions(planId: string) {
  return useQuery<Transaction[]>({
    queryKey: ["transactions", planId, "deleted"],
    queryFn: () => api.get(`/plans/${planId}/transactions/deleted`),
    enabled: !!planId,
  });
}

/** Restore a soft-deleted transaction */
export function useRestoreTransaction(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (transactionId: string) =>
      api.patch(`/transactions/${transactionId}/restore`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId] });
      queryClient.invalidateQueries({ queryKey: ["transactions", planId, "deleted"] });
      queryClient.invalidateQueries({ queryKey: ["plan", planId] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

/** Add a manual transaction */
export function useAddTransaction(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: ManualTransactionInput) =>
      api.post<Transaction>(`/plans/${planId}/transaction`, data),
    onSuccess: (newTransaction) => {
      queryClient.setQueryData<Transaction[]>(
        ["transactions", planId],
        (old) => (old ? [newTransaction, ...old] : [newTransaction])
      );
    },
  });
}

/** Update a transaction's type — optimistic update, no refetch */
export function useUpdateTransactionType(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ transactionId, type }: { transactionId: string; type: string }) =>
      api.patch(`/transactions/${transactionId}/type`, { type }),
    onMutate: async ({ transactionId, type }) => {
      await queryClient.cancelQueries({ queryKey: ["transactions", planId] });
      const previous = queryClient.getQueryData<Transaction[]>(["transactions", planId]);
      queryClient.setQueryData<Transaction[]>(
        ["transactions", planId],
        (old) => old?.map((t) => (t.id === transactionId ? { ...t, type: type as Transaction["type"] } : t))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["transactions", planId], context.previous);
      }
    },
  });
}

/** Update a transaction's account type — optimistic update */
export function useUpdateTransactionAccountType(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      transactionId,
      accountType,
    }: {
      transactionId: string;
      accountType: "credit_card" | "checking" | "savings" | null;
    }) => api.patch(`/transactions/${transactionId}/account-type`, { accountType }),
    onMutate: async ({ transactionId, accountType }) => {
      await queryClient.cancelQueries({ queryKey: ["transactions", planId] });
      const previous = queryClient.getQueryData<Transaction[]>(["transactions", planId]);
      queryClient.setQueryData<Transaction[]>(
        ["transactions", planId],
        (old) => old?.map((t) => (t.id === transactionId ? { ...t, accountType } : t))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["transactions", planId], context.previous);
      }
    },
  });
}

/** Permanently delete all transactions for a plan */
export function useDeleteAllTransactions(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete(`/plans/${planId}/transactions`),
    onSuccess: () => {
      queryClient.setQueryData(["transactions", planId], []);
      queryClient.setQueryData(["transactions", planId, "deleted"], []);
      queryClient.invalidateQueries({ queryKey: ["plan", planId] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

export interface AutoCategorizeResult {
  /** Uncategorized transactions that were considered. */
  total: number;
  /** How many of them got a category. */
  categorized: number;
  /** Of those, how many were recognized as account transfers. */
  transfers: number;
}

/**
 * Auto-categorize the plan's UNCATEGORIZED transactions, server-side in one
 * pass. Anything that already has a category is never touched.
 */
export function useAutoCategorize(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.post<AutoCategorizeResult>(`/plans/${planId}/auto-categorize-uncategorized`, {}),
    onSuccess: () => {
      // Single-use: grey the button out right away instead of waiting for the
      // plan refetch below, so there's no window where it looks clickable again.
      queryClient.setQueryData<SpendingPlan>(["plan", planId], (old) =>
        old ? { ...old, autoCategorizedAt: new Date().toISOString() } : old
      );
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId] });
      // Tagging deposits as income recomputes the plan's net income server-side.
      queryClient.invalidateQueries({ queryKey: ["plan"] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}

/** Edit a transaction's description — optimistic. The server also teaches the category memory. */
export function useUpdateTransactionDescription(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ transactionId, description }: { transactionId: string; description: string }) =>
      api.patch<Transaction>(`/transactions/${transactionId}/description`, { description }),
    onMutate: async ({ transactionId, description }) => {
      await queryClient.cancelQueries({ queryKey: ["transactions", planId] });
      const previous = queryClient.getQueryData<Transaction[]>(["transactions", planId]);
      queryClient.setQueryData<Transaction[]>(
        ["transactions", planId],
        (old) =>
          old?.map((t) =>
            t.id === transactionId
              ? { ...t, description, originalDescription: t.originalDescription ?? t.description }
              : t
          )
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["transactions", planId], context.previous);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId] });
      // The new wording is now in the category memory (Settings → Category memory).
      queryClient.invalidateQueries({ queryKey: ["category-mappings"] });
    },
  });
}

/** Restore several soft-deleted transactions at once */
export function useBulkRestoreTransactions(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (transactionIds: string[]) =>
      api.post(`/transactions/bulk-restore`, { transactionIds }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions", planId] });
      queryClient.invalidateQueries({ queryKey: ["transactions", planId, "deleted"] });
      // Restoring an income-tagged transaction recomputes this plan's net income.
      queryClient.invalidateQueries({ queryKey: ["plan", planId] });
      queryClient.invalidateQueries({ queryKey: ["plans"] });
    },
  });
}
