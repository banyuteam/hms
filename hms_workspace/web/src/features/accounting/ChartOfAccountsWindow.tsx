import { useId, useMemo, useState } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getChartOfAccounts,
  type ChartAccount,
} from './accountingApi';

/**
 * "Daftar Akun" window (`/accounts`): the chart of accounts from the accounting application, read through
 * hms_services. Read-only — creating, editing and approving an account goes through an approval flow that lives
 * in that application's own screens.
 *
 * Its own window rather than a tab in Keuangan, because it is not a report: it has no period, nothing in it is
 * computed from journals, and it does not change month to month.
 */
export function ChartOfAccountsWindow() {
  const { t, locale } = useI18n();
  const [cari, setCari] = useState('');
  const cariId = useId();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.akun);

  const state = useResource(['accounting', 'akun'], () => getChartOfAccounts(), {
    enabled: isLiveApi() && allowed,
  });

  const akun = state.data?.akun;
  const terlihat = useMemo(() => saring(akun ?? [], cari), [akun, cari]);

  if (!isLiveApi()) {
    return <ErrorState title={t('chart.title')} message={t('accounting.liveOnly')} />;
  }
  if (!allowed) {
    return <ErrorState title={t('chart.title')} message={t('chart.forbidden')} />;
  }
  if (state.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (state.error || !state.data) {
    return <ErrorState title={t('chart.title')} message={t('accounting.failed')} />;
  }

  return (
    <div className="flex h-full flex-col gap-16 p-16">
      <div className={`${formStyles.field} max-w-[360px]`}>
        <label htmlFor={cariId}>{t('chart.search')}</label>
        <input
          id={cariId}
          type="search"
          className={`${formStyles.input} px-12`}
          value={cari}
          onChange={(e) => setCari(e.target.value)}
          placeholder={t('chart.searchHint')}
        />
      </div>

      <p className="type-caption m-0 text-ink-muted">
        {t('chart.count', { shown: String(terlihat.length), total: String(state.data.jumlah) })}
      </p>

      <div className="overflow-auto">
        <table className="type-body w-full border-collapse">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-8 pr-8 font-medium">{t('accounting.col.code')}</th>
              <th className="py-8 pr-8 font-medium">{t('accounting.col.name')}</th>
              <th className="py-8 pr-8 font-medium">{t('chart.col.type')}</th>
              <th className="py-8 pr-8 font-medium">{t('chart.col.normalSide')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('chart.col.balance')}</th>
              <th className="py-8 pr-8 font-medium">{t('chart.col.active')}</th>
              <th className="py-8 font-medium">{t('chart.col.approval')}</th>
            </tr>
          </thead>
          <tbody>
            {terlihat.map((a) => (
              <tr key={a.id} className="border-b border-line">
                <td className="py-4 pr-8 align-top tabular-nums text-ink-muted">{a.kode}</td>
                <td
                  className={`py-4 pr-8 align-top ${a.is_header ? 'font-medium text-ink' : 'text-ink'}`}
                  // Indented by depth, and only when nothing is typed: under a search the matches come from all
                  // over the tree, and indenting them by a depth whose parents are not on screen reads as a
                  // hierarchy that is not there.
                  style={{ paddingLeft: cari.trim() === '' ? `${Math.max(0, a.depth) * 16}px` : undefined }}
                >
                  {a.nama}
                  {a.is_header && (
                    <span className="ml-8 text-ink-muted">{t('chart.header')}</span>
                  )}
                </td>
                <td className="py-4 pr-8 align-top">{t(`chart.type.${a.tipe}`)}</td>
                <td className="py-4 pr-8 align-top text-ink-muted">
                  {a.saldo_normal === null ? '' : t(`chart.side.${a.saldo_normal}`)}
                </td>
                {/*
                  Shown per row and never totalled. The figure is a magnitude on the account's own normal side,
                  so a column sum would add a credit balance to a debit one — accumulated depreciation would
                  increase total assets.
                */}
                <td className="py-4 pr-8 text-right align-top tabular-nums">{money(a.saldo, locale)}</td>
                <td className="py-4 pr-8 align-top">
                  {a.aktif ? t('chart.active.yes') : t('chart.active.no')}
                </td>
                <td className="py-4 align-top">{t(`chart.approval.${a.status_approval}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {terlihat.length === 0 && (
          <p className="type-body m-0 py-16 text-ink-muted">{t('chart.noMatch')}</p>
        )}
      </div>
    </div>
  );
}

/** Code or name, case-insensitive. 231 accounts are already in memory, so the filter stays here. */
function saring(akun: ChartAccount[], cari: string): ChartAccount[] {
  const q = cari.trim().toLowerCase();
  if (q === '') return akun;
  return akun.filter((a) => a.kode.toLowerCase().includes(q) || a.nama.toLowerCase().includes(q));
}

function money(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'id-ID', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
