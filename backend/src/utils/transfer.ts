/**
 * Detects bank-to-bank transfers — the outgoing leg and the incoming leg of the
 * same money moving between the user's own accounts. These get the system
 * "Transfer" category so they stay out of every plan total.
 *
 * Deliberately conservative: it keys off the word itself ("transfer" / "xfer"),
 * not off amounts that happen to cancel out, because a $50 purchase and a $50
 * refund in the same week are not a transfer.
 */
const TRANSFER_WORD_RE = /\b(transfer|transfers|xfer|trnsfr|trf)\b/i;

/**
 * Person-to-person payment apps describe their transactions with words like
 * "transfer" too ("ZELLE TRANSFER FROM J SMITH"), but those are real income or
 * spending, not movement between the user's own accounts — a Zelle you received
 * is a deposit (Income), same rule the rest of the app already follows.
 */
const PEER_PAYMENT_RE = /\b(zelle|venmo|cash\s?app|paypal|apple\s?cash)\b/i;

export function isTransferTransaction(t: { description: string; type?: string | null }): boolean {
  // normalizeType() maps raw bank types like XFER / TRANSFER / PARTNERFI / ACCT_
  // to "Adjustment" at import time — the bank itself flagged these as transfers.
  if (t.type === "Adjustment") return true;
  if (PEER_PAYMENT_RE.test(t.description)) return false;
  return TRANSFER_WORD_RE.test(t.description);
}
