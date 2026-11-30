/**
 * Transaction dates arrive from the API as plain "YYYY-MM-DD" strings. They're
 * reformatted by splitting the string rather than going through `new Date()`,
 * because parsing a bare date as UTC and printing it in local time shifts it
 * back a day for anyone west of Greenwich.
 */
export function formatDateMDY(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return isoDate;
  const [, year, month, day] = match;
  return `${month}/${day}/${year}`;
}

/**
 * Net total of a set of transactions, in the app's sign convention (spending
 * negative, income positive). Summed in whole cents so a long run of
 * `-12.34`-style amounts can't drift by floating-point error.
 */
export function sumTransactionAmounts(transactions: { amount: number }[]): number {
  const cents = transactions.reduce((total, t) => total + Math.round(Number(t.amount) * 100), 0);
  return cents / 100;
}

/**
 * The filtered "Sum transaction total" as the user reads it: money spent counts
 * as positive and money received subtracts from it — the opposite of the stored
 * sign convention, so $500 of groceries sums to "$500.00", not "-$500.00".
 */
export function sumAsSpending(transactions: { amount: number }[]): number {
  const net = sumTransactionAmounts(transactions);
  return net === 0 ? 0 : -net;
}

/** "$1,234.50" / "-$1,234.50" — always two decimals, sign in front of the symbol. */
export function formatSignedCurrency(amount: number): string {
  // Round to cents first so a value like -0.004 reads "$0.00", not "-$0.00".
  const cents = Math.round(amount * 100);
  const abs = (Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${cents < 0 ? "-" : ""}$${abs}`;
}
