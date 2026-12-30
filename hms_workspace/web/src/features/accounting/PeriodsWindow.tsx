import { useId, useMemo, useState } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import { ACCOUNTING_PERMISSIONS, getPeriods, type PeriodState } from './accountingApi';

/**
 * Closing Periode (`/periods`): which months of the books are shut, and where each closing stands.
 *
 * The screen draws ALL TWELVE months of the chosen year, including the ones the server sent nothing for.
 * That is the whole design, and it comes from accounting decision D52: a period is born when its first
 * journal arrives, so a month with no row has never received a journal at all. Listing only what came back
 * would leave the gaps invisible, and a reader scanning the year would take a missing March for an open
 * March — the opposite of the alarming reading, and the wrong one.
 *
 * Months still ahead are said to have not begun rather than to be missing, and they are left out of the
 * count. A year is not failing because December has not happened yet.
 *
 * The state comes from `status`, never from `terkunci`. A closing that has only been submitted already stops
 * posting, so `terkunci` is true for both "waiting for approval" and "closed" — this screen called January
 * 2026 locked when it had been submitted eight days earlier and approved by nobody.
 */
export function PeriodsWindow() {
  const { t, locale } = useI18n();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.periode);
  const live = isLiveApi() && allowed;
  const yearId = useId();

  const state = useResource(['accounting', 'periode'], () => getPeriods(), {
    enabled: live,
    keepPrevious: true,
  });

  const [chosen, setChosen] = useState<number | null>(null);

  const rows = useMemo(() => state.data?.baris ?? [], [state.data]);
  const years = useMemo(() => [...new Set(rows.map((r) => r.tahun))].sort((a, b) => a - b), [rows]);
  const year = chosen ?? years.at(-1) ?? new Date().getFullYear();

  if (!isLiveApi())
    return <ErrorState title={t('periode.title')} message={t('accounting.liveOnly')} />;
  if (!allowed) return <ErrorState title={t('periode.title')} message={t('periode.forbidden')} />;

  const now = new Date();
  const lastElapsed =
    year < now.getFullYear() ? 12 : year > now.getFullYear() ? 0 : now.getMonth() + 1;

  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    elapsed: i + 1 <= lastElapsed,
    row: rows.find((r) => r.tahun === year && r.bulan === i + 1) ?? null,
  }));
  const gaps = months.filter((m) => m.elapsed && m.row === null).length;

  // Month names from the locale rather than twelve translation keys: they exist already, in every language,
  // and a key per month is twelve chances for the two locale files to drift.
  const monthName = (m: number) =>
    new Date(Date.UTC(year, m - 1, 1)).toLocaleString(locale, { month: 'long', timeZone: 'UTC' });
  const day = (iso: string) => iso.slice(0, 10);

  return (
    <div className="flex h-full flex-col gap-12 overflow-auto p-16">
      <div className={`${formStyles.field} max-w-[180px]`}>
        <label htmlFor={yearId}>{t('periode.year')}</label>
        <select
          id={yearId}
          className={formStyles.input}
          value={year}
          onChange={(e) => setChosen(Number(e.target.value))}
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      {state.isPending && !state.data && <LoadingState message={t('accounting.loading')} />}
      {!state.isPending && (state.error || !state.data) && (
        <ErrorState title={t('periode.title')} message={t('accounting.failed')} />
      )}

      {state.data && (
        <>
          <section className="flex flex-col gap-4 rounded border border-line p-12">
            <p className="type-title m-0">
              {gaps === 0
                ? t('periode.gaps.none', { elapsed: String(lastElapsed) })
                : t('periode.gaps', { gaps: String(gaps), elapsed: String(lastElapsed) })}
            </p>
            <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('periode.note')}</p>
          </section>

          <div className="min-h-[240px] flex-1 overflow-auto">
            <table className="type-body w-full max-w-[860px] border-collapse">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-8 pr-8 font-medium">{t('periode.col.month')}</th>
                  <th className="py-8 pr-8 font-medium">{t('periode.col.state')}</th>
                  <th className="py-8 pr-8 font-medium">{t('periode.col.locked')}</th>
                  <th className="py-8 font-medium">{t('periode.col.closing')}</th>
                </tr>
              </thead>
              <tbody>
                {months.map(({ month, elapsed, row }) => (
                  <tr key={month} className="border-b border-line">
                    <td className="py-4 pr-8">{monthName(month)}</td>
                    <td className="py-4 pr-8">
                      <State row={row} elapsed={elapsed} />
                    </td>
                    <td className="py-4 pr-8 tabular-nums">
                      {row?.dikunci_pada ? day(row.dikunci_pada) : <Dash />}
                    </td>
                    <td className="py-4">
                      <Closing row={row} day={day} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Five states. Two of them the server says nothing about, and two of them share `terkunci: true` — which is
 * why this reads `status` and not the flag.
 */
function State({ row, elapsed }: { row: PeriodState | null; elapsed: boolean }) {
  const { t } = useI18n();
  if (row === null)
    return (
      <span className="text-ink-muted">
        {elapsed ? t('periode.state.noJournal') : t('periode.state.future')}
      </span>
    );
  if (row.status === 'pending_approval') return <>{t('periode.state.pending')}</>;
  return <>{row.status === 'locked' ? t('periode.state.locked') : t('periode.state.open')}</>;
}

function Closing({ row, day }: { row: PeriodState | null; day: (iso: string) => string }) {
  const { t } = useI18n();
  if (row === null) return <Dash />;
  // Rejected first: a closing that was sent back was also submitted, and the later fact is the one to show.
  if (row.closing_ditolak) return <>{t('periode.closing.rejected')}</>;
  if (row.closing_diajukan_pada)
    return <>{t('periode.closing.submitted', { date: day(row.closing_diajukan_pada) })}</>;
  return <Dash />;
}

/** An em dash, so an empty cell reads as "nothing to say here" rather than as a rendering fault. */
function Dash() {
  return <span className="text-ink-muted">—</span>;
}
