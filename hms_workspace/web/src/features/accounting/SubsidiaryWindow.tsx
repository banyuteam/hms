import { useId, useState } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getSubsidiary,
  getSubsidiaryAccounts,
  type Subsidiary,
} from './accountingApi';
import { rupiahFromDecimal as money } from './money';

/**
 * "Buku Pembantu" window (`/subsidiary-ledger`): one account's balance broken down by counterparty, in the same
 * four columns as the finance department's own worksheet. Read-only.
 *
 * Two things here are the report's rules rather than this screen's.
 *
 * The comparison against the general ledger is shown EVERY time, agreeing or not (accounting decision D70). A
 * subsidiary ledger that does not agree with its parent account is a wrong subsidiary ledger, and that must be
 * readable without being looked for. Showing it only when it disagrees would leave a reader unable to tell
 * "agrees" from "not checked".
 *
 * One account at a time is also the report's rule: every counterparty in every account at once is thousands of
 * rows, and both the accounting application and hms_services refuse it.
 */
export function SubsidiaryWindow() {
  const { t, locale } = useI18n();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [chosen, setChosen] = useState<number | null>(null);
  const yearId = useId();
  const monthId = useId();
  const accountId = useId();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.pembantu);

  const daftar = useResource(['accounting', 'buku-pembantu', 'akun'], getSubsidiaryAccounts, {
    enabled: isLiveApi() && allowed,
  });

  // Derived, not reset in an effect: if the chosen id is not in the list that arrived, nothing is chosen, and
  // that is true the moment the list changes rather than one render later.
  const pilihan = daftar.data?.akun ?? [];
  const selected = pilihan.some((a) => a.id === chosen) ? chosen : null;

  const buku = useResource(
    ['accounting', 'buku-pembantu', year, month, selected],
    () => getSubsidiary(year, month, selected as number),
    { enabled: isLiveApi() && allowed && selected !== null, keepPrevious: true },
  );

  if (!isLiveApi())
    return <ErrorState title={t('pembantu.title')} message={t('accounting.liveOnly')} />;
  if (!allowed) return <ErrorState title={t('pembantu.title')} message={t('pembantu.forbidden')} />;

  return (
    <div className="flex h-full flex-col gap-16 overflow-auto p-16">
      <div className="flex flex-wrap items-end gap-16">
        <div className={`${formStyles.field} max-w-[480px] flex-1`}>
          <label htmlFor={accountId}>{t('pembantu.account')}</label>
          <select
            id={accountId}
            className={formStyles.input}
            value={selected === null ? '' : String(selected)}
            onChange={(e) => setChosen(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">{t('pembantu.choose')}</option>
            {pilihan.map((a) => (
              <option key={a.id} value={a.id}>
                {`${a.kode} — ${a.nama}`}
              </option>
            ))}
          </select>
        </div>
        <div className={`${formStyles.field} max-w-[120px]`}>
          <label htmlFor={yearId}>{t('pembantu.year')}</label>
          <input
            id={yearId}
            type="number"
            className={`${formStyles.input} px-12`}
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          />
        </div>
        <div className={`${formStyles.field} max-w-[120px]`}>
          <label htmlFor={monthId}>{t('pembantu.month')}</label>
          <input
            id={monthId}
            type="number"
            min={1}
            max={12}
            className={`${formStyles.input} px-12`}
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
          />
        </div>
      </div>

      {daftar.isPending && <LoadingState message={t('accounting.loading')} />}
      {!daftar.isPending && (daftar.error || !daftar.data) && (
        <ErrorState title={t('pembantu.title')} message={t('accounting.failed')} />
      )}

      {/*
        Null means the per-counterparty opening balances were never imported, so every figure in the opening
        column is zero for that reason and not because nothing was owed. A zero that means "unknown" is exactly
        the kind of figure people go on to build on.
      */}
      {daftar.data && daftar.data.batas_saldo_awal === null && (
        <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('pembantu.noOpening')}</p>
      )}
      {daftar.data?.batas_saldo_awal != null && (
        <p className="type-caption m-0 text-ink-muted">
          {t('pembantu.openingFrom', { date: daftar.data.batas_saldo_awal })}
        </p>
      )}

      {daftar.data && selected === null && (
        <p className="type-body m-0 text-ink-muted">{t('pembantu.pickFirst')}</p>
      )}

      {selected !== null && buku.isPending && <LoadingState message={t('accounting.loading')} />}
      {selected !== null && !buku.isPending && (buku.error || !buku.data) && (
        <ErrorState title={t('pembantu.title')} message={t('accounting.failed')} />
      )}
      {selected !== null && buku.data && <Report data={buku.data} locale={locale} />}
    </div>
  );
}

function Report({ data, locale }: { data: Subsidiary; locale: string }) {
  const { t } = useI18n();
  const rp = (v: number) => money(v, locale);
  const agrees = data.selisih === 0;

  return (
    <>
      {/*
        D70, and it comes before the rows on purpose: the first thing to know about a subsidiary ledger is
        whether it agrees with its parent. Reading the breakdown first and the verdict afterwards is how a
        wrong breakdown gets believed.
      */}
      <section className="flex flex-col gap-8 rounded border border-line p-12">
        <h3 className="type-title m-0">{t('pembantu.compare.title')}</h3>
        <dl className="m-0 grid grid-cols-[auto_auto] gap-x-16 gap-y-4 justify-self-start">
          <Fact label={t('pembantu.compare.subsidiary')} value={rp(data.jumlah.akhir)} />
          <Fact label={t('pembantu.compare.ledger')} value={rp(data.buku_besar.akhir)} />
          <Fact label={t('pembantu.compare.difference')} value={rp(data.selisih)} />
        </dl>
        <p className="type-caption m-0 max-w-[90ch] text-ink-muted">
          {agrees ? t('pembantu.compare.agrees') : t('pembantu.compare.differs')}
        </p>
      </section>

      <div className="overflow-auto">
        <table className="type-body w-full border-collapse">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-8 pr-8 font-medium">{t('pembantu.col.code')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('pembantu.col.opening')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('pembantu.col.debit')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('pembantu.col.credit')}</th>
              <th className="py-8 text-right font-medium">{t('pembantu.col.closing')}</th>
            </tr>
          </thead>
          <tbody>
            {data.baris.map((r) => (
              <tr key={r.kode} className="border-b border-line">
                {/* Helper codes are stored exactly as finance typed them (D71): not normalised, not merged.
                    Two spellings of one party are shown as two rows, because merging them is a decision only
                    finance may take and one nobody could undo afterwards. */}
                <td className="py-4 pr-8 align-top">{r.kode}</td>
                <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(r.awal)}</td>
                <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(r.debet)}</td>
                <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(r.kredit)}</td>
                <td className="py-4 text-right align-top tabular-nums">{rp(r.akhir)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line font-medium">
              <td className="py-8 pr-8">{t('pembantu.total')}</td>
              <td className="py-8 pr-8 text-right tabular-nums">{rp(data.jumlah.awal)}</td>
              <td className="py-8 pr-8 text-right tabular-nums">{rp(data.jumlah.debet)}</td>
              <td className="py-8 pr-8 text-right tabular-nums">{rp(data.jumlah.kredit)}</td>
              <td className="py-8 text-right tabular-nums">{rp(data.jumlah.akhir)}</td>
            </tr>
          </tfoot>
        </table>

        {data.baris.length === 0 && (
          <p className="type-body m-0 py-16 text-ink-muted">{t('pembantu.noRows')}</p>
        )}
      </div>
    </>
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
