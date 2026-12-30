import { useI18n } from '@/locales/I18nProvider';
import type { AgeingCoverage, AgeingPayableCoverage } from './accountingApi';

/**
 * The coverage block of accounting decision D76, shared by every screen that shows receivables or payables.
 *
 * It lives in one file on purpose. The accounting application sends the SAME block to the ageing report and to
 * the two registers, and two copies of this markup would be two places for the same figures to be described
 * differently — which is the failure the decision exists to prevent. A reader who sees Rp 2,9 miliar of
 * receivables on one screen and a coverage note on another must be reading one account of the matter.
 *
 * Wherever it appears it goes ABOVE the figures it qualifies, never below. The register and the ledger are not
 * meant to agree: one is a collections worksheet, the other the books. A difference read without that in mind
 * looks like a broken system, and chasing that imaginary bug has already cost this project days.
 */
type Rp = (v: number) => string;

/** D76, receivable side: why the register and the ledger differ, measured rather than asserted. */
export function Coverage({ c, rp }: { c: AgeingCoverage; rp: Rp }) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-8 rounded border border-line p-12">
      <h3 className="type-title m-0">{t('aging.coverage.title', { period: c.periode })}</h3>
      <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('aging.coverage.note')}</p>
      <dl className="m-0 grid grid-cols-[auto_auto] gap-x-16 gap-y-4 justify-self-start">
        <Fact label={t('aging.coverage.ledger')} value={rp(c.buku_besar)} />
        <Fact label={t('aging.coverage.bpjs')} value={rp(c.bpjs)} />
        <Fact label={t('aging.coverage.ledgerNoBpjs')} value={rp(c.buku_tanpa_bpjs)} />
        <Fact label={t('aging.coverage.register')} value={rp(c.daftar)} />
        <Fact label={t('aging.coverage.difference')} value={rp(c.selisih)} />
        <Fact label={t('aging.coverage.remaining')} value={rp(c.sisa_selisih)} />
      </dl>
      <p className="type-caption m-0 max-w-[90ch] text-ink-muted">
        {/*
          D76 again: when the register is larger than the ledger outside BPJS, coverage cannot be the
          explanation — a narrower scope can only produce a smaller figure. Saying so plainly is the point of
          the decision; a measurement that quietly reads as "roughly agrees" closes a question that is open.
        */}
        {c.sisa_selisih < 0 ? t('aging.coverage.unexplained') : t('aging.coverage.remainingNote')}
      </p>
      {c.tercatat_luar_baris > 0 && (
        <p className="type-caption m-0 max-w-[90ch] text-ink-muted">
          {t('aging.coverage.outside', {
            rows: String(c.tercatat_luar_baris),
            amount: rp(c.tercatat_luar),
          })}
        </p>
      )}
      {/*
        D76 asks for the balance of each receivable account, not only their sum. A single total cannot say
        which account the difference sits in, and that is the first question anyone asks of it.
      */}
      <table className="type-body w-full max-w-[720px] border-collapse">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="py-4 pr-8 font-medium">{t('aging.coverage.col.account')}</th>
            <th className="py-4 pr-8 text-right font-medium">{t('aging.coverage.col.ledger')}</th>
            <th className="py-4 pr-8 text-right font-medium">{t('aging.coverage.col.listed')}</th>
            <th className="py-4 text-right font-medium">{t('aging.coverage.col.rows')}</th>
          </tr>
        </thead>
        <tbody>
          {c.rincian.map((a) => (
            <tr key={a.code} className="border-b border-line">
              <td className="py-4 pr-8 align-top">
                <span className="tabular-nums text-ink-muted">{a.code}</span> {a.name}
              </td>
              <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(a.saldo)}</td>
              <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(a.tercatat)}</td>
              <td className="py-4 text-right align-top tabular-nums">{a.tercatat_baris}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** D76, payable side. The question here is why the bands are empty, and the answer is in the source, not a fault. */
export function PayableCoverage({ c, rp }: { c: AgeingPayableCoverage; rp: Rp }) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-8 rounded border border-line p-12">
      <h3 className="type-title m-0">{t('aging.payable.title', { period: c.periode })}</h3>
      <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('aging.payable.note')}</p>
      <dl className="m-0 grid grid-cols-[auto_auto] gap-x-16 gap-y-4 justify-self-start">
        <Fact
          label={t('aging.payable.ledger', { from: c.kode_awal, to: c.kode_akhir })}
          value={rp(c.buku_besar)}
        />
        <Fact
          label={t('aging.payable.recorded', { rows: String(c.jumlah_baris) })}
          value={rp(c.tercatat)}
        />
      </dl>
    </section>
  );
}

export function Fact({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="type-body m-0 text-ink-muted">{label}</dt>
      <dd className="type-body m-0 text-right tabular-nums">{value}</dd>
    </>
  );
}
