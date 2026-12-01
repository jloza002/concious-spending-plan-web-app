/**
 * Detects money moving between the user's own checking and savings accounts:
 * the same amount leaving one and arriving in the other within a few days.
 * Both legs get the system "Transfer" category so they stay out of every plan
 * total.
 *
 * Nothing is decided from a single account's rows. "Online Transfer to SAV"
 * could be going anywhere, so a lone leg stays uncategorized until the other
 * account's export is imported and the matching leg shows up.
 */

/** How far apart (in days) the two legs of a transfer may be dated. */
export const TRANSFER_MATCH_WINDOW_DAYS = 3;

/** Transfers are only paired between these account types, one leg in each. */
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
}

/**
 * Pair outgoing legs with incoming legs of the same amount in the other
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
      if (inc.accountType === out.accountType) continue;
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

function toCents(amount: number): number {
  return Math.round(amount * 100);
}
