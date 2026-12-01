"use client";

import { use, useState, useMemo, useRef, useEffect, useCallback, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { resolveImportRows, countMissingAccountType } from "@/lib/import-account-type";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import Papa from "papaparse";
import { usePlan, useManageTransactionType } from "@/hooks/use-spending-plan";
import { useAddLineItem, useDeleteLineItem, useRenameCategory } from "@/hooks/use-line-items";
import {
  useTransactions,
  useDeletedTransactions,
  useImportTransactions,
  useAssignCategory,
  useAutoCategorize,
  useDeleteTransaction,
  useRestoreTransaction,
  useAddTransaction,
  useUpdateTransactionType,
  useUpdateTransactionAccountType,
  useDeleteAllTransactions,
  useBulkDeleteTransactions,
  useBulkRestoreTransactions,
  useUpdateTransactionDescription,
} from "@/hooks/use-transactions";
import { Button } from "@/components/ui/button";
import { GuidedTour } from "@/components/tour/guided-tour";
import { TRANSACTIONS_TOUR } from "@/components/tour/tours";
import { formatDateMDY, formatSignedCurrency, sumAsSpending } from "@/lib/transaction-display";
import { TRANSFER_CATEGORY, TRANSFER_LABEL } from "@csp/shared";
import type { CsvTransaction, Transaction } from "@csp/shared";

const SECTION_LABELS: Record<string, string> = {
  fixed_costs: "Fixed Costs",
  investments: "Investments",
  savings: "Savings Goals",
  income: "Income",
};

// ─── Category Dropdown ────────────────────────────────────────────────────────

interface CategoryOption {
  value: string;
  label: string;
  itemId: string;
  section: string;
}

interface CategorySelectProps {
  transaction: Transaction;
  categories: CategoryOption[];
  onSelect: (transaction: Transaction, value: string) => void;
  onAdd: (transaction: Transaction, label: string, section: "fixed_costs" | "income") => Promise<void>;
  onDelete: (itemId: string) => Promise<void>;
  onRename: (itemId: string, oldLabel: string, newLabel: string) => Promise<void>;
  locked?: boolean;
}

type MenuPos = { left: number; width: number; top?: number; bottom?: number };

function CategorySelect({ transaction, categories, onSelect, onAdd, onDelete, onRename, locked = false }: CategorySelectProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null);
  const [editMode, setEditMode] = useState(false);
  // Which section's "Add" form is open, if any — replaces a plain boolean since
  // there are now two independent Add actions (Fixed Costs and Income).
  const [addingSection, setAddingSection] = useState<"fixed_costs" | "income" | null>(null);
  const [newLabel, setNewLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // The menu is rendered in a portal with fixed positioning so it never grows
  // the table's scroll container (which would add a scrollbar and flicker).
  const computeMenuPos = useCallback((): MenuPos | null => {
    const btn = buttonRef.current;
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    const WIDTH = 288;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - WIDTH - 8));
    const dropUp = window.innerHeight - rect.bottom < 300;
    return dropUp
      ? { left, width: WIDTH, bottom: window.innerHeight - rect.top + 4 }
      : { left, width: WIDTH, top: rect.bottom + 4 };
  }, []);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (dropdownRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
      setEditMode(false);
      setRenamingId(null);
    }
    function reposition() {
      setMenuPos(computeMenuPos());
    }
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, computeMenuPos]);

  function handleToggle() {
    if (!open) {
      setMenuPos(computeMenuPos());
    } else {
      setEditMode(false);
      setRenamingId(null);
    }
    setOpen((v) => !v);
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const label = newLabel.trim();
    if (!label || !addingSection) return;
    setSaving(true);
    await onAdd(transaction, label, addingSection);
    setNewLabel("");
    setAddingSection(null);
    setSaving(false);
  }

  async function handleDelete(itemId: string) {
    setDeletingId(itemId);
    await onDelete(itemId);
    setDeletingId(null);
  }

  // A transaction tagged to a subcategory that no longer exists in this plan is
  // treated as uncategorized — no orphan styling, it just reads "Uncategorized".
  // Transfer is a system category with no plan line item, so it's never orphaned.
  const isTransfer = transaction.spendingCategory === TRANSFER_CATEGORY;
  const isOrphaned =
    !isTransfer &&
    !!transaction.spendingSubcategory &&
    !categories.some((c) => c.label === transaction.spendingSubcategory);
  const currentLabel = isTransfer
    ? TRANSFER_LABEL
    : isOrphaned
    ? ""
    : transaction.spendingSubcategory ||
      (transaction.spendingCategory ? SECTION_LABELS[transaction.spendingCategory] ?? transaction.spendingCategory : "");
  const isCategorized = !!transaction.spendingCategory && !isOrphaned;
  const isIncomeCategorized = isCategorized && transaction.spendingCategory === "income";
  // Chip colors by kind, so a transfer or income row reads at a glance in a long table.
  const kind: "uncategorized" | "fixed" | "income" | "transfer" = !isCategorized
    ? "uncategorized"
    : isTransfer
    ? "transfer"
    : isIncomeCategorized
    ? "income"
    : "fixed";
  const TRIGGER_STYLES: Record<typeof kind, { chip: string; dot: string }> = {
    uncategorized: {
      chip: "border border-dashed border-gray-300 text-gray-400 bg-white hover:border-[var(--color-orange)] hover:text-[var(--color-orange)]",
      dot: "bg-gray-300",
    },
    fixed: {
      chip: "bg-[#15302F]/[0.07] text-[#15302F] border border-[#15302F]/20 font-medium hover:bg-[#15302F]/[0.12] hover:shadow-sm",
      dot: "bg-[#15302F]",
    },
    income: {
      chip: "bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium hover:bg-emerald-100/70 hover:shadow-sm",
      dot: "bg-emerald-500",
    },
    transfer: {
      chip: "bg-indigo-50 text-indigo-700 border border-indigo-200 font-medium hover:bg-indigo-100/70 hover:shadow-sm",
      dot: "bg-indigo-400",
    },
  };

  if (addingSection) {
    return (
      <form onSubmit={handleAdd} className="flex items-center gap-1">
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          placeholder={addingSection === "income" ? "Income category name…" : "Category name…"}
          className="flex-1 min-w-0 text-xs border border-[var(--color-orange)] rounded px-2 py-1 font-sans focus:outline-none bg-white"
          autoFocus
        />
        <button
          type="submit"
          disabled={saving || !newLabel.trim()}
          className="text-xs font-medium text-[var(--color-orange)] hover:opacity-70 disabled:opacity-40 shrink-0"
        >
          {saving ? "…" : "Add"}
        </button>
        <button
          type="button"
          onClick={() => { setAddingSection(null); setNewLabel(""); }}
          className="text-xs text-gray-400 hover:text-gray-600 shrink-0"
        >
          ✕
        </button>
      </form>
    );
  }

  // Income only makes sense for a deposit. A transaction already tagged income
  // despite a non-positive amount (e.g. a sign-convention re-import flip) still
  // needs to be visible and correctable — it's carried through separately so it
  // renders even though it wouldn't otherwise qualify.
  const isDeposit = transaction.amount > 0;
  const fixedOptions = categories.filter((c) => c.section === "fixed_costs");
  const incomeOptions = categories.filter((c) => c.section === "income");
  const assignedIncomeOption =
    !isDeposit && transaction.spendingCategory === "income"
      ? incomeOptions.find((o) => o.label === transaction.spendingSubcategory)
      : undefined;

  // `system` options (Transfer) have no plan line item behind them, so there is
  // nothing to rename or delete — edit mode simply doesn't apply to them.
  function renderOption(opt: CategoryOption, flagged = false, system = false) {
    const selected =
      transaction.spendingCategory === opt.section && transaction.spendingSubcategory === opt.label;
    const editable = editMode && !system;
    return (
      <div
        key={opt.value}
        className={`group/opt flex items-center transition-colors hover:bg-[#F5EEE4] ${selected ? "bg-[#F5EEE4]/70" : ""}`}
      >
        {editable && renamingId === opt.itemId ? (
          <form
            className="flex items-center gap-1 flex-1 px-2 py-1"
            onSubmit={async (e) => {
              e.preventDefault();
              const trimmed = renameValue.trim();
              if (trimmed && trimmed !== opt.label) {
                setSaving(true);
                await onRename(opt.itemId, opt.label, trimmed);
                setSaving(false);
              }
              setRenamingId(null);
            }}
          >
            <input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") setRenamingId(null); }}
              className="flex-1 min-w-0 text-xs border border-[var(--color-orange)] rounded px-1.5 py-0.5 font-sans focus:outline-none bg-white"
              autoFocus
              disabled={saving}
            />
            <button type="submit" disabled={saving || !renameValue.trim()} className="text-xs text-[var(--color-orange)] hover:opacity-70 disabled:opacity-40 shrink-0 font-medium">
              {saving ? "…" : "Save"}
            </button>
            <button type="button" onClick={() => setRenamingId(null)} className="text-xs text-gray-400 hover:text-gray-600 shrink-0">✕</button>
          </form>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                if (editable) { setRenamingId(opt.itemId); setRenameValue(opt.label); }
                else { onSelect(transaction, opt.value); setOpen(false); }
              }}
              className={`flex-1 min-w-0 text-left text-xs pl-3 pr-2 py-2 font-sans flex items-center gap-2 ${
                flagged ? "text-amber-700" : selected ? "font-semibold text-[#15302F]" : "text-gray-700"
              }`}
              title={flagged ? "Not a deposit — retag or clear this category" : opt.label}
            >
              <span className="truncate">{flagged && "⚠ "}{opt.label}</span>
              {selected && !editable && <span className="ml-auto shrink-0 text-[10px] text-[var(--color-orange)]">✓</span>}
            </button>
            {editable && (
              <>
                <button
                  type="button"
                  onClick={() => { setRenamingId(opt.itemId); setRenameValue(opt.label); }}
                  className="shrink-0 px-1.5 py-1.5 text-gray-300 hover:text-[var(--color-orange)]"
                  title="Rename"
                >
                  ✎
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); handleDelete(opt.itemId); }}
                  disabled={deletingId === opt.itemId}
                  className="shrink-0 px-1.5 py-1.5 text-[10px] text-gray-300 hover:text-red-400 disabled:opacity-40"
                  title="Delete"
                >
                  ✕
                </button>
              </>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div ref={dropdownRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={handleToggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={currentLabel || "Uncategorized"}
        className={`w-full text-xs text-left rounded-lg pl-2 pr-1.5 py-1.5 font-sans flex items-center gap-1.5 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-orange)]/40 ${
          TRIGGER_STYLES[kind].chip
        } ${open ? "ring-2 ring-[var(--color-orange)]/30" : ""}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${TRIGGER_STYLES[kind].dot}`} aria-hidden="true" />
        <span className="truncate flex-1">{currentLabel || "Uncategorized"}</span>
        <span className={`text-[9px] opacity-50 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true">▾</span>
      </button>

      {open && menuPos && createPortal(
        <div
          ref={menuRef}
          style={{ position: "fixed", left: menuPos.left, top: menuPos.top, bottom: menuPos.bottom, width: menuPos.width }}
          className="z-[60] bg-white border border-gray-200 rounded-xl shadow-xl ring-1 ring-black/5 overflow-hidden"
        >
          {/* Scrollable category list */}
          <div className="max-h-64 overflow-y-auto" style={{ scrollbarGutter: "stable" }} role="listbox">
            <button
              type="button"
              onClick={() => { onSelect(transaction, ""); setOpen(false); }}
              className={`w-full text-left text-xs px-3 py-2 hover:bg-[#F5EEE4] font-sans italic flex items-center gap-2 transition-colors ${
                !isCategorized ? "text-[#15302F] font-semibold not-italic" : "text-gray-400"
              }`}
            >
              Uncategorized
              {!isCategorized && <span className="ml-auto text-[10px] text-[var(--color-orange)]">✓</span>}
            </button>

            <div className="sticky top-0 z-10 flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gray-500 bg-gray-50/95 backdrop-blur border-y border-gray-100">
              <span className="w-1.5 h-1.5 rounded-full bg-[#15302F]" aria-hidden="true" />
              Fixed Costs
            </div>
            {fixedOptions.map((opt) => renderOption(opt))}

            <div className="sticky top-0 z-10 flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gray-500 bg-gray-50/95 backdrop-blur border-y border-gray-100">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              Income
            </div>
            {isDeposit ? (
              incomeOptions.length > 0 ? (
                incomeOptions.map((opt) => renderOption(opt))
              ) : (
                <div className="px-3 py-2 text-xs text-gray-400 italic font-sans">No income categories yet</div>
              )
            ) : assignedIncomeOption ? (
              renderOption(assignedIncomeOption, true)
            ) : (
              <div className="px-3 py-2 text-xs text-gray-400 italic font-sans">Income applies to deposits only</div>
            )}

            {/* System category: money moving between your own accounts. Available
                for both the outgoing and incoming leg, and kept out of the plan. */}
            <div className="sticky top-0 z-10 flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gray-500 bg-gray-50/95 backdrop-blur border-y border-gray-100">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" aria-hidden="true" />
              Transfer
            </div>
            {renderOption({
              value: `${TRANSFER_CATEGORY}:${TRANSFER_LABEL}`,
              label: TRANSFER_LABEL,
              itemId: TRANSFER_CATEGORY,
              section: TRANSFER_CATEGORY,
            }, false, true)}
            <div className="px-3 pb-2 text-[10px] text-gray-400 font-sans leading-snug">
              Moving money between your own accounts. Not counted in your plan.
            </div>
          </div>

          {/* Fixed footer — always visible regardless of scroll */}
          {locked ? (
            <div className="border-t border-gray-100 px-3 py-2 text-[10px] text-amber-700 bg-amber-50 font-sans">
              🔒 Locked plan — unlock from the plan page to edit categories.
            </div>
          ) : (
          <div className="border-t border-gray-100">
            {editMode ? (
              <div className="flex">
                <button
                  type="button"
                  onClick={() => { setOpen(false); setAddingSection("fixed_costs"); }}
                  className="flex-1 text-left text-xs px-3 py-2 hover:bg-[#F5EEE4] font-sans text-[var(--color-orange)]"
                >
                  ＋ Fixed cost
                </button>
                {isDeposit && (
                  <button
                    type="button"
                    onClick={() => { setOpen(false); setAddingSection("income"); }}
                    className="flex-1 text-left text-xs px-3 py-2 hover:bg-[#F5EEE4] font-sans text-emerald-700 border-l border-gray-100"
                  >
                    ＋ Income
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setEditMode(false); setRenamingId(null); }}
                  className="text-xs px-3 py-2 hover:bg-[#F5EEE4] font-sans text-gray-500 border-l border-gray-100"
                >
                  Done
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setEditMode(true)}
                className="w-full text-left text-xs px-3 py-2 hover:bg-[#F5EEE4] font-sans text-gray-500 flex items-center gap-1.5"
              >
                <span>✎</span> Edit categories
              </button>
            )}
          </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

// ─── Description cell ─────────────────────────────────────────────────────────

interface DescriptionCellProps {
  transaction: Transaction;
  onSave: (transactionId: string, description: string) => Promise<void>;
}

/**
 * Click the text to expand it and read the whole description; click the pencil
 * (or "Edit" once expanded) to rename it. Saving a new wording also teaches the
 * category memory, so a cleaned-up name keeps auto-categorizing next time.
 */
function DescriptionCell({ transaction, onSave }: DescriptionCellProps) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(transaction.description);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function startEdit() {
    setDraft(transaction.description);
    setError("");
    setEditing(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const next = draft.trim();
    if (!next) return setError("Description can't be empty.");
    if (next === transaction.description) return setEditing(false);
    setSaving(true);
    setError("");
    try {
      await onSave(transaction.id, next);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the description.");
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <form onSubmit={save} className="space-y-1">
        <div className="flex items-center gap-1">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setEditing(false); }}
            maxLength={500}
            disabled={saving}
            aria-label="Description"
            className="flex-1 min-w-0 text-xs border border-[var(--color-orange)] rounded px-2 py-1 font-sans focus:outline-none bg-white"
            autoFocus
          />
          <button
            type="submit"
            disabled={saving || !draft.trim()}
            className="text-xs font-medium text-[var(--color-orange)] hover:opacity-70 disabled:opacity-40 shrink-0"
          >
            {saving ? "…" : "Save"}
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            disabled={saving}
            className="text-xs text-gray-400 hover:text-gray-600 shrink-0"
            aria-label="Cancel editing"
          >
            ✕
          </button>
        </div>
        {error && <p className="text-[10px] text-red-500 font-sans">{error}</p>}
      </form>
    );
  }

  // The pencil sits right at the end of the text — after the truncated line when
  // collapsed, and after the last word when expanded — not at the cell's far edge.
  const pencil = (
    <button
      type="button"
      onClick={startEdit}
      className="shrink-0 align-baseline text-gray-400 hover:text-[var(--color-orange)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-xs leading-none"
      title="Edit description"
      aria-label="Edit description"
    >
      ✎
    </button>
  );
  const badges = (
    <>
      {!transaction.isManual && (
        <span className="shrink-0 text-[9px] px-1 py-0.5 rounded bg-purple-100 text-purple-700 font-medium">imp</span>
      )}
      {transaction.isDuplicate && (
        <span className="shrink-0 text-[9px] px-1 py-0.5 rounded bg-amber-100 text-amber-700 font-medium">dup</span>
      )}
      {transaction.isManual && (
        <span className="shrink-0 text-[9px] px-1 py-0.5 rounded bg-blue-100 text-blue-700 font-medium">man</span>
      )}
    </>
  );

  return (
    <div className="min-w-0">
      {expanded ? (
        <div className="flex items-start gap-1">
          <p className="min-w-0 flex-1 text-xs text-gray-800 whitespace-normal break-words">
            <button
              type="button"
              onClick={() => setExpanded(false)}
              aria-expanded
              title="Click to collapse"
              className="inline text-left cursor-pointer"
            >
              {transaction.description}
            </button>{" "}
            {pencil}
          </p>
          {badges}
        </div>
      ) : (
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            title="Click to show the full description"
            className="min-w-0 text-left cursor-pointer"
          >
            <span className="block truncate text-gray-800 text-xs">{transaction.description}</span>
          </button>
          {pencil}
          {badges}
        </div>
      )}
      {expanded && transaction.originalDescription && (
        <p className="mt-0.5 text-[10px] text-gray-400 font-sans break-words">
          Bank text: {transaction.originalDescription}
        </p>
      )}
    </div>
  );
}

// ─── Import Modal ─────────────────────────────────────────────────────────────

interface ImportModalProps {
  onClose: () => void;
  onImport: (rows: CsvTransaction[], skippedDuplicates: number) => Promise<void>;
  isImporting: boolean;
  existingTransactions: Transaction[];
}

// How a bank represents amounts in its CSV. We normalize everything to the app's
// internal convention (spending negative, income positive) at import time.
type SignConvention = "negative" | "positive" | "split";

const MAX_FILE_SIZE_MB = 5;
const MAX_ROWS = 10_000;

function pick(row: Record<string, string>, ...keys: string[]): string {
  for (const k of keys) if (row[k]) return row[k];
  return "";
}

function normalizeDate(s: string): string {
  if (!s) return "";
  // Already ISO YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.split("T")[0];
  // MM/DD/YYYY or M/D/YYYY
  const parts = s.split("/");
  if (parts.length === 3) {
    const m = parseInt(parts[0], 10);
    const d = parseInt(parts[1], 10);
    let y = parseInt(parts[2], 10);
    if (parts[2].length === 2) y += 2000;
    if (isNaN(m) || isNaN(d) || isNaN(y) || m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return "";
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  return "";
}

function isValidDate(s: string): boolean {
  const n = normalizeDate(s);
  if (!n) return false;
  const dt = new Date(n);
  return !isNaN(dt.getTime()) && dt.getFullYear() >= 1900 && dt.getFullYear() <= 2100;
}

function normalizeType(raw: string): "Sale" | "Return" | "Payment" | "Adjustment" | "Debit" | "Credit" {
  const VALID = ["Sale", "Return", "Payment", "Adjustment", "Debit", "Credit"] as const;
  if ((VALID as readonly string[]).includes(raw)) return raw as typeof VALID[number];
  const u = raw.toUpperCase();
  if (u.includes("PMT") || u.includes("PAYMENT")) return "Payment";
  if (u.includes("XFER") || u.includes("TRANSFER") || u.includes("PARTNERFI") || u.includes("ACCT_")) return "Adjustment";
  if (u.includes("DEBIT") || u.includes("QUICKPAY_DEBIT") || u.includes("MISC_DEBIT")) return "Debit";
  if (u.includes("CREDIT") || u.includes("QUICKPAY_CREDIT")) return "Credit";
  if (u.includes("RETURN") || u.includes("REFUND")) return "Return";
  return "Sale";
}

function normalizeAccountType(raw: string): "credit_card" | "checking" | "savings" | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (v.includes("credit") || v.includes("card") || v.includes("cc")) return "credit_card";
  if (v.includes("checking")) return "checking";
  if (v.includes("saving")) return "savings";
  return undefined;
}

/**
 * Turn raw CSV records into transactions, applying the chosen sign convention so
 * that stored amounts always follow "spending negative, income positive".
 *   - negative: file already marks purchases negative (Chase) → keep as-is
 *   - positive: file marks purchases positive → flip all signs
 *   - split:    separate Debit (out) / Credit (in) columns → credit − debit
 */
function deriveRows(records: Record<string, string>[], convention: SignConvention): CsvTransaction[] {
  return records
    .map((row) => {
      const rawDate = pick(row, "Transaction Date", "Date", "Posting Date", "Trans Date", "TransDate");
      const rawPostDate = pick(row, "Post Date", "Posting Date", "Date", "Transaction Date");
      const transactionDate = normalizeDate(rawDate);
      const postDate = isValidDate(rawPostDate) ? normalizeDate(rawPostDate) : transactionDate;
      const description = pick(row, "Description", "Details", "Merchant", "Payee", "Name");
      if (!isValidDate(transactionDate) || !description) return null;

      let amount: number;
      if (convention === "split") {
        const credit = parseFloat(pick(row, "Credit")) || 0;
        const debit = parseFloat(pick(row, "Debit")) || 0;
        amount = credit - debit;
      } else {
        const raw = parseFloat(pick(row, "Amount", "Debit", "Credit")) || 0;
        amount = convention === "positive" ? -raw : raw;
      }

      return {
        transactionDate,
        postDate,
        description,
        category: pick(row, "Category") || undefined,
        type: normalizeType(pick(row, "Type", "Transaction Type", "Details")),
        amount,
        memo: pick(row, "Memo", "Note", "Notes") || undefined,
        accountType: normalizeAccountType(pick(row, "Account Type", "AccountType", "Account")),
      } as CsvTransaction;
    })
    .filter((t): t is CsvTransaction => t !== null);
}

/**
 * Remembered sign convention per account type, stored in localStorage. "" and
 * "from_file" both mean "use each row's own value" and share one storage key
 * so preferences saved before "from_file" became an explicit choice still apply.
 */
function signPrefKey(account: string): string {
  return account === "" || account === "from_file" ? "_default" : account;
}
function loadSignPref(account: string): SignConvention | null {
  if (typeof window === "undefined") return null;
  const v = window.localStorage.getItem(`csp:importSign:${signPrefKey(account)}`);
  return v === "negative" || v === "positive" || v === "split" ? v : null;
}
function saveSignPref(account: string, convention: SignConvention) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(`csp:importSign:${signPrefKey(account)}`, convention);
}

function ImportModal({ onClose, onImport, isImporting, existingTransactions }: ImportModalProps) {
  const [rawRecords, setRawRecords] = useState<Record<string, string>[]>([]);
  const [parseError, setParseError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  // For each parsed row at index i, has the user opted to import it even if flagged as a duplicate?
  const [keepDuplicate, setKeepDuplicate] = useState<Record<number, boolean>>({});
  // Account type to apply to the whole import. "" means nothing chosen yet (blocks
  // import — an explicit choice is mandatory). "from_file" keeps each row's own value.
  const [importAccount, setImportAccount] = useState<"" | "from_file" | "credit_card" | "checking" | "savings">("");
  // How the uploaded file represents amounts (spending negative/positive, or split columns).
  const [signConvention, setSignConvention] = useState<SignConvention>("negative");

  // Derive normalized transactions from the raw CSV rows + the chosen convention.
  // Re-runs instantly when the user changes the convention — no re-reading the file.
  const parsedRows = useMemo(() => deriveRows(rawRecords, signConvention), [rawRecords, signConvention]);

  // Remember the sign convention per account type: when the account changes,
  // preselect the value last used for that account (or the "negative" default).
  useEffect(() => {
    setSignConvention(loadSignPref(importAccount) ?? "negative");
  }, [importAccount]);

  // Flag each parsed row as duplicate based on existing transactions in the plan
  const rowIsDuplicate = useMemo(() => {
    // A row whose description was edited is still a duplicate when the bank's
    // original wording is imported again, so both texts count.
    const existingKeys = new Set(
      existingTransactions.flatMap((t) =>
        [t.description, t.originalDescription]
          .filter((d): d is string => !!d)
          .map((d) => `${t.transactionDate}|${d}|${Number(t.amount).toFixed(2)}`)
      )
    );
    return parsedRows.map(
      (r) => existingKeys.has(`${r.transactionDate}|${r.description}|${r.amount.toFixed(2)}`)
    );
  }, [parsedRows, existingTransactions]);

  const duplicateIndexes = rowIsDuplicate.flatMap((isDup, i) => (isDup ? [i] : []));
  const duplicateCount = duplicateIndexes.length;
  const keepCount = duplicateIndexes.filter((i) => keepDuplicate[i]).length;
  const skipCount = duplicateCount - keepCount;
  const rowsToImport = parsedRows.filter((_, i) => !rowIsDuplicate[i] || keepDuplicate[i]);
  const missingAccountTypeCount = countMissingAccountType(rowsToImport);

  function parseFile(file: File) {
    setParseError("");
    if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
      setParseError(`File is too large. Maximum allowed size is ${MAX_FILE_SIZE_MB}MB.`);
      return;
    }
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        try {
          const rows = (results.data as Record<string, string>[]).slice(0, MAX_ROWS);
          // Sign normalization is applied later by deriveRows, so a convention
          // change re-derives without re-reading the file.
          if (deriveRows(rows, "negative").length === 0) {
            setParseError("No valid transactions found. Check that your CSV has Date and Description columns.");
            setRawRecords([]);
          } else {
            setRawRecords(rows);
          }
        } catch {
          setParseError("Failed to parse CSV. Please check the file format.");
        }
      },
      error: () => setParseError("Failed to read the file."),
    });
  }

  function isValidCsvFile(file: File): boolean {
    // Only check extension — MIME types for CSV are wildly inconsistent across
    // browsers and operating systems (e.g. Windows may report application/octet-stream).
    return file.name.toLowerCase().endsWith(".csv");
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isValidCsvFile(file)) {
      setParseError("Invalid file type. Please upload a .csv file.");
      return;
    }
    parseFile(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!isValidCsvFile(file)) {
      setParseError("Invalid file type. Please upload a .csv file.");
      return;
    }
    parseFile(file);
  }

  async function handleImport() {
    if (rowsToImport.length === 0 || importAccount === "") return;
    const rows = resolveImportRows(rowsToImport, importAccount);
    try {
      await onImport(rows, skipCount);
      saveSignPref(importAccount, signConvention);
      onClose();
    } catch {
      // parent has already shown the error in the summary banner
    }
  }

  function handleDownloadTemplate() {
    const headers = [
      "Transaction Date",
      "Post Date",
      "Description",
      "Category",
      "Type",
      "Amount",
      "Memo",
      "Account Type",
    ];
    const sample = [
      ["2026-01-15", "2026-01-16", "Whole Foods Market", "Groceries", "Sale", "-87.42", "", "Credit Card"],
      ["2026-01-15", "2026-01-15", "Salary Deposit", "Income", "Credit", "3500.00", "Monthly payroll", "Checking Account"],
    ];
    const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const csv =
      headers.map(escape).join(",") +
      "\n" +
      sample.map((row) => row.map(escape).join(",")).join("\n") +
      "\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "csp-transactions-template.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-[var(--color-cream)] rounded-2xl shadow-2xl w-full max-w-2xl mx-4 overflow-hidden">
        {/* Header */}
        <div className="bg-[#15302F] px-6 py-4 flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-[var(--color-warm-beige)]">
            Import Transactions
          </h2>
          <button
            onClick={onClose}
            className="text-[var(--color-warm-beige)] opacity-60 hover:opacity-100 text-xl leading-none"
          >
            ✕
          </button>
        </div>

        <div className="p-6 space-y-5">
          {parsedRows.length === 0 ? (
            /* Drop Zone */
            <div
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-xl p-10 text-center transition-colors ${
                isDragging
                  ? "border-[var(--color-orange)] bg-[var(--color-orange)]/5"
                  : "border-gray-300 hover:border-gray-400"
              }`}
            >
              <div className="text-4xl mb-3">📂</div>
              <p className="font-sans font-medium text-gray-700 mb-1">Drop your CSV file here</p>
              <p className="text-sm text-gray-500 font-sans mb-5">
                Supports Chase and compatible Transactions.csv formats
              </p>
              <label className="inline-flex items-center gap-2 cursor-pointer px-4 py-2 bg-[#15302F] text-[var(--color-warm-beige)] text-sm font-medium rounded-lg hover:bg-[#15302F]/90 transition-colors font-sans">
                Browse File
                <input type="file" accept=".csv,.CSV" onChange={handleFileChange} className="hidden" />
              </label>
              <p className="mt-4 text-xs text-gray-500 font-sans">
                Not sure of the format?{" "}
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="text-[var(--color-orange)] hover:underline font-medium"
                >
                  Download CSV template
                </button>
              </p>
              {parseError && (
                <p className="mt-3 text-sm text-red-500 font-sans">{parseError}</p>
              )}
            </div>
          ) : (
            /* Preview */
            <div>
              <div className="flex items-center justify-between mb-3">
                <p className="font-sans font-medium text-gray-700">
                  <span className="text-[#15302F] font-bold">{parsedRows.length}</span> transactions ready to import
                  {duplicateCount > 0 && (
                    <span className="ml-2 text-xs text-amber-700">
                      ({duplicateCount} possible duplicate{duplicateCount === 1 ? "" : "s"})
                    </span>
                  )}
                </p>
                <button
                  onClick={() => { setRawRecords([]); setKeepDuplicate({}); }}
                  className="text-xs text-gray-400 hover:text-gray-600 font-sans"
                >
                  Change file
                </button>
              </div>

              <div className="mb-3 flex items-center gap-2 flex-wrap">
                <label className="text-xs font-medium text-gray-600 font-sans">
                  Account type for this import: <span className="text-[var(--color-orange)]">*</span>
                </label>
                <select
                  value={importAccount}
                  onChange={(e) => setImportAccount(e.target.value as typeof importAccount)}
                  className={`px-2.5 py-1.5 border rounded-lg text-xs font-sans bg-white focus:outline-none focus:border-[var(--color-orange)] ${
                    importAccount === "" ? "border-amber-300" : "border-gray-200"
                  }`}
                >
                  <option value="" disabled>Select an account type…</option>
                  <option value="from_file">Use each row&apos;s value from the file</option>
                  <option value="credit_card">Credit Card</option>
                  <option value="checking">Checking Account</option>
                  <option value="savings">Savings Account</option>
                </select>
                {importAccount && importAccount !== "from_file" && (
                  <span className="text-[11px] text-gray-400 font-sans">applied to all {rowsToImport.length} rows</span>
                )}
              </div>

              {importAccount === "from_file" && missingAccountTypeCount > 0 && (
                <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                  <p className="text-xs text-amber-800 font-sans">
                    <span className="font-semibold">{missingAccountTypeCount}</span> row{missingAccountTypeCount === 1 ? "" : "s"} {missingAccountTypeCount === 1 ? "doesn't" : "don't"} specify an account type in the file — {missingAccountTypeCount === 1 ? "it'll" : "they'll"} import without one. Pick a specific account type above to apply it to every row instead.
                  </p>
                </div>
              )}

              <div className="mb-3 flex items-center gap-2 flex-wrap">
                <label className="text-xs font-medium text-gray-600 font-sans">Amounts in this file:</label>
                <select
                  value={signConvention}
                  onChange={(e) => setSignConvention(e.target.value as SignConvention)}
                  className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans bg-white focus:outline-none focus:border-[var(--color-orange)]"
                >
                  <option value="negative">Purchases are negative (e.g. Chase)</option>
                  <option value="positive">Purchases are positive</option>
                  <option value="split">Separate Debit / Credit columns</option>
                </select>
                <span className="text-[11px] text-gray-400 font-sans">
                  green <span className="text-green-600 font-medium">+</span> rows are treated as income
                </span>
              </div>

              {duplicateCount > 0 && (
                <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 flex items-center justify-between gap-3">
                  <p className="text-xs text-amber-800 font-sans">
                    <span className="font-semibold">{skipCount}</span> will be skipped,{" "}
                    <span className="font-semibold">{keepCount}</span> will be imported anyway.
                    Tick the checkbox on a duplicate row to import it.
                  </p>
                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const next: Record<number, boolean> = {};
                        duplicateIndexes.forEach((i) => { next[i] = true; });
                        setKeepDuplicate(next);
                      }}
                      className="text-xs text-amber-800 hover:underline font-medium"
                    >
                      Import all
                    </button>
                    <button
                      type="button"
                      onClick={() => setKeepDuplicate({})}
                      className="text-xs text-amber-800 hover:underline font-medium"
                    >
                      Skip all
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-64 overflow-y-auto border border-gray-200 rounded-lg">
                <table className="w-full text-sm font-sans border-collapse">
                  <thead className="sticky top-0 z-10">
                    <tr>
                      <th className="w-8 px-2 py-2 bg-[#15302F]"></th>
                      <th className="text-left px-3 py-2 text-[var(--color-warm-beige)] text-xs font-medium bg-[#15302F]">Date</th>
                      <th className="text-left px-3 py-2 text-[var(--color-warm-beige)] text-xs font-medium bg-[#15302F]">Description</th>
                      <th className="text-right px-3 py-2 text-[var(--color-warm-beige)] text-xs font-medium bg-[#15302F]">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedRows.slice(0, 30).map((row, i) => {
                      const isDup = rowIsDuplicate[i];
                      const keep = !!keepDuplicate[i];
                      return (
                        <tr
                          key={i}
                          className={
                            isDup
                              ? (keep ? "bg-amber-100 text-gray-700" : "bg-amber-50 text-gray-400")
                              : i % 2 === 0 ? "bg-white text-gray-700" : "bg-[#F5EEE4] text-gray-700"
                          }
                        >
                          <td className="w-8 px-2 py-1.5 text-center">
                            {isDup ? (
                              <input
                                type="checkbox"
                                checked={keep}
                                onChange={(e) => setKeepDuplicate((prev) => ({ ...prev, [i]: e.target.checked }))}
                                title={keep ? "Import this duplicate" : "Skip this duplicate"}
                              />
                            ) : (
                              <span className="text-emerald-600 text-[10px]">●</span>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-xs text-gray-500 whitespace-nowrap">{formatDateMDY(row.transactionDate)}</td>
                          <td className="px-3 py-1.5 text-xs truncate max-w-xs">
                            {row.description}
                            {isDup && (
                              <span className="ml-2 text-[10px] uppercase tracking-wide text-amber-700">dup</span>
                            )}
                          </td>
                          <td className={`px-3 py-1.5 text-xs text-right tabular-nums font-medium ${row.amount > 0 ? "text-green-600" : "text-gray-700"}`}>
                            {row.amount > 0 ? "+" : ""}${Math.abs(row.amount).toFixed(2)}
                          </td>
                        </tr>
                      );
                    })}
                    {parsedRows.length > 30 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-2 text-xs text-center text-gray-400">
                          …and {parsedRows.length - 30} more
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Progress bar — indeterminate while a request is in flight */}
        {isImporting && (
          <div className="px-6 pb-2">
            <div className="h-1 w-full overflow-hidden rounded-full bg-gray-100">
              <div className="h-full w-1/3 animate-pulse bg-[var(--color-orange)]" />
            </div>
            <p className="mt-1 text-[10px] text-gray-500 font-sans uppercase tracking-wide">
              Saving transactions and auto-categorizing…
            </p>
          </div>
        )}

        {/* Footer */}
        <div className="px-6 pb-6 flex justify-end gap-3">
          <Button variant="ghost" onClick={onClose} disabled={isImporting}>Cancel</Button>
          {parsedRows.length > 0 && (
            <Button
              onClick={handleImport}
              disabled={isImporting || rowsToImport.length === 0 || importAccount === ""}
              title={importAccount === "" ? "Select an account type first" : undefined}
            >
              {isImporting ? "Importing…" : `Import ${rowsToImport.length} Transaction${rowsToImport.length === 1 ? "" : "s"}`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Add Transaction Modal ────────────────────────────────────────────────────

interface AddTransactionModalProps {
  onClose: () => void;
  onAdd: (data: {
    transactionDate: string;
    description: string;
    type: string;
    amount: number;
    memo?: string;
    accountType?: "credit_card" | "checking" | "savings";
  }) => Promise<void>;
  isAdding: boolean;
}

function AddTransactionModal({ onClose, onAdd, isAdding }: AddTransactionModalProps) {
  const today = new Date().toISOString().split("T")[0];
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState("");
  const [type, setType] = useState("Sale");
  // "" = not set, same as the "—" a transaction shows in the Account column.
  const [accountType, setAccountType] = useState<"" | "credit_card" | "checking" | "savings">("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const amt = parseFloat(amount);
    if (!description.trim()) return setError("Description is required.");
    if (isNaN(amt) || amt === 0) return setError("Enter a valid amount.");
    await onAdd({
      transactionDate: date,
      description: description.trim(),
      type,
      amount: amt,
      memo: memo.trim() || undefined,
      accountType: accountType || undefined,
    });
    onClose();
  }

  const inputCls = "w-full px-3 py-2 border border-gray-200 rounded-lg font-sans text-sm focus:outline-none focus:border-[var(--color-orange)] bg-white";
  const labelCls = "block text-xs font-medium text-gray-600 mb-1 font-sans";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-[var(--color-cream)] rounded-2xl shadow-2xl w-full max-w-md mx-4 overflow-hidden">
        <div className="bg-[#15302F] px-6 py-4 flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-[var(--color-warm-beige)]">Add Transaction</h2>
          <button onClick={onClose} className="text-[var(--color-warm-beige)] opacity-60 hover:opacity-100 text-xl leading-none">✕</button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Date</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} required />
            </div>
            <div>
              <label className={labelCls}>Type</label>
              <select value={type} onChange={(e) => setType(e.target.value)} className={inputCls}>
                <option value="Sale">Sale</option>
                <option value="Return">Return</option>
                <option value="Payment">Payment</option>
                <option value="Debit">Debit</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Account</label>
            <select
              value={accountType}
              onChange={(e) => setAccountType(e.target.value as typeof accountType)}
              className={inputCls}
            >
              <option value="">— Not set —</option>
              {ACCOUNT_TYPES.map((a) => (
                <option key={a.value} value={a.value}>{a.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelCls}>Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Whole Foods Market"
              className={inputCls}
              autoFocus
            />
          </div>

          <div>
            <label className={labelCls}>Amount</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
              <input
                type="number"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className={`${inputCls} pl-7`}
              />
            </div>
            <p className="text-[10px] text-gray-400 mt-1 font-sans">Use negative for expenses (e.g. -42.50), positive for credits</p>
          </div>

          <div>
            <label className={labelCls}>Memo <span className="text-gray-400 font-normal">(optional)</span></label>
            <input type="text" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Note…" className={inputCls} />
          </div>

          {error && <p className="text-sm text-red-500 font-sans">{error}</p>}

          <div className="flex justify-end gap-3 pt-2">
            <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={isAdding}>{isAdding ? "Adding…" : "Add Transaction"}</Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Account Select ───────────────────────────────────────────────────────────

const ACCOUNT_TYPES = [
  { value: "credit_card", label: "Credit Card", style: "bg-rose-100 text-rose-700" },
  { value: "checking", label: "Checking", style: "bg-sky-100 text-sky-700" },
  { value: "savings", label: "Savings", style: "bg-emerald-100 text-emerald-700" },
] as const;

interface AccountSelectProps {
  transaction: Transaction;
  onSelect: (id: string, accountType: "credit_card" | "checking" | "savings" | null) => void;
  disabled?: boolean;
}

function AccountSelect({ transaction, onSelect, disabled = false }: AccountSelectProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handle(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [open]);

  const current = ACCOUNT_TYPES.find((a) => a.value === transaction.accountType);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        className={`inline-flex items-center justify-center text-[10px] px-1.5 py-0.5 rounded-full font-medium whitespace-nowrap min-w-[68px] ${
          current ? current.style : "bg-gray-100 text-gray-400 border border-dashed border-gray-300"
        } ${!disabled ? "hover:ring-2 hover:ring-offset-1 hover:ring-gray-300 cursor-pointer" : "cursor-default"}`}
        title="Click to set account type"
      >
        {current ? current.label : "—"}
      </button>
      {open && (
        <div className="absolute z-50 mt-1 left-0 bg-white border border-gray-300 rounded-lg shadow-2xl ring-1 ring-black/5 overflow-hidden min-w-[140px]">
          <button
            onClick={() => { onSelect(transaction.id, null); setOpen(false); }}
            className="w-full text-left px-3 py-1.5 text-xs hover:bg-gray-50 font-sans text-gray-500"
          >
            Clear
          </button>
          {ACCOUNT_TYPES.map((opt) => (
            <button
              key={opt.value}
              onClick={() => { onSelect(transaction.id, opt.value); setOpen(false); }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-gray-50 font-sans flex items-center gap-2"
            >
              <span className={`inline-block px-1.5 py-0.5 rounded-full font-medium ${opt.style}`}>
                {opt.label}
              </span>
              {transaction.accountType === opt.value && <span className="ml-auto text-gray-400 text-[10px]">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Type Select ──────────────────────────────────────────────────────────────

// "Adjustment" was removed as a selectable type, but stays in TYPE_STYLES below
// so any transaction still carrying it from before renders with a real color
// instead of falling back to the generic "custom type" style.
const BUILT_IN_TYPES = ["Sale", "Return", "Payment", "Debit", "Credit"] as const;
type BuiltInType = (typeof BUILT_IN_TYPES)[number];

const TYPE_STYLES: Record<string, string> = {
  Sale: "bg-[#EEE3D2] text-[#15302F]",
  Return: "bg-green-100 text-green-700",
  Payment: "bg-gray-100 text-gray-500",
  Adjustment: "bg-sky-100 text-sky-700",
  Debit: "bg-orange-100 text-orange-700",
  Credit: "bg-teal-100 text-teal-700",
};

const CUSTOM_TYPE_STYLE = "bg-purple-100 text-purple-700";

interface TypeSelectProps {
  transaction: Transaction;
  customTypes: string[];
  onSelect: (transactionId: string, type: string) => void;
  onAddType: (type: string) => Promise<void>;
  onDeleteType: (type: string) => Promise<void>;
  disabled?: boolean;
}

function TypeSelect({ transaction, customTypes, onSelect, onAddType, onDeleteType, disabled }: TypeSelectProps) {
  const [open, setOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [newType, setNewType] = useState("");
  const [deletingType, setDeletingType] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setEditMode(false);
        setIsAdding(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const current = transaction.type;
  const typeStyle = TYPE_STYLES[current] ?? CUSTOM_TYPE_STYLE;
  const allTypes = [...BUILT_IN_TYPES, ...customTypes];

  async function handleAddType(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newType.trim();
    if (!trimmed) return;
    setIsAdding(true);
    await onAddType(trimmed);
    setNewType("");
    setIsAdding(false);
  }

  async function handleDelete(type: string) {
    setDeletingType(type);
    await onDeleteType(type);
    setDeletingType(null);
  }

  return (
    // max-w-full + truncate: the table uses a fixed layout, so a long custom type
    // name must shorten inside its column rather than spill into Account.
    <div ref={ref} className="relative inline-block max-w-full align-middle">
      <button
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        className={`max-w-full truncate align-middle text-xs px-2 py-0.5 rounded-full font-medium transition-all ${typeStyle} ${
          !disabled ? "hover:ring-2 hover:ring-offset-1 hover:ring-gray-300 cursor-pointer" : "cursor-default"
        }`}
        title={`${current} — click to change type`}
      >
        {current}
      </button>
      {open && (
        <div className="absolute z-50 mt-1 left-0 bg-white border border-gray-300 rounded-lg shadow-2xl ring-1 ring-black/5 overflow-hidden min-w-[160px]">
          {/* Scrollable list */}
          <div className="max-h-52 overflow-y-auto">
            {allTypes.map((type) => {
              const isCustom = !BUILT_IN_TYPES.includes(type as BuiltInType);
              return (
                <div key={type} className="flex items-center hover:bg-gray-50">
                  <button
                    onClick={() => { if (!editMode) { onSelect(transaction.id, type); setOpen(false); } }}
                    className="flex-1 text-left px-3 py-1.5 text-xs flex items-center gap-2"
                  >
                    <span className={`inline-block px-1.5 py-0.5 rounded-full font-medium ${TYPE_STYLES[type] ?? CUSTOM_TYPE_STYLE}`}>
                      {type}
                    </span>
                    {!editMode && type === current && <span className="ml-auto text-gray-400 text-[10px]">✓</span>}
                  </button>
                  {editMode && isCustom && (
                    <button
                      type="button"
                      onClick={() => handleDelete(type)}
                      disabled={deletingType === type}
                      className="shrink-0 px-2 py-1.5 text-[10px] text-gray-300 hover:text-red-400 disabled:opacity-40"
                      title="Delete type"
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Fixed footer */}
          <div className="border-t border-gray-100">
            {editMode ? (
              isAdding ? (
                <form onSubmit={handleAddType} className="flex items-center gap-1 px-2 py-1.5">
                  <input
                    value={newType}
                    onChange={(e) => setNewType(e.target.value)}
                    placeholder="Type name…"
                    className="flex-1 min-w-0 text-xs border border-[var(--color-orange)] rounded px-1.5 py-0.5 font-sans focus:outline-none bg-white"
                    autoFocus
                  />
                  <button type="submit" disabled={!newType.trim()} className="text-xs text-[var(--color-orange)] hover:opacity-70 disabled:opacity-40 font-medium shrink-0">Add</button>
                  <button type="button" onClick={() => { setIsAdding(false); setNewType(""); }} className="text-xs text-gray-400 shrink-0">✕</button>
                </form>
              ) : (
                <div className="flex">
                  <button
                    type="button"
                    onClick={() => setIsAdding(true)}
                    className="flex-1 text-left text-xs px-3 py-2 hover:bg-gray-50 font-sans text-[var(--color-orange)]"
                  >
                    ＋ New type
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditMode(false)}
                    className="text-xs px-3 py-2 hover:bg-gray-50 font-sans text-gray-500 border-l border-gray-100"
                  >
                    Done
                  </button>
                </div>
              )
            ) : (
              <button
                type="button"
                onClick={() => setEditMode(true)}
                className="w-full text-left text-xs px-3 py-2 hover:bg-gray-50 font-sans text-gray-500 flex items-center gap-1.5"
              >
                <span>✎</span> Edit types
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Select-all checkbox (supports the indeterminate visual state) ────────────

function SelectAllCheckbox({
  checked,
  indeterminate,
  onChange,
  title,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
  title: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={onChange}
      title={title}
      className="cursor-pointer"
    />
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

// Category-filter value for "no category". Not a plain "uncategorized" string,
// so it can never collide with a category someone actually named that.
const UNCATEGORIZED_FILTER = "__uncategorized__";

export default function TransactionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: planId } = use(params);
  return (
    <Suspense fallback={<div className="text-center py-12 text-gray-500 font-sans">Loading…</div>}>
      <TransactionsPageContent planId={planId} />
    </Suspense>
  );
}

function TransactionsPageContent({ planId }: { planId: string }) {
  const searchParams = useSearchParams();
  // A `?category=` URL param (e.g. from a dashboard pie-chart click) pre-fills
  // and opens the filter panel on first render.
  const categoryFromUrl = searchParams.get("category") ?? "";
  const queryClient = useQueryClient();
  const { data: plan } = usePlan(planId);
  const { data: transactions, isLoading } = useTransactions(planId);
  const importMutation = useImportTransactions(planId);
  const assignCategory = useAssignCategory();
  const autoCategorize = useAutoCategorize(planId);
  const deleteTransaction = useDeleteTransaction(planId);
  const restoreTransaction = useRestoreTransaction(planId);
  const { data: deletedTransactions } = useDeletedTransactions(planId);
  const addTransaction = useAddTransaction(planId);
  const updateType = useUpdateTransactionType(planId);
  const updateAccountType = useUpdateTransactionAccountType(planId);
  const addLineItem = useAddLineItem(planId);
  const deleteLineItem = useDeleteLineItem(planId);
  const renameCategory = useRenameCategory(planId);
  const deleteAllTransactions = useDeleteAllTransactions(planId);
  const bulkDeleteTransactions = useBulkDeleteTransactions(planId);
  const bulkRestoreTransactions = useBulkRestoreTransactions(planId);
  const updateDescription = useUpdateTransactionDescription(planId);
  const manageType = useManageTransactionType(planId);
  const [showImport, setShowImport] = useState(false);
  const [showAddTransaction, setShowAddTransaction] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [showFilters, setShowFilters] = useState(!!categoryFromUrl);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [showAutoCategorizeConfirm, setShowAutoCategorizeConfirm] = useState(false);
  const [autoCategorizeSummary, setAutoCategorizeSummary] = useState<
    { categorized: number; total: number; transfers: number; error?: string } | null
  >(null);
  // When on, the filter bar shows the live net total of whatever is currently filtered.
  const [showSum, setShowSum] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deletedSelectedIds, setDeletedSelectedIds] = useState<Set<string>>(new Set());
  const [lastImportSummary, setLastImportSummary] = useState<
    | { imported: number; categorized: number; skippedDuplicates: number; transferPairs: number; error?: string }
    | null
  >(null);

  // Filter state
  const [filterCategory, setFilterCategory] = useState(categoryFromUrl);
  const [filterKeyword, setFilterKeyword] = useState("");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [filterStatus, setFilterStatus] = useState<"" | "categorized" | "uncategorized" | "duplicates">("");
  const [filterAccount, setFilterAccount] = useState<"" | "credit_card" | "checking" | "savings" | "none">("");

  const hasFilters = filterCategory || filterKeyword || filterDateFrom || filterDateTo || filterStatus || filterAccount;

  // Subcategories actually assigned to at least one transaction
  // Auto-dismiss the import summary banner after a few seconds (unless it's an error)
  useEffect(() => {
    if (!lastImportSummary || lastImportSummary.error) return;
    const t = setTimeout(() => setLastImportSummary(null), 6000);
    return () => clearTimeout(t);
  }, [lastImportSummary]);

  useEffect(() => {
    if (!autoCategorizeSummary || autoCategorizeSummary.error) return;
    const t = setTimeout(() => setAutoCategorizeSummary(null), 8000);
    return () => clearTimeout(t);
  }, [autoCategorizeSummary]);

  // The deleted list's selection, minus anything already restored/removed —
  // derived rather than synced in an effect, so it can never be stale.
  const liveDeletedSelected = useMemo(() => {
    const live = new Set((deletedTransactions ?? []).map((t) => t.id));
    return new Set([...deletedSelectedIds].filter((id) => live.has(id)));
  }, [deletedSelectedIds, deletedTransactions]);

  const usedSubcategories = useMemo(() => {
    if (!transactions) return [];
    const seen = new Set<string>();
    for (const t of transactions) {
      if (t.spendingSubcategory) seen.add(t.spendingSubcategory);
    }
    return Array.from(seen).sort();
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    if (!transactions) return [];
    let result = transactions;
    if (filterStatus === "duplicates") {
      result = result.filter((t) => t.isDuplicate);
    } else if (filterStatus === "uncategorized") {
      result = result.filter((t) => !t.spendingCategory);
    } else if (filterStatus === "categorized") {
      result = result.filter((t) => !!t.spendingCategory);
    }
    if (filterCategory) {
      if (filterCategory === UNCATEGORIZED_FILTER) {
        result = result.filter((t) => !t.spendingCategory);
      } else {
        result = result.filter((t) => t.spendingSubcategory === filterCategory);
      }
    }
    if (filterKeyword) {
      const kw = filterKeyword.toLowerCase();
      result = result.filter((t) => t.description.toLowerCase().includes(kw));
    }
    if (filterDateFrom) {
      result = result.filter((t) => t.transactionDate >= filterDateFrom);
    }
    if (filterDateTo) {
      result = result.filter((t) => t.transactionDate <= filterDateTo);
    }
    if (filterAccount) {
      if (filterAccount === "none") {
        result = result.filter((t) => !t.accountType);
      } else {
        result = result.filter((t) => t.accountType === filterAccount);
      }
    }
    return result;
  }, [transactions, filterCategory, filterKeyword, filterDateFrom, filterDateTo, filterStatus, filterAccount]);

  // Drop any selection that no longer exists (e.g. deleted through another
  // action) so the count and bulk-delete request never reference stale ids.
  useEffect(() => {
    if (!transactions) return;
    const liveIds = new Set(transactions.map((t) => t.id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => liveIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [transactions]);

  const visibleSelectedCount = filteredTransactions.filter((t) => selectedIds.has(t.id)).length;
  const allVisibleSelected = filteredTransactions.length > 0 && visibleSelectedCount === filteredTransactions.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  function toggleSelectOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Selects/deselects only the currently filtered rows, not the whole plan —
  // consistent with how the import preview's "Import all" toggles a filtered set.
  function toggleSelectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        filteredTransactions.forEach((t) => next.delete(t.id));
      } else {
        filteredTransactions.forEach((t) => next.add(t.id));
      }
      return next;
    });
  }

  async function handleBulkDelete() {
    await bulkDeleteTransactions.mutateAsync(Array.from(selectedIds));
    setSelectedIds(new Set());
    setShowBulkDeleteConfirm(false);
  }

  const categoryOptions: CategoryOption[] = plan
    ? plan.lineItems
        .filter((i) => i.section === "fixed_costs" || i.section === "income")
        .map((i) => ({
          value: `${i.section}:${i.label}`,
          label: i.label,
          itemId: i.id,
          section: i.section,
        }))
        .sort((a, b) => a.label.localeCompare(b.label))
    : [];

  function handleCategorySelect(transaction: Transaction, value: string) {
    if (!value) {
      assignCategory.mutate({ transactionId: transaction.id, spendingCategory: null, spendingSubcategory: null });
    } else {
      const colonIdx = value.indexOf(":");
      const category = value.slice(0, colonIdx);
      const subcategory = value.slice(colonIdx + 1);
      assignCategory.mutate({ transactionId: transaction.id, spendingCategory: category || null, spendingSubcategory: subcategory || null });
    }
  }

  async function handleAddCategory(transaction: Transaction, label: string, section: "fixed_costs" | "income") {
    await addLineItem.mutateAsync({ section, label, amount: 0 });
    assignCategory.mutate({ transactionId: transaction.id, spendingCategory: section, spendingSubcategory: label });
  }

  async function handleDeleteCategory(itemId: string) {
    await deleteLineItem.mutateAsync(itemId);
  }

  async function handleRenameCategory(itemId: string, _oldLabel: string, newLabel: string) {
    await renameCategory.mutateAsync({ itemId, newLabel });
  }

  const customTypes = plan?.customTransactionTypes ?? [];

  async function handleAddType(type: string) {
    await manageType.mutateAsync({ action: "add", type });
  }

  async function handleDeleteType(type: string) {
    await manageType.mutateAsync({ action: "remove", type });
  }

  async function handleImport(rows: CsvTransaction[], skippedDuplicates = 0) {
    try {
      // The backend auto-categorizes during import (one pass against the user's
      // memory) so the returned rows already carry their categories — no
      // per-transaction follow-up requests needed.
      const result = await importMutation.mutateAsync(rows) as { transactions: Transaction[]; transferPairs?: number };
      const newTxs = result?.transactions ?? [];

      await queryClient.refetchQueries({ queryKey: ["transactions", planId], exact: true });

      const categorized = newTxs.filter((t) => !!t.spendingCategory).length;
      setLastImportSummary({
        imported: newTxs.length,
        categorized,
        skippedDuplicates,
        transferPairs: result?.transferPairs ?? 0,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Import failed.";
      setLastImportSummary({ imported: 0, categorized: 0, skippedDuplicates, transferPairs: 0, error: message });
      throw err;
    }
  }

  // Runs server-side and only ever touches transactions with no category —
  // anything already categorized keeps the category it was given.
  async function handleAutoCategorize() {
    setShowAutoCategorizeConfirm(false);
    try {
      const result = await autoCategorize.mutateAsync();
      setAutoCategorizeSummary(result);
    } catch (err) {
      setAutoCategorizeSummary({
        categorized: 0,
        total: 0,
        transfers: 0,
        error: err instanceof Error ? err.message : "Auto-categorize failed.",
      });
    }
  }

  async function handleSaveDescription(transactionId: string, description: string) {
    await updateDescription.mutateAsync({ transactionId, description });
  }

  // Deleted-list selection + bulk restore
  const allDeletedSelected =
    !!deletedTransactions && deletedTransactions.length > 0 && liveDeletedSelected.size === deletedTransactions.length;
  const someDeletedSelected = liveDeletedSelected.size > 0 && !allDeletedSelected;

  function toggleDeletedOne(id: string) {
    setDeletedSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleDeletedAll() {
    setDeletedSelectedIds(
      allDeletedSelected ? new Set() : new Set((deletedTransactions ?? []).map((t) => t.id))
    );
  }

  async function handleBulkRestore() {
    await bulkRestoreTransactions.mutateAsync(Array.from(liveDeletedSelected));
    setDeletedSelectedIds(new Set());
  }

  const uncategorizedCount = transactions?.filter((t) => !t.spendingCategory).length ?? 0;
  const duplicateCount = transactions?.filter((t) => t.isDuplicate).length ?? 0;
  const alreadyAutoCategorized = !!plan?.autoCategorizedAt;
  // Spending reads as a positive total here (a sum of purchases is "$500", not
  // "-$500"); money received subtracts from it. See sumAsSpending.
  const filteredTotal = sumAsSpending(filteredTransactions);

  return (
    <div className="space-y-6">
      {/* v5: pencil position, single-use Auto-Categorize, sum sign, Uncategorized filter */}
      <GuidedTour tourId="transactions" steps={TRANSACTIONS_TOUR} version={5} />
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-xl font-bold text-[#15302F] flex items-center gap-2">
            Transactions
            {plan?.isLocked && (
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] uppercase tracking-wide font-semibold bg-amber-50 text-amber-700 border border-amber-200"
                title="Unlock this plan from the plan page to edit categories."
              >
                <span aria-hidden>🔒</span> Locked
              </span>
            )}
          </h2>
          {transactions && transactions.length > 0 && (
            <p className="text-sm text-gray-500 font-sans mt-0.5">
              {transactions.length} total
              {uncategorizedCount > 0 && (
                <span className="ml-1 text-[var(--color-orange)]">· {uncategorizedCount} uncategorized</span>
              )}
              {duplicateCount > 0 && (
                <span className="ml-1 text-amber-600">· {duplicateCount} duplicate{duplicateCount > 1 ? "s" : ""}</span>
              )}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {transactions && transactions.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowResetConfirm(true)}
              className="text-red-500 hover:text-red-600 hover:bg-red-50"
            >
              Reset Plan
            </Button>
          )}
          {transactions && transactions.length > 0 && (
            <span data-tour="tx-filters">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowFilters((v) => !v)}
              >
                {showFilters ? "Hide Filters" : "Filters"}
              </Button>
            </span>
          )}
          {/* Single-use per plan: once run, it stays visible but greyed out
              (the server enforces this too). Reset Plan re-enables it. */}
          {transactions && transactions.length > 0 && (uncategorizedCount > 0 || alreadyAutoCategorized) && (
            <span
              title={
                alreadyAutoCategorized
                  ? `Auto-Categorize was already run for this plan${
                      plan?.autoCategorizedAt ? ` on ${new Date(plan.autoCategorizedAt).toLocaleDateString()}` : ""
                    }. Set any remaining categories from the dropdowns.`
                  : undefined
              }
            >
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowAutoCategorizeConfirm(true)}
                disabled={autoCategorize.isPending || alreadyAutoCategorized}
                className={alreadyAutoCategorized ? "opacity-50 cursor-not-allowed" : undefined}
              >
                {autoCategorize.isPending
                  ? "Auto-categorizing…"
                  : alreadyAutoCategorized
                  ? "Auto-Categorized ✓"
                  : "Auto-Categorize"}
              </Button>
            </span>
          )}
          <Button variant="secondary" size="sm" onClick={() => setShowAddTransaction(true)}>+ Add Transaction</Button>
          <span data-tour="tx-import">
            <Button onClick={() => setShowImport(true)}>Import CSV</Button>
          </span>
        </div>
      </div>

      {/* Import Summary Banner */}
      {lastImportSummary && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-sans border ${
            lastImportSummary.error
              ? "bg-red-50 border-red-200 text-red-700"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
          role="status"
        >
          <div>
            {lastImportSummary.error ? (
              <>
                <span className="font-semibold">Import failed.</span>{" "}
                <span className="opacity-80">{lastImportSummary.error}</span>
              </>
            ) : (
              <>
                <span className="font-semibold">Imported {lastImportSummary.imported} transaction{lastImportSummary.imported === 1 ? "" : "s"}.</span>{" "}
                <span className="opacity-80">
                  {lastImportSummary.categorized} auto-categorized
                  {lastImportSummary.transferPairs > 0 && (
                    <> · {lastImportSummary.transferPairs} transfer{lastImportSummary.transferPairs === 1 ? "" : "s"} matched between your accounts</>
                  )}
                  {lastImportSummary.skippedDuplicates > 0 && (
                    <> · {lastImportSummary.skippedDuplicates} duplicate{lastImportSummary.skippedDuplicates === 1 ? "" : "s"} skipped</>
                  )}
                </span>
              </>
            )}
          </div>
          <button
            onClick={() => setLastImportSummary(null)}
            className="text-xs opacity-60 hover:opacity-100 shrink-0"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      {/* Auto-categorize progress + result */}
      {autoCategorize.isPending && (
        <div className="flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-sans bg-blue-50 border border-blue-200 text-blue-700" role="status">
          <span className="inline-block w-3.5 h-3.5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
          Auto-categorizing uncategorized transactions…
        </div>
      )}
      {autoCategorizeSummary && !autoCategorize.isPending && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-sans border ${
            autoCategorizeSummary.error
              ? "bg-red-50 border-red-200 text-red-700"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
          role="status"
        >
          <div>
            {autoCategorizeSummary.error ? (
              <>
                <span className="font-semibold">Auto-categorize failed.</span>{" "}
                <span className="opacity-80">{autoCategorizeSummary.error}</span>
              </>
            ) : autoCategorizeSummary.total === 0 ? (
              <span className="font-semibold">Nothing to categorize — every transaction already has a category.</span>
            ) : (
              <>
                <span className="font-semibold">
                  Categorized {autoCategorizeSummary.categorized} of {autoCategorizeSummary.total} uncategorized transaction
                  {autoCategorizeSummary.total === 1 ? "" : "s"}.
                </span>{" "}
                <span className="opacity-80">
                  {autoCategorizeSummary.transfers > 0 && <>{autoCategorizeSummary.transfers} marked as transfers · </>}
                  Already-categorized transactions were left as they were.
                </span>
              </>
            )}
          </div>
          <button
            onClick={() => setAutoCategorizeSummary(null)}
            className="text-xs opacity-60 hover:opacity-100 shrink-0"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      {/* Filter Bar */}
      {transactions && transactions.length > 0 && showFilters && (
        <div className="flex flex-wrap items-end gap-3 bg-white rounded-xl p-3 shadow-sm border border-gray-100">
          <div className="flex-1 min-w-[140px]">
            <label className="block text-[10px] font-medium text-gray-500 mb-1 font-sans uppercase tracking-wide">Search</label>
            <input
              type="text"
              value={filterKeyword}
              onChange={(e) => setFilterKeyword(e.target.value)}
              placeholder="Description..."
              className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans focus:outline-none focus:border-[var(--color-orange)] bg-white"
            />
          </div>
          <div className="min-w-[130px]">
            <label className="block text-[10px] font-medium text-gray-500 mb-1 font-sans uppercase tracking-wide">Status</label>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as typeof filterStatus)}
              className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans focus:outline-none focus:border-[var(--color-orange)] bg-white"
            >
              <option value="">All</option>
              <option value="categorized">Categorized</option>
              <option value="uncategorized">Uncategorized</option>
              <option value="duplicates">Duplicates</option>
            </select>
          </div>
          <div className="min-w-[130px]">
            <label className="block text-[10px] font-medium text-gray-500 mb-1 font-sans uppercase tracking-wide">Category</label>
            <select
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans focus:outline-none focus:border-[var(--color-orange)] bg-white"
            >
              <option value="">All</option>
              <option value={UNCATEGORIZED_FILTER}>Uncategorized</option>
              {usedSubcategories.map((sub) => (
                <option key={sub} value={sub}>{sub}</option>
              ))}
            </select>
          </div>
          <div className="min-w-[130px]">
            <label className="block text-[10px] font-medium text-gray-500 mb-1 font-sans uppercase tracking-wide">Account</label>
            <select
              value={filterAccount}
              onChange={(e) => setFilterAccount(e.target.value as typeof filterAccount)}
              className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans focus:outline-none focus:border-[var(--color-orange)] bg-white"
            >
              <option value="">All</option>
              <option value="credit_card">Credit Card</option>
              <option value="checking">Checking</option>
              <option value="savings">Savings</option>
              <option value="none">Unset</option>
            </select>
          </div>
          <div className="min-w-[120px]">
            <label className="block text-[10px] font-medium text-gray-500 mb-1 font-sans uppercase tracking-wide">From</label>
            <input
              type="date"
              value={filterDateFrom}
              onChange={(e) => setFilterDateFrom(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans focus:outline-none focus:border-[var(--color-orange)] bg-white"
            />
          </div>
          <div className="min-w-[120px]">
            <label className="block text-[10px] font-medium text-gray-500 mb-1 font-sans uppercase tracking-wide">To</label>
            <input
              type="date"
              value={filterDateTo}
              onChange={(e) => setFilterDateTo(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-sans focus:outline-none focus:border-[var(--color-orange)] bg-white"
            />
          </div>
          {hasFilters && (
            <button
              onClick={() => { setFilterCategory(""); setFilterKeyword(""); setFilterDateFrom(""); setFilterDateTo(""); setFilterStatus(""); setFilterAccount(""); }}
              className="text-xs text-[var(--color-orange)] hover:underline font-sans font-medium py-1.5"
            >
              Clear
            </button>
          )}
          {hasFilters && (
            <span className="text-xs text-gray-400 font-sans py-1.5">
              {filteredTransactions.length} of {transactions.length}
            </span>
          )}
          {/* Lives in the filter bar on purpose — it only appears while filters do. */}
          <div className="ml-auto flex items-center gap-2 py-0.5">
            {showSum && (
              <span
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-warm-beige)] px-3 py-1.5 text-xs font-sans text-[#15302F]"
                role="status"
                aria-live="polite"
              >
                <span className="font-medium">
                  Total of {filteredTransactions.length} transaction{filteredTransactions.length === 1 ? "" : "s"}:
                </span>
                <span
                  className={`font-bold tabular-nums ${filteredTotal < 0 ? "text-green-700" : "text-[#15302F]"}`}
                  title="Spending counts as positive; money received subtracts from the total."
                >
                  {formatSignedCurrency(filteredTotal)}
                </span>
              </span>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowSum((v) => !v)}
              aria-pressed={showSum}
            >
              {showSum ? "Hide total" : "Sum transaction total"}
            </Button>
          </div>
        </div>
      )}

      {/* Content */}
      {isLoading ? (
        <div className="text-center py-16 text-gray-400 font-sans text-sm">Loading transactions…</div>
      ) : !transactions || transactions.length === 0 ? (
        /* Empty State */
        <div className="bg-white rounded-2xl border-2 border-dashed border-gray-200 p-16 text-center">
          <div className="text-5xl mb-4">📊</div>
          <h3 className="font-display text-lg font-bold text-[#15302F] mb-2">No transactions yet</h3>
          <p className="text-sm text-gray-500 font-sans mb-6 max-w-sm mx-auto">
            Import your bank CSV or add individual transactions to start categorizing and track where your money goes.
          </p>
          <div className="flex items-center justify-center gap-3">
            <Button variant="secondary" onClick={() => setShowAddTransaction(true)}>+ Add Transaction</Button>
            <Button onClick={() => setShowImport(true)}>Import CSV</Button>
          </div>
        </div>
      ) : (
        /* Transactions Table */
        <div className="bg-white rounded-2xl shadow-sm overflow-hidden border border-gray-100 max-w-5xl mx-auto">
          {/* Bulk selection bar — only shown once something is selected */}
          {selectedIds.size > 0 && (
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[var(--color-orange)]/10 border-b border-[var(--color-orange)]/20">
              <span className="text-xs font-sans font-medium text-[#15302F]">
                {selectedIds.size} selected
              </span>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setSelectedIds(new Set())}
                  className="text-xs text-gray-500 hover:text-gray-700 font-sans"
                >
                  Clear
                </button>
                <Button
                  size="sm"
                  onClick={() => setShowBulkDeleteConfirm(true)}
                  className="bg-red-500 hover:bg-red-600 text-white"
                >
                  Delete Selected
                </Button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto">
            {/* table-fixed: column widths come from the header, and Description
                takes whatever is left. With the default auto layout, one long
                description stretched the table past its card and clipped the
                Category column (only visible when that row was in the list).
                min-w keeps it scrolling, rather than crushing, on a phone. */}
            <table className="w-full table-fixed min-w-[760px] text-sm font-sans">
              <thead>
                <tr className="bg-[#15302F]">
                  <th className="px-2 py-2.5 w-8">
                    <SelectAllCheckbox
                      checked={allVisibleSelected}
                      indeterminate={someVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      title={allVisibleSelected ? "Deselect all" : "Select all"}
                    />
                  </th>
                  <th className="text-left px-2 py-2.5 text-[var(--color-warm-beige)] text-xs font-semibold tracking-wide w-24">Date</th>
                  <th className="text-left px-2 py-2.5 text-[var(--color-warm-beige)] text-xs font-semibold tracking-wide">Description</th>
                  <th className="text-left px-2 py-2.5 text-[var(--color-warm-beige)] text-xs font-semibold tracking-wide w-28">Type</th>
                  <th className="text-left px-2 py-2.5 text-[var(--color-warm-beige)] text-xs font-semibold tracking-wide w-28">Account</th>
                  <th className="text-right px-2 py-2.5 text-[var(--color-warm-beige)] text-xs font-semibold tracking-wide w-24">Amount</th>
                  <th className="text-left px-2 py-2.5 text-[var(--color-warm-beige)] text-xs font-semibold tracking-wide w-44">Category</th>
                  <th className="w-6"></th>
                </tr>
              </thead>
              <tbody>
                {filteredTransactions.map((t, i) => (
                  <tr
                    key={t.id}
                    className={`border-t border-gray-100 transition-colors hover:bg-[#F5EEE4]/60 group ${
                      selectedIds.has(t.id)
                        ? "bg-[var(--color-orange)]/5"
                        : t.isDuplicate ? "opacity-60" : i % 2 === 0 ? "bg-white" : "bg-[#F5EEE4]/30"
                    }`}
                  >
                    <td className="px-2 py-2 w-8">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(t.id)}
                        onChange={() => toggleSelectOne(t.id)}
                        className="cursor-pointer"
                      />
                    </td>
                    <td className="px-2 py-2 text-xs text-gray-500 whitespace-nowrap w-24 align-top">{formatDateMDY(t.transactionDate)}</td>
                    <td className="px-2 py-2 align-top">
                      <DescriptionCell transaction={t} onSave={handleSaveDescription} />
                    </td>
                    <td className="px-2 py-2 w-28">
                      <TypeSelect
                        transaction={t}
                        customTypes={customTypes}
                        onSelect={(transactionId, type) => updateType.mutate({ transactionId, type })}
                        onAddType={handleAddType}
                        onDeleteType={handleDeleteType}
                        disabled={updateType.isPending}
                      />
                    </td>
                    <td className="px-2 py-2 w-28">
                      <AccountSelect
                        transaction={t}
                        onSelect={(transactionId, accountType) => updateAccountType.mutate({ transactionId, accountType })}
                        disabled={updateAccountType.isPending}
                      />
                    </td>
                    <td className={`px-2 py-2 text-right tabular-nums font-medium text-xs w-24 ${
                      t.amount > 0 ? "text-green-600" : "text-gray-800"
                    }`}>
                      ${Math.abs(Number(t.amount)).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-2 py-1.5 w-44">
                      <CategorySelect
                        transaction={t}
                        categories={categoryOptions}
                        onSelect={handleCategorySelect}
                        onAdd={handleAddCategory}
                        onDelete={handleDeleteCategory}
                        onRename={handleRenameCategory}
                        locked={plan?.isLocked}
                      />
                    </td>
                    <td className="pr-2 py-2 text-right w-6">
                      <button
                        onClick={() => deleteTransaction.mutate(t.id)}
                        disabled={deleteTransaction.isPending}
                        className="opacity-0 group-hover:opacity-100 text-gray-300 hover:text-red-400 transition-all text-xs disabled:opacity-40"
                        title="Delete transaction"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Deleted Transactions \u2014 same max width as the transactions table above */}
      {deletedTransactions && deletedTransactions.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm overflow-hidden border border-gray-100 max-w-5xl mx-auto w-full">
          <button
            onClick={() => setShowDeleted((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-3 text-sm font-sans font-medium text-gray-500 hover:bg-gray-50 transition-colors"
          >
            <span>Deleted Transactions ({deletedTransactions.length})</span>
            <span className="text-xs">{showDeleted ? "\u25B2" : "\u25BC"}</span>
          </button>
          {showDeleted && (
            <div className="border-t border-gray-100">
              {/* Bulk restore bar \u2014 only shown once something is selected */}
              {liveDeletedSelected.size > 0 && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[var(--color-orange)]/10 border-b border-[var(--color-orange)]/20">
                  <span className="text-xs font-sans font-medium text-[#15302F]">
                    {liveDeletedSelected.size} selected
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setDeletedSelectedIds(new Set())}
                      className="text-xs text-gray-500 hover:text-gray-700 font-sans"
                    >
                      Clear
                    </button>
                    <Button
                      size="sm"
                      onClick={handleBulkRestore}
                      disabled={bulkRestoreTransactions.isPending}
                    >
                      {bulkRestoreTransactions.isPending ? "Restoring\u2026" : "Restore Selected"}
                    </Button>
                  </div>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full table-fixed min-w-[560px] text-sm font-sans">
                  <thead>
                    <tr className="bg-gray-100">
                      <th className="px-2 py-2 w-8">
                        <SelectAllCheckbox
                          checked={allDeletedSelected}
                          indeterminate={someDeletedSelected}
                          onChange={toggleDeletedAll}
                          title={allDeletedSelected ? "Deselect all" : "Select all"}
                        />
                      </th>
                      <th className="text-left px-2 py-2 text-gray-500 text-xs font-semibold w-24">Date</th>
                      <th className="text-left px-2 py-2 text-gray-500 text-xs font-semibold">Description</th>
                      <th className="text-right px-2 py-2 text-gray-500 text-xs font-semibold w-24">Amount</th>
                      <th className="w-20"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {deletedTransactions.map((t, i) => (
                      <tr
                        key={t.id}
                        className={`border-t border-gray-50 ${
                          liveDeletedSelected.has(t.id)
                            ? "bg-[var(--color-orange)]/5"
                            : i % 2 === 0 ? "bg-white" : "bg-gray-50/50"
                        }`}
                      >
                        <td className="px-2 py-2 w-8">
                          <input
                            type="checkbox"
                            checked={liveDeletedSelected.has(t.id)}
                            onChange={() => toggleDeletedOne(t.id)}
                            className="cursor-pointer"
                            aria-label={`Select ${t.description}`}
                          />
                        </td>
                        <td className="px-2 py-2 text-xs text-gray-400 whitespace-nowrap w-24">{formatDateMDY(t.transactionDate)}</td>
                        <td className="px-2 py-2 text-xs text-gray-400 truncate" title={t.description}>{t.description}</td>
                        <td className="px-2 py-2 text-xs text-right tabular-nums text-gray-400 w-24">
                          ${Math.abs(Number(t.amount)).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <button
                            onClick={() => restoreTransaction.mutate(t.id)}
                            disabled={restoreTransaction.isPending || bulkRestoreTransactions.isPending}
                            className="text-xs text-[var(--color-orange)] hover:underline font-medium disabled:opacity-40"
                          >
                            Restore
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Import Modal */}
      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onImport={handleImport}
          isImporting={importMutation.isPending}
          existingTransactions={transactions ?? []}
        />
      )}

      {/* Add Transaction Modal */}
      {showAddTransaction && (
        <AddTransactionModal
          onClose={() => setShowAddTransaction(false)}
          onAdd={async (data) => { await addTransaction.mutateAsync({ ...data, type: data.type as "Sale" | "Return" | "Payment" | "Adjustment" | "Debit" | "Credit" }); }}
          isAdding={addTransaction.isPending}
        />
      )}

      {/* Auto-Categorize Confirmation Modal */}
      {showAutoCategorizeConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setShowAutoCategorizeConfirm(false); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="auto-cat-title">
            <div className="bg-[#15302F] px-6 py-4">
              <h2 id="auto-cat-title" className="font-display text-lg font-bold text-[var(--color-warm-beige)]">Auto-Categorize</h2>
            </div>
            <div className="p-6 space-y-3">
              <p className="text-sm text-gray-700 font-sans">
                This will assign a category to your{" "}
                <span className="font-semibold text-[#15302F]">{uncategorizedCount} uncategorized transaction{uncategorizedCount === 1 ? "" : "s"}</span>{" "}
                using what the app has learned from your past choices.
              </p>
              <ul className="text-xs text-gray-600 font-sans space-y-1.5 list-disc pl-4">
                <li>Transactions that <strong>already have a category are not changed</strong>.</li>
                <li>Money that leaves one of your checking or savings accounts and lands in another for the same amount within 3 days is marked <strong>Transfer</strong> and kept out of your plan.</li>
                <li>Anything the app doesn&apos;t recognize stays uncategorized for you to set.</li>
                <li>You can change any result afterward from the category dropdown.</li>
              </ul>
            </div>
            <div className="px-6 pb-6 flex justify-end gap-3">
              <Button variant="ghost" onClick={() => setShowAutoCategorizeConfirm(false)}>Cancel</Button>
              <Button onClick={handleAutoCategorize} disabled={autoCategorize.isPending}>
                Auto-Categorize
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {showBulkDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setShowBulkDeleteConfirm(false); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden">
            <div className="bg-red-600 px-6 py-4">
              <h2 className="font-display text-lg font-bold text-white">Delete Selected</h2>
            </div>
            <div className="p-6 space-y-3">
              <p className="text-sm text-gray-700 font-sans">
                This will delete <span className="font-semibold text-red-600">{selectedIds.size} transaction{selectedIds.size === 1 ? "" : "s"}</span>.
              </p>
              <p className="text-xs text-gray-500 font-sans">
                They&apos;ll move to Deleted Transactions below, where you can restore any of them individually.
              </p>
            </div>
            <div className="px-6 pb-6 flex justify-end gap-3">
              <Button variant="ghost" onClick={() => setShowBulkDeleteConfirm(false)}>Cancel</Button>
              <Button
                onClick={handleBulkDelete}
                disabled={bulkDeleteTransactions.isPending}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {bulkDeleteTransactions.isPending ? "Deleting…" : "Delete"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Plan Confirmation Modal */}
      {showResetConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setShowResetConfirm(false); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden">
            <div className="bg-red-600 px-6 py-4">
              <h2 className="font-display text-lg font-bold text-white">Reset Plan</h2>
            </div>
            <div className="p-6 space-y-3">
              <p className="text-sm text-gray-700 font-sans">
                This will <span className="font-semibold text-red-600">permanently delete all {transactions?.length} transactions</span> for this plan. This cannot be undone.
              </p>
              <p className="text-xs text-gray-500 font-sans">Are you sure you want to continue?</p>
            </div>
            <div className="px-6 pb-6 flex justify-end gap-3">
              <Button variant="ghost" onClick={() => setShowResetConfirm(false)}>Cancel</Button>
              <Button
                onClick={async () => {
                  await deleteAllTransactions.mutateAsync();
                  setShowResetConfirm(false);
                }}
                disabled={deleteAllTransactions.isPending}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {deleteAllTransactions.isPending ? "Deleting…" : "Yes, delete all"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
