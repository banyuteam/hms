import { useEffect, useId, useState } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getDebtorMappings,
  getPayerMappings,
  type AkunRingkas,
} from './accountingApi';
import { rupiahFromDecimal as money } from './money';

/**
 * The two mapping screens: which payer, and which debtor, posts to which receivable account.
 *
 * They are separate windows because the finance side names them separately, and separate components because
 * — unlike the receivables and payables registers — they are not twins: a payer carries two accounts and
 * fits on one page, a debtor carries one and runs to hundreds of rows.
 *
 * They also answer DIFFERENT questions, and saying so is the point. A payer maps to a REVENUE account
 * (4.101, 4.201 and their neighbours): where its billing is recognised. A debtor maps to a RECEIVABLE account
 * (1.141-1.150): where what it owes is carried. Until 30 December 2026 this file called both of them
 * receivable mappings, and a user was shown revenue accounts beneath a note blaming them for where the
 * receivables sit.
 *
 * What both do show is the count of what nobody has decided yet. Until 24 December 2026 no one but
 * super_admin could open either screen in the accounting application, so decisions recorded for months as
 * "waiting for Keuangan" were in fact waiting for a permission that had never been created. The payers were
 * settled on 17 December; the 391 debtors are the ones that were genuinely stuck. A number on a screen people
 * can open is the cheapest guard against that happening again.
 *
 * An undecided mapping is never drawn as an empty cell. A blank reads as a value of nothing; these rows mean
 * nobody has looked, and the two deserve different words.
 */
export function PayerMappingWindow() {
  const { t } = useI18n();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.pemetaanPenjamin);
  const live = isLiveApi() && allowed;

  const state = useResource(['accounting', 'pemetaan', 'penjamin'], () => getPayerMappings(), {
    enabled: live,
    keepPrevious: true,
  });

  if (!isLiveApi())
    return <ErrorState title={t('pemetaanPenjamin.title')} message={t('accounting.liveOnly')} />;
  if (!allowed)
    return (
      <ErrorState title={t('pemetaanPenjamin.title')} message={t('pemetaanPenjamin.forbidden')} />
    );

  const data = state.data;

  return (
    <div className="flex h-full flex-col gap-12 overflow-auto p-16">
      {state.isPending && !data && <LoadingState message={t('accounting.loading')} />}
      {!state.isPending && (state.error || !data) && (
        <ErrorState title={t('pemetaanPenjamin.title')} message={t('accounting.failed')} />
      )}

      {data && (
        <>
          <Undecided
            undecided={data.belum_diputuskan}
            total={data.jumlah}
            note={t('pemetaanPenjamin.note')}
          />

          <div className="min-h-[240px] flex-1 overflow-auto">
            <table className="type-body w-full border-collapse">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-8 pr-8 font-medium">{t('pemetaan.col.code')}</th>
                  <th className="py-8 pr-8 font-medium">{t('pemetaanPenjamin.col.party')}</th>
                  <th className="py-8 pr-8 font-medium">{t('pemetaanPenjamin.col.inpatient')}</th>
                  <th className="py-8 pr-8 font-medium">{t('pemetaanPenjamin.col.outpatient')}</th>
                  <th className="py-8 font-medium">{t('pemetaan.col.decided')}</th>
                </tr>
              </thead>
              <tbody>
                {data.baris.map((r) => (
                  <tr key={r.kd_pj} className="border-b border-line">
                    <td className="py-4 pr-8 align-top tabular-nums">{r.kd_pj}</td>
                    <td className="py-4 pr-8 align-top">{r.nama}</td>
                    <td className="py-4 pr-8 align-top">
                      <Akun akun={r.akun_ranap} />
                    </td>
                    <td className="py-4 pr-8 align-top">
                      <Akun akun={r.akun_ralan} />
                    </td>
                    <td className="py-4 align-top">
                      <Decided on={r.diputuskan_pada} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {data.baris.length === 0 && (
              <p className="type-body m-0 py-16 text-ink-muted">{t('pemetaan.noRows')}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function DebtorMappingWindow() {
  const { t, locale } = useI18n();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.pemetaanDebitur);
  const live = isLiveApi() && allowed;

  const [onlyUndecided, setOnlyUndecided] = useState(false);
  const [page, setPage] = useState(1);
  const filterId = useId();

  const state = useResource(
    ['accounting', 'pemetaan', 'debitur', String(onlyUndecided), String(page)],
    () => getDebtorMappings({ halaman: page, belum_diputuskan: onlyUndecided }),
    { enabled: live, keepPrevious: true },
  );

  // Page 7 of the whole table is not page 7 of the undecided ones, and asking for it shows an empty table
  // that reads as "nothing left to decide" — the opposite of the truth.
  useEffect(() => {
    setPage(1);
  }, [onlyUndecided]);

  if (!isLiveApi())
    return <ErrorState title={t('pemetaanDebitur.title')} message={t('accounting.liveOnly')} />;
  if (!allowed)
    return (
      <ErrorState title={t('pemetaanDebitur.title')} message={t('pemetaanDebitur.forbidden')} />
    );

  const data = state.data;
  const pages = data ? Math.max(1, Math.ceil(data.jumlah / data.per_halaman)) : 1;

  return (
    <div className="flex h-full flex-col gap-12 overflow-auto p-16">
      <label className={`${formStyles.field} flex-row items-center gap-8`} htmlFor={filterId}>
        <input
          id={filterId}
          type="checkbox"
          checked={onlyUndecided}
          onChange={(e) => setOnlyUndecided(e.target.checked)}
        />
        {t('pemetaanDebitur.onlyUndecided')}
      </label>

      {state.isPending && !data && <LoadingState message={t('accounting.loading')} />}
      {!state.isPending && (state.error || !data) && (
        <ErrorState title={t('pemetaanDebitur.title')} message={t('accounting.failed')} />
      )}

      {data && (
        <>
          <Undecided
            undecided={data.belum_diputuskan}
            total={data.total}
            note={t('pemetaanDebitur.note')}
          />
          <p className="type-caption m-0 max-w-[90ch] text-ink-muted">
            {t('pemetaanDebitur.verbatim')}
          </p>

          <div className="min-h-[240px] flex-1 overflow-auto">
            <table className="type-body w-full border-collapse">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-8 pr-8 font-medium">{t('pemetaanDebitur.col.party')}</th>
                  <th className="py-8 pr-8 font-medium">{t('pemetaan.col.account')}</th>
                  <th className="py-8 pr-8 text-right font-medium">
                    {t('pemetaanDebitur.col.outstanding')}
                  </th>
                  <th className="py-8 font-medium">{t('pemetaan.col.decided')}</th>
                </tr>
              </thead>
              <tbody>
                {data.baris.map((r) => (
                  <tr key={r.nama} className="border-b border-line">
                    {/*
                      Rendered inside a quoted span because D71 keeps names exactly as they came, and a
                      trailing space — which is the whole difference between two rows here — is invisible
                      otherwise. A reader who cannot see the difference reads a duplicate and reports a bug.
                    */}
                    <td className="py-4 pr-8 align-top">
                      <span className="whitespace-pre">{`\u201c${r.nama}\u201d`}</span>
                    </td>
                    <td className="py-4 pr-8 align-top">
                      <Akun akun={r.akun} />
                    </td>
                    <td className="py-4 pr-8 text-right align-top tabular-nums">
                      {money(r.sisa_piutang, locale)}
                    </td>
                    <td className="py-4 align-top">
                      <Decided on={r.diputuskan_pada} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {data.baris.length === 0 && (
              <p className="type-body m-0 py-16 text-ink-muted">{t('pemetaan.noRows')}</p>
            )}
          </div>

          <div className="flex items-center gap-16">
            <p className="type-caption m-0 text-ink-muted">
              {t('accounting.paging.range', {
                from: String(
                  data.baris.length === 0 ? 0 : (data.halaman - 1) * data.per_halaman + 1,
                ),
                to: String((data.halaman - 1) * data.per_halaman + data.baris.length),
                total: String(data.jumlah),
              })}
            </p>
            <button
              type="button"
              className={pagingButton}
              disabled={data.halaman <= 1}
              onClick={() => setPage(data.halaman - 1)}
            >
              {t('accounting.paging.previous')}
            </button>
            <button
              type="button"
              className={pagingButton}
              disabled={data.halaman >= pages}
              onClick={() => setPage(data.halaman + 1)}
            >
              {t('accounting.paging.next')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The figure both screens exist for, stated before the rows rather than left to be counted off them. */
function Undecided({ undecided, total, note }: { undecided: number; total: number; note: string }) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-4 rounded border border-line p-12">
      <p className="type-title m-0">
        {t('pemetaan.undecided', { undecided: String(undecided), total: String(total) })}
      </p>
      <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{note}</p>
    </section>
  );
}

/** Nothing decided is said in words, not left as a blank that reads like a value of none. */
function Akun({ akun }: { akun: AkunRingkas | null }) {
  const { t } = useI18n();
  if (akun === null) return <span className="text-ink-muted">{t('pemetaan.undecidedCell')}</span>;
  return (
    <>
      <span className="tabular-nums text-ink-muted">{akun.kode}</span> {akun.nama}
    </>
  );
}

function Decided({ on }: { on: string | null }) {
  const { t } = useI18n();
  if (on === null) return <span className="text-ink-muted">{t('pemetaan.never')}</span>;
  return <span className="tabular-nums">{on.slice(0, 10)}</span>;
}

const pagingButton =
  'rounded border border-line px-12 py-4 type-body disabled:opacity-40 disabled:cursor-not-allowed';
