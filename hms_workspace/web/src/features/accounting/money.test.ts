import { describe, expect, it } from 'vitest';
import { rupiahFromSen, senFromDecimal } from './money';

/**
 * Daftar Billing prints the nota's tariff in sen and the Khanza detail's total as a decimal string, and the two
 * are compared so that a disagreement is shown rather than hidden. The comparison is only worth making if the
 * conversion is exact: a misread number looks exactly like a finding.
 */
describe('senFromDecimal', () => {
  it('reads the digits rather than multiplying', () => {
    // `Number('1234.35') * 100` is 123434.99999999999. Off by one sen, and the screen would report a
    // difference that is not there on every third nota.
    expect(senFromDecimal('1234.35')).toBe(123435);
    expect(senFromDecimal('1950000.00')).toBe(195000000);
    expect(senFromDecimal('0.01')).toBe(1);
    expect(senFromDecimal('-3.50')).toBe(-350);
  });

  it('accepts the forms clinical actually sends', () => {
    expect(senFromDecimal('7')).toBe(700);
    expect(senFromDecimal('7.5')).toBe(750);
    expect(senFromDecimal('  12.34  ')).toBe(1234);
  });

  it('refuses rather than guesses', () => {
    // No comparison at all beats a comparison built on a number nobody sent.
    for (const bad of ['', '—', '1,234.00', '1.234', 'abc', '1e3', '.5']) {
      expect(senFromDecimal(bad)).toBeNull();
    }
  });
});

describe('rupiahFromSen', () => {
  it('converts without dividing by 100', () => {
    // The amounts are carried as integer sen so that nothing on the path can round them; `sen / 100` at the
    // last step would hand that guarantee back to binary floating point.
    expect(rupiahFromSen(11775517200, 'id')).toBe('117.755.172,00');
    expect(rupiahFromSen(1, 'id')).toBe('0,01');
    expect(rupiahFromSen(-250, 'id')).toBe('-2,50');
    expect(rupiahFromSen(0, 'id')).toBe('0,00');
    expect(rupiahFromSen(123456789, 'en')).toBe('1,234,567.89');
  });
});
