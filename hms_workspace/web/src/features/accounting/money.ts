/**
 * Formats an integer number of sen, without ever dividing by 100.
 *
 * Amounts cross every boundary from the accounting application as integer sen precisely so that nothing on
 * the path can round them, and `sen / 100` at the last step would hand that guarantee back to binary
 * floating point. Splitting with `%` keeps it: `abs - cents` is an exact multiple of 100, so its quotient is
 * exact too.
 *
 * Shared rather than copied: Daftar Billing and Banding Billing both print sen, and two copies of a money
 * formatter are two chances for one of them to drift.
 */
export function rupiahFromSen(sen: number, locale: string): string {
  const tag = locale === 'en' ? 'en-US' : 'id-ID';
  const negative = sen < 0;
  const abs = Math.abs(Math.trunc(sen));
  const cents = abs % 100;
  const whole = (abs - cents) / 100;

  const decimal =
    new Intl.NumberFormat(tag, { minimumFractionDigits: 1 })
      .formatToParts(1.1)
      .find((part) => part.type === 'decimal')?.value ?? ',';

  const grouped = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 }).format(whole);
  return `${negative ? '-' : ''}${grouped}${decimal}${String(cents).padStart(2, '0')}`;
}

/**
 * A decimal amount from clinical ("1234.50") as an exact number of sen, or null when the text is not an amount.
 *
 * Read from the digits rather than multiplied: `Number('1234.35') * 100` is 123434.99999999999, which is the
 * same mistake `rupiahFromSen` refuses to make at the other end of the same screen. null rather than a guess —
 * a comparison made on a misread number is worse than no comparison, because it looks like a finding.
 */
export function senFromDecimal(value: string): number | null {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (m === null) return null;
  const sen = Number(m[2]) * 100 + Number(((m[3] ?? '') + '00').slice(0, 2));
  return m[1] === '-' ? -sen : sen;
}

/**
 * Formats a rupiah amount that arrived as a decimal number.
 *
 * The seven report endpoints send decimals rather than integer sen, so this is the formatter for them. It is
 * deliberately separate from `rupiahFromSen`: the two take different units, and a single function taking
 * "money" would make the unit a matter of memory at every call site.
 *
 * Shared rather than copied. The same four lines stood in AccountingWindow and ChartOfAccountsWindow, and
 * Aging was about to make a third copy.
 */
export function rupiahFromDecimal(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'id-ID', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
