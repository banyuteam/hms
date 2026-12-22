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
