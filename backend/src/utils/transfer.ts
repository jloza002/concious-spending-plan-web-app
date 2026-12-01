/**
 * Detects money moving between the user's own checking and savings accounts:
 * the same amount leaving one and arriving in another within a few days.
 * Both legs get the system "Transfer" category so they stay out of every plan
 * total.
 *
 * Nothing is decided from a single account's rows. "Online Transfer to SAV"
 * could be going anywhere, so a lone leg stays uncategorized until the other
 * account's export is imported and the matching leg shows up.
 *
 * The app only knows an account's type, not which account it is, so two legs
 * of the same type (checking → checking, savings → savings) are treated as
 * different accounts only when they came from different CSV imports — within
 * one account, a charge and a same-amount refund are not a transfer.
 */

/** How far apart (in days) the two legs of a transfer may be dated. */
export const TRANSFER_MATCH_WINDOW_DAYS = 3;

/** Transfers are only paired between accounts of these types. */
export const TRANSFER_ACCOUNT_TYPES = ["checking", "savings"] as const;

/**
 * Person-to-person payment apps never move money between the user's own
 * accounts — a Zelle out of checking is a real payment even if a deposit of
 * the same amount happens to land in savings that week.
 */
const PEER_PAYMENT_RE = /\b(zelle|venmo|cash\s?app|paypal|apple\s?cash)\b/i;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TransferCandidate {
  id: string;
  transactionDate: Date;
  /** Spending negative, income positive. */
  amount: number;
  accountType: string | null;
  description: string;
  /** The CSV import the row came from — stands in for "which account". */
  importId: string;
  isManual: boolean;
}

/**
 * Pair outgoing legs with incoming legs of the same amount in another
 * account, within TRANSFER_MATCH_WINDOW_DAYS. Each transaction joins at most
 * one pair; when several could match, the closest dates pair first.
 *
 * With `mustInclude`, a pair only counts if at least one leg is in that set —
 * an import pairs its own rows with what was already there, but never pairs
 * two older rows the user deliberately left uncategorized.
 */
export function findTransferPairs(
  candidates: TransferCandidate[],
  mustInclude?: ReadonlySet<string>
): Array<[outId: string, inId: string]> {
  const eligible = candidates.filter(
    (t) =>
      (TRANSFER_ACCOUNT_TYPES as readonly string[]).includes(t.accountType ?? "") &&
      !PEER_PAYMENT_RE.test(t.description) &&
      toCents(t.amount) !== 0
  );

  const incomingByCents = new Map<number, TransferCandidate[]>();
  for (const t of eligible) {
    if (t.amount <= 0) continue;
    const cents = toCents(t.amount);
    incomingByCents.set(cents, [...(incomingByCents.get(cents) ?? []), t]);
  }

  const options: Array<{ outId: string; inId: string; gap: number }> = [];
  for (const out of eligible) {
    if (out.amount >= 0) continue;
    for (const inc of incomingByCents.get(-toCents(out.amount)) ?? []) {
      if (!areDifferentAccounts(out, inc)) continue;
      if (mustInclude && !mustInclude.has(out.id) && !mustInclude.has(inc.id)) continue;
      const gap = Math.abs(inc.transactionDate.getTime() - out.transactionDate.getTime()) / DAY_MS;
      if (gap > TRANSFER_MATCH_WINDOW_DAYS) continue;
      options.push({ outId: out.id, inId: inc.id, gap });
    }
  }

  // Closest dates first; ids break ties so the result doesn't depend on row order.
  options.sort((a, b) => a.gap - b.gap || a.outId.localeCompare(b.outId) || a.inId.localeCompare(b.inId));

  const used = new Set<string>();
  const pairs: Array<[string, string]> = [];
  for (const o of options) {
    if (used.has(o.outId) || used.has(o.inId)) continue;
    used.add(o.outId);
    used.add(o.inId);
    pairs.push([o.outId, o.inId]);
  }
  return pairs;
}

/**
 * Checking vs savings is always two accounts. Two rows of the same type are
 * two accounts only if they arrived in different CSV imports; a manually added
 * row gets an import of its own, so it can't vouch for being another account.
 */
function areDifferentAccounts(a: TransferCandidate, b: TransferCandidate): boolean {
  if (a.accountType !== b.accountType) return true;
  return !a.isManual && !b.isManual && a.importId !== b.importId;
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}
