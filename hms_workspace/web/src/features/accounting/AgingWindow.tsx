import { useId, useState } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import { ACCOUNTING_PERMISSIONS, getAgeing, type Ageing, type AgeingKind } from './accountingApi';
import { rupiahFromDecimal as money } from './money';

/**
 * "Aging Piutang & Hutang" window (`/aging`): who owes what, and for how long, from the accounting application
 * through hms_services. Read-only.
 *
 * Two things here are not ordinary table columns and must not be treated as such.
 *
 * The last band, `tanpa_tanggal`, is not an age. It holds invoices with no date, which cannot be aged at all and
 * are neither guessed at nor dropped (accounting decision D74). It is shown as its own column, always, including
 * when it is empty — a band that disappears when it has nothing in it cannot be noticed when it has something.
 *
 * The coverage block (D76) sits ABOVE the figures, not below them. The collections register and the general
 * ledger are not meant to agree: one is a worksheet, the other the books. A difference read without that in mind
 * looks like a broken system, and chasing that imaginary bug has already cost this project days. Anyone who sees
 * the totals must have seen the measurement first.
 */
export function AgingWindow() {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<AgeingKind>('receivable');
  const [asOf, setAsOf] = useState('');
  const kindId = useId();
  const asOfId = useId();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.aging);

  const state = useResource(
    ['accounting', 'aging', kind, asOf],
    () => getAgeing(kind, asOf === '' ? undefined : asOf),
    { enabled: isLiveApi() && allowed, keepPrevious: true },
  );

  if (!isLiveApi())
    return <ErrorState title={t('aging.title')} message={t('accounting.liveOnly')} />;
  if (!allowed) return <ErrorState title={t('aging.title')} message={t('aging.forbidden')} />;

  return (
    <div className="flex h-full flex-col gap-16 overflow-auto p-16">
      <div className="flex flex-wrap items-end gap-16">
        <div className={`${formStyles.field} max-w-[220px]`}>
          <label htmlFor={kindId}>{t('aging.kind')}</label>
          <select
            id={kindId}
            className={formStyles.input}
            value={kind}
            onChange={(e) => setKind(e.target.value as AgeingKind)}
          >
            <option value="receivable">{t('aging.kind.receivable')}</option>
            <option value="payable">{t('aging.kind.payable')}</option>
          </select>
        </div>
        <div className={`${formStyles.field} max-w-[220px]`}>
          <label htmlFor={asOfId}>{t('aging.asOf')}</label>
          <input
            id={asOfId}
            type="date"
            className={`${formStyles.input} px-12`}
            value={asOf}
            onChange={(e) => setAsOf(e.target.value)}
          />
        </div>
        <p className="type-caption m-0 pb-8 text-ink-muted">{t('aging.asOfHint')}</p>
      </div>

      {state.isPending && <LoadingState message={t('accounting.loading')} />}
      {!state.isPending && (state.error || !state.data) && (
        <ErrorState title={t('aging.title')} message={t('accounting.failed')} />
      )}
      {state.data && <Report data={state.data} kind={kind} locale={locale} />}
    </div>
  );
}

/** The age bands in column order. Fixed here, not read from the response: `buckets` is a map and has no order. */
const BANDS = ['current', 'b31_60', 'b61_90', 'b91_180', 'over180', 'tanpa_tanggal'] as const;

function Report({ data, kind, locale }: { data: Ageing; kind: AgeingKind; locale: string }) {
  const { t } = useI18n();
  const rp = (v: number) => money(v, locale);

  return (
    <>
      <p className="type-caption m-0 text-ink-muted">
        {t('aging.count', { rows: String(data.rows.length), date: data.as_of_date })}
      </p>

      {data.cakupan && <Coverage c={data.cakupan} rp={rp} />}
      {data.cakupan_hutang && <PayableCoverage c={data.cakupan_hutang} rp={rp} />}

      <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('aging.undatedNote')}</p>

      <div className="overflow-auto">
        <table className="type-body w-full border-collapse">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-8 pr-8 font-medium">{t('aging.col.name')}</th>
              {kind === 'receivable' && (
                <th className="py-8 pr-8 font-medium">{t('aging.col.payer')}</th>
              )}
              {BANDS.map((b) => (
                <th key={b} className="py-8 pr-8 text-right font-medium">
                  {data.buckets[b]?.label ?? t(`aging.band.${b}`)}
                </th>
              ))}
              <th className="py-8 text-right font-medium">{t('aging.col.total')}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={`${r.name}|${r.penjamin ?? ''}`} className="border-b border-line">
                <td className="py-4 pr-8 align-top">{r.name}</td>
                {kind === 'receivable' && (
                  <td className="py-4 pr-8 align-top text-ink-muted">{r.penjamin ?? ''}</td>
                )}
                {BANDS.map((b) => (
                  <td key={b} className="py-4 pr-8 text-right align-top tabular-nums">
                    {rp(r[b])}
                  </td>
                ))}
                <td className="py-4 text-right align-top font-medium tabular-nums">
                  {rp(r.total)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line font-medium">
              <td className="py-8 pr-8">{t('aging.total')}</td>
              {kind === 'receivable' && <td className="py-8 pr-8" />}
              {BANDS.map((b) => (
                <td key={b} className="py-8 pr-8 text-right tabular-nums">
                  {rp(data.grand_total[b])}
                </td>
              ))}
              <td className="py-8 text-right tabular-nums">{rp(data.grand_total.total)}</td>
            </tr>
          </tfoot>
        </table>

        {data.rows.length === 0 && (
          <p className="type-body m-0 py-16 text-ink-muted">{t('aging.noRows')}</p>
        )}
      </div>

      {data.kelebihan_bayar.length > 0 && (
        <section className="flex flex-col gap-8">
          <h3 className="type-title m-0">{t('aging.over.title')}</h3>
          {/*
            Accounting decision D78: three figures, never one. The bands hold only what is still owed, so the
            foot of the table is the arrears alone — and a reader who takes that as the whole picture never
            learns that money belonging to someone else is being held. The overpayments are summed here from
            the list below rather than asked of the server, because the server sends the list and no total,
            and inventing a field it does not send is the other failure this codebase keeps finding.
          */}
          <dl className="m-0 grid grid-cols-[auto_auto] gap-x-16 gap-y-4 justify-self-start">
            <Fact label={t('aging.net.arrears')} value={rp(data.grand_total.total)} />
            <Fact label={t('aging.net.over')} value={rp(overpaid(data))} />
            <Fact label={t('aging.net.net')} value={rp(data.grand_total.total + overpaid(data))} />
          </dl>
          <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('aging.net.note')}</p>
          <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('aging.over.note')}</p>
          <table className="type-body w-full max-w-[720px] border-collapse">
            <thead>
              <tr className="border-b border-line text-left">
                <th className="py-8 pr-8 font-medium">{t('aging.col.name')}</th>
                <th className="py-8 pr-8 font-medium">{t('aging.over.col.date')}</th>
                <th className="py-8 text-right font-medium">{t('aging.over.col.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {data.kelebihan_bayar.map((o, i) => (
                <tr
                  key={`${o.debtor_name}|${o.invoice_date ?? ''}|${i}`}
                  className="border-b border-line"
                >
                  <td className="py-4 pr-8 align-top">{o.debtor_name}</td>
                  <td className="py-4 pr-8 align-top text-ink-muted">
                    {o.invoice_date ?? t('aging.undated')}
                  </td>
                  <td className="py-4 text-right align-top tabular-nums">{rp(o.kelebihan)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

type Rp = (v: number) => string;

/** What is being held on someone else's behalf, as a negative figure, straight from the rows on screen. */
function overpaid(data: Ageing): number {
  return data.kelebihan_bayar.reduce((sum, o) => sum + o.kelebihan, 0);
}

/** D76, receivable side: why the register and the ledger differ, measured rather than asserted. */
function Coverage({ c, rp }: { c: NonNullable<Ageing['cakupan']>; rp: Rp }) {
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
function PayableCoverage({ c, rp }: { c: NonNullable<Ageing['cakupan_hutang']>; rp: Rp }) {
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

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="type-body m-0 text-ink-muted">{label}</dt>
      <dd className="type-body m-0 text-right tabular-nums">{value}</dd>
    </>
  );
}
