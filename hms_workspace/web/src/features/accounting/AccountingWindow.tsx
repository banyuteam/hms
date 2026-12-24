import { Fragment, useId, useState } from 'react';
import { formStyles } from '@/components/formStyles';
import { isLiveApi } from '@/api/liveApi';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getBalanceSheet,
  getCashFlow,
  getIncomeStatement,
  getLedger,
  getLedgerAccounts,
  getTrialBalance,
  getWorksheet,
  type AccountingGroup,
  type AccountingLine,
  type JournalLine,
  type TrialBalanceRow,
  type WorksheetTotals,
} from './accountingApi';
import { rupiahFromDecimal as money } from './money';

type ReportKey = 'neraca' | 'labaRugi' | 'neracaSaldo' | 'cashFlow' | 'neracaLajur' | 'bukuBesar';

/**
 * "Keuangan" window (`/accounting`): the financial statements of the accounting application, read through
 * hms_services (ADR-SVC-014). Read-only, and holds no patient data.
 *
 * Six reports: the five the owner listed on 2026-12-22, plus the balance sheet, which he did not list but which
 * was already built. Ageing is the one left, and he grouped it with the subsidiary ledgers rather than here.
 */
export function AccountingWindow() {
  const { t } = useI18n();
  const [report, setReport] = useState<ReportKey>('neraca');
  const periods = recentPeriods();
  const [period, setPeriod] = useState(periods[0]);
  const periodId = useId();
  const canNeraca = usePermission(ACCOUNTING_PERMISSIONS.neraca);
  const canLabaRugi = usePermission(ACCOUNTING_PERMISSIONS.labaRugi);
  const canNeracaSaldo = usePermission(ACCOUNTING_PERMISSIONS.neracaSaldo);
  const canCashFlow = usePermission(ACCOUNTING_PERMISSIONS.cashFlow);
  const canNeracaLajur = usePermission(ACCOUNTING_PERMISSIONS.neracaLajur);
  const canBukuBesar = usePermission(ACCOUNTING_PERMISSIONS.bukuBesar);

  // Synthetic data would mean inventing a balance sheet, and an invented balance sheet is exactly the thing that
  // ends up in a screenshot. The window says so instead, the same as the tariff book.
  if (!isLiveApi()) {
    return <ErrorState title={t('accounting.title')} message={t('accounting.liveOnly')} />;
  }
  if (
    !canNeraca &&
    !canLabaRugi &&
    !canNeracaSaldo &&
    !canCashFlow &&
    !canNeracaLajur &&
    !canBukuBesar
  ) {
    return <ErrorState title={t('accounting.title')} message={t('accounting.forbidden')} />;
  }

  const allowed: ReportKey[] = [];
  if (canNeraca) allowed.push('neraca');
  if (canLabaRugi) allowed.push('labaRugi');
  if (canNeracaSaldo) allowed.push('neracaSaldo');
  if (canCashFlow) allowed.push('cashFlow');
  if (canNeracaLajur) allowed.push('neracaLajur');
  if (canBukuBesar) allowed.push('bukuBesar');
  const current = allowed.includes(report) ? report : allowed[0];

  return (
    <div className="flex h-full flex-col gap-16 p-16">
      {allowed.length > 1 && (
        <div role="tablist" className="flex gap-8">
          {allowed.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={key === current}
              onClick={() => setReport(key)}
              className={
                key === current
                  ? 'type-body cursor-pointer rounded-sm border border-line bg-hover px-12 py-8 text-ink'
                  : 'type-body cursor-pointer rounded-sm border border-line bg-transparent px-12 py-8 text-ink-secondary hover:bg-hover'
              }
            >
              {t(`accounting.${key}.title`)}
            </button>
          ))}
        </div>
      )}
      <div className={`${formStyles.field} max-w-[280px]`}>
        <label htmlFor={periodId}>{t('accounting.period')}</label>
        <select
          id={periodId}
          className={formStyles.input}
          value={`${period.year}-${period.month}`}
          onChange={(e) => {
            // Value is built from the same list below, so a match always exists; this also keeps the chosen period
            // a Period rather than two numbers that might be NaN.
            const picked = periods.find((p) => `${p.year}-${p.month}` === e.target.value);
            if (picked) setPeriod(picked);
          }}
        >
          {periods.map((p) => (
            <option key={`${p.year}-${p.month}`} value={`${p.year}-${p.month}`}>
              {`${t(monthKey(p.month))} ${p.year}`}
            </option>
          ))}
        </select>
      </div>

      {current === 'neraca' && <Neraca {...period} />}
      {current === 'labaRugi' && <LabaRugi {...period} />}
      {current === 'neracaSaldo' && <NeracaSaldo {...period} />}
      {current === 'cashFlow' && <CashFlow {...period} />}
      {current === 'neracaLajur' && <NeracaLajur {...period} />}
      {current === 'bukuBesar' && <BukuBesar {...period} />}
    </div>
  );
}

function monthKey(month: number): string {
  return `month.${month}`;
}

type Period = { year: number; month: number };

/** Periods offered: this month and the 23 before it. Older books exist, but a two-year window covers what anyone
 *  looks up from a hospital workspace, and a free year field invites typos that produce an empty report. */
function recentPeriods(): [Period, ...Period[]] {
  const now = new Date();
  const first: Period = { year: now.getFullYear(), month: now.getMonth() + 1 };
  const rest: Period[] = [];
  for (let i = 1; i < 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    rest.push({ year: d.getFullYear(), month: d.getMonth() + 1 });
  }
  return [first, ...rest];
}

function Neraca({ year, month }: { year: number; month: number }) {
  const { t, locale } = useI18n();
  const state = useResource(['accounting', 'neraca', year, month], () =>
    getBalanceSheet(year, month),
  );

  if (state.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (state.error || !state.data) {
    return <ErrorState title={t('accounting.neraca.title')} message={t('accounting.failed')} />;
  }

  const d = state.data;

  return (
    <div className="flex flex-col gap-24 overflow-auto">
      <Group title={t('accounting.neraca.assets')} group={d.aset} locale={locale} />
      <Group title={t('accounting.neraca.liabilities')} group={d.kewajiban} locale={locale} />
      <Group title={t('accounting.neraca.equity')} group={d.ekuitas} locale={locale} />

      {/*
        Two figures that live in no account at all: there is no year-end closing journal in the accounting
        application, so last year's result and this year's are computed and reported as their own lines. Shown
        apart from the equity accounts so nobody looks for them in the ledger and concludes something is missing.
      */}
      <dl className="type-body m-0 grid grid-cols-[1fr_auto] gap-x-16 gap-y-8">
        <dt className="m-0 text-ink-secondary">{t('accounting.neraca.priorYear')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.laba_tahun_lalu, locale)}</dd>
        <dt className="m-0 text-ink-secondary">{t('accounting.neraca.currentYear')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.laba_rugi_berjalan, locale)}</dd>
        <dt className="m-0 font-medium text-ink">{t('accounting.neraca.totalLiabEquity')}</dt>
        <dd className="m-0 text-right font-medium tabular-nums">
          {money(d.total_kewajiban_ekuitas, locale)}
        </dd>
      </dl>

      {/*
        The difference is shown as it stands, not folded into a "balanced" verdict. What counts as balanced is one
        decision and it belongs to the accounting application, not to a second opinion here.
      */}
      {Math.abs(d.selisih) >= 0.01 && (
        <p className="type-body m-0 text-status-warning-fg">
          {t('accounting.neraca.difference', { amount: money(d.selisih, locale) })}
        </p>
      )}
    </div>
  );
}

function LabaRugi({ year, month }: { year: number; month: number }) {
  const { t, locale } = useI18n();
  const state = useResource(['accounting', 'laba-rugi', year, month], () =>
    getIncomeStatement(year, month),
  );

  if (state.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (state.error || !state.data) {
    return <ErrorState title={t('accounting.labaRugi.title')} message={t('accounting.failed')} />;
  }

  const d = state.data;

  return (
    <div className="flex flex-col gap-24 overflow-auto">
      <Group
        title={t('accounting.labaRugi.revenue')}
        group={{ baris: d.pendapatan, total: d.total.pendapatan }}
        locale={locale}
      />
      <Group
        title={t('accounting.labaRugi.cogs')}
        group={{ baris: d.hpp, total: d.total.hpp }}
        locale={locale}
      />
      <Group
        title={t('accounting.labaRugi.expenses')}
        group={{ baris: d.beban, total: d.total.beban }}
        locale={locale}
      />
      <Group
        title={t('accounting.labaRugi.otherCost')}
        group={{ baris: d.biaya_lain, total: d.total.biaya_lain }}
        locale={locale}
      />
      <Group
        title={t('accounting.labaRugi.tax')}
        group={{ baris: d.pajak, total: d.total.pajak }}
        locale={locale}
      />

      <dl className="type-body m-0 grid grid-cols-[1fr_auto] gap-x-16 gap-y-8">
        <dt className="m-0 text-ink-secondary">{t('accounting.labaRugi.gross')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.total.laba_kotor, locale)}</dd>
        <dt className="m-0 text-ink-secondary">{t('accounting.labaRugi.operating')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.total.laba_operasi, locale)}</dd>
        <dt className="m-0 font-medium text-ink">{t('accounting.labaRugi.net')}</dt>
        <dd className="m-0 text-right font-medium tabular-nums">
          {money(d.total.laba_rugi, locale)}
        </dd>
      </dl>
    </div>
  );
}

function NeracaSaldo({ year, month }: { year: number; month: number }) {
  const { t, locale } = useI18n();
  const state = useResource(['accounting', 'neraca-saldo', year, month], () =>
    getTrialBalance(year, month),
  );

  if (state.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (state.error || !state.data) {
    return (
      <ErrorState title={t('accounting.neracaSaldo.title')} message={t('accounting.failed')} />
    );
  }

  const d = state.data.data;
  const adaCampuran = d.rows.some((r) => r.subtotal_campuran);

  return (
    <div className="flex flex-col gap-16 overflow-auto">
      <table className="type-body w-full border-collapse">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="py-8 pr-8 font-medium">{t('accounting.col.code')}</th>
            <th className="py-8 pr-8 font-medium">{t('accounting.col.name')}</th>
            <th className="py-8 pr-8 text-right font-medium">{t('accounting.col.opening')}</th>
            <th className="py-8 pr-8 text-right font-medium">{t('accounting.col.debit')}</th>
            <th className="py-8 pr-8 text-right font-medium">{t('accounting.col.credit')}</th>
            <th className="py-8 text-right font-medium">{t('accounting.col.closing')}</th>
          </tr>
        </thead>
        <tbody>
          {d.rows.map((row) => (
            <BarisNeracaSaldo
              key={row.account_id}
              row={row}
              locale={locale}
              dash={t('accounting.noAmount')}
            />
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line">
            <td />
            <td className="py-8 pr-8 font-medium text-ink">{t('accounting.total')}</td>
            <td />
            <td className="py-8 pr-8 text-right font-medium tabular-nums">
              {money(d.total_debit, locale)}
            </td>
            <td className="py-8 pr-8 text-right font-medium tabular-nums">
              {money(d.total_credit, locale)}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>

      {!d.is_balanced && (
        <p className="type-body m-0 text-status-warning-fg">
          {t('accounting.neracaSaldo.notBalanced')}
        </p>
      )}

      {adaCampuran && (
        <p className="type-body m-0 text-ink-muted">{t('accounting.neracaSaldo.mixedNote')}</p>
      )}
    </div>
  );
}

function BarisNeracaSaldo({
  row,
  locale,
  dash,
}: {
  row: TrialBalanceRow;
  locale: string;
  dash: string;
}) {
  // An em dash exactly where the server sent null, and nowhere else. Null is how the accounting application says
  // no lawful figure exists — on a mixed-direction subtotal, where the balances would be sums of opposite signs.
  // Not zero: zero is a real amount and invites someone to add the column up.
  //
  // The movement columns are NOT dashed on those rows, because debit is debit whichever way the children run and
  // the accounting application prints them. This screen used to dash all four, which hid two lawful figures; it
  // looked right only because `opening_balance` and `closing_balance` reached it as 0 rather than null, and a
  // dash was the only way left to avoid printing four zeros. `subtotal_campuran` is the reason a balance is
  // absent, never the signal — the server says which figures do not exist, and this screen does not re-derive it.
  const nilai = (v: number | null) => (v === null ? dash : money(v, locale));

  // Group rows already contain their children's figures. Set apart so the eye does not sum a column that is
  // already summed — the accounting application's own screens do the same.
  const gaya = row.is_header || row.subtotal_turunan ? 'font-medium text-ink' : 'text-ink';

  return (
    <tr className="border-b border-line">
      <td className="py-4 pr-8 align-top text-ink-muted tabular-nums">{row.code}</td>
      <td
        className={`py-4 pr-8 align-top ${gaya}`}
        style={{ paddingLeft: `${indent(row.depth)}px` }}
      >
        {row.name}
      </td>
      <td className="py-4 pr-8 text-right align-top tabular-nums">{nilai(row.opening_balance)}</td>
      <td className="py-4 pr-8 text-right align-top tabular-nums">{nilai(row.debit_amount)}</td>
      <td className="py-4 pr-8 text-right align-top tabular-nums">{nilai(row.credit_amount)}</td>
      <td className="py-4 text-right align-top tabular-nums">{nilai(row.closing_balance)}</td>
    </tr>
  );
}

/**
 * Indent for one row of the account tree.
 *
 * Clamped at zero because depth is not guaranteed: the accounting application currently reports 0 for every
 * account on these reports, and `(depth - 1) * 16` on that turns into a negative padding that pulls the name out
 * of its column.
 */
function indent(depth: number): number {
  return Math.max(0, depth - 1) * 16;
}

function BukuBesar({ year, month }: { year: number; month: number }) {
  const { t, locale } = useI18n();
  const [chosen, setChosen] = useState<number | null>(null);
  const accountId = useId();

  const daftar = useResource(['accounting', 'buku-besar', 'akun', year, month], () =>
    getLedgerAccounts(year, month),
  );

  // The list is per period, so an account picked in one month may not exist in the next. Derived rather than
  // reset in an effect: if the chosen id is not in the list that arrived, nothing is chosen, and that is true
  // the moment the list changes instead of one render later.
  const pilihan = daftar.data?.akun ?? [];
  const selected = pilihan.some((a) => a.id === chosen) ? chosen : null;

  const buku = useResource(
    ['accounting', 'buku-besar', year, month, selected],
    () => getLedger(year, month, selected as number),
    { enabled: selected !== null },
  );

  if (daftar.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (daftar.error || !daftar.data) {
    return <ErrorState title={t('accounting.bukuBesar.title')} message={t('accounting.failed')} />;
  }

  return (
    <div className="flex flex-col gap-16 overflow-auto">
      <div className={`${formStyles.field} max-w-[480px]`}>
        <label htmlFor={accountId}>{t('accounting.bukuBesar.account')}</label>
        <select
          id={accountId}
          className={formStyles.input}
          value={selected === null ? '' : String(selected)}
          onChange={(e) => setChosen(e.target.value === '' ? null : Number(e.target.value))}
        >
          <option value="">{t('accounting.bukuBesar.choose')}</option>
          {pilihan.map((a) => (
            <option key={a.id} value={a.id}>
              {`${a.kode} — ${a.nama}`}
            </option>
          ))}
        </select>
      </div>

      {/* One account at a time is the report's own rule, not this screen's: October 2026 across every account is
          5.225 rows, and both the accounting application and hms_services refuse that. Said here so the person
          does not look for an "all accounts" option that was deliberately not built. */}
      {selected === null && (
        <p className="type-body m-0 text-ink-muted">{t('accounting.bukuBesar.pickFirst')}</p>
      )}

      {selected !== null && buku.isPending && <LoadingState message={t('accounting.loading')} />}
      {selected !== null && (buku.error || (!buku.isPending && !buku.data)) && (
        <ErrorState title={t('accounting.bukuBesar.title')} message={t('accounting.failed')} />
      )}
      {selected !== null &&
        buku.data?.akun.map((akun) => (
          <div key={akun.kode} className="flex flex-col gap-8">
            <dl className="type-body m-0 grid grid-cols-[1fr_auto] gap-x-16 gap-y-8">
              <dt className="m-0 text-ink-secondary">{t('accounting.col.opening')}</dt>
              <dd className="m-0 text-right tabular-nums">{money(akun.saldo_awal, locale)}</dd>
              <dt className="m-0 text-ink-secondary">{t('accounting.col.debit')}</dt>
              <dd className="m-0 text-right tabular-nums">{money(akun.total_debit, locale)}</dd>
              <dt className="m-0 text-ink-secondary">{t('accounting.col.credit')}</dt>
              <dd className="m-0 text-right tabular-nums">{money(akun.total_kredit, locale)}</dd>
              <dt className="m-0 font-medium text-ink">{t('accounting.col.closing')}</dt>
              <dd className="m-0 text-right font-medium tabular-nums">
                {money(akun.saldo_akhir, locale)}
              </dd>
            </dl>
            {/* The same paged list the cash flow statement uses: one account in one month runs to 137 postings
                for the cashier's account alone. */}
            <DaftarJurnal rows={akun.baris} locale={locale} />
          </div>
        ))}
    </div>
  );
}

function NeracaLajur({ year, month }: { year: number; month: number }) {
  const { t, locale } = useI18n();
  const state = useResource(['accounting', 'neraca-lajur', year, month], () =>
    getWorksheet(year, month),
  );

  if (state.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (state.error || !state.data) {
    return (
      <ErrorState title={t('accounting.neracaLajur.title')} message={t('accounting.failed')} />
    );
  }

  const d = state.data.data;

  // Which side the balancing figure sits on is the accounting, and the sign of laba_rugi says which word belongs
  // on the row: negative is a loss. Reading it off the columns instead would mean deciding here what the books
  // already decided.
  const hasil =
    d.laba_rugi < 0
      ? t('accounting.neracaLajur.loss')
      : d.laba_rugi > 0
        ? t('accounting.neracaLajur.profit')
        : t('accounting.neracaLajur.balancing');

  return (
    <div className="flex flex-col gap-16 overflow-auto">
      <table className="type-body w-full border-collapse">
        <thead>
          <tr className="border-b border-line">
            <th className="py-8 pr-8 text-left font-medium" rowSpan={2}>
              {t('accounting.col.code')}
            </th>
            <th className="py-8 pr-8 text-left font-medium" rowSpan={2}>
              {t('accounting.col.name')}
            </th>
            <th className="py-8 pr-8 text-center font-medium" colSpan={2}>
              {t('accounting.neracaSaldo.title')}
            </th>
            <th className="py-8 pr-8 text-center font-medium" colSpan={2}>
              {t('accounting.labaRugi.title')}
            </th>
            <th className="py-8 text-center font-medium" colSpan={2}>
              {t('accounting.neraca.title')}
            </th>
          </tr>
          <tr className="border-b border-line text-right">
            {['ns', 'lr', 'ner'].map((g) => (
              <Fragment key={g}>
                <th className="py-8 pr-8 font-medium">{t('accounting.col.debit')}</th>
                <th className="py-8 pr-8 font-medium">{t('accounting.col.credit')}</th>
              </Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {d.rows.map((row) => (
            <tr key={row.code} className="border-b border-line">
              <td className="py-4 pr-8 align-top text-ink-muted tabular-nums">{row.code}</td>
              <td
                className={`py-4 pr-8 align-top ${row.turunan ? 'font-medium text-ink' : 'text-ink'}`}
              >
                {row.name}
              </td>
              <Angka value={row.ns_debit} locale={locale} />
              <Angka value={row.ns_credit} locale={locale} />
              <Angka value={row.lr_debit} locale={locale} />
              <Angka value={row.lr_credit} locale={locale} />
              <Angka value={row.ner_debit} locale={locale} />
              <Angka value={row.ner_credit} locale={locale} last />
            </tr>
          ))}
        </tbody>
        <tfoot>
          {/* Three stages, not three opinions: totals, then the balancing figure added, then the bridge taken off. */}
          <BarisTotal label={t('accounting.total')} totals={d.totals} locale={locale} bold />
          <tr className="border-b border-line">
            <td />
            <td className="py-4 pr-8 text-ink-secondary">{hasil}</td>
            <Angka value={0} locale={locale} blank />
            <Angka value={0} locale={locale} blank />
            <Angka value={d.penyeimbang.lr_debit} locale={locale} />
            <Angka value={d.penyeimbang.lr_credit} locale={locale} />
            <Angka value={d.penyeimbang.ner_debit} locale={locale} />
            <Angka value={d.penyeimbang.ner_credit} locale={locale} last />
          </tr>
          <BarisTotal
            label={t('accounting.neracaLajur.afterBalancing')}
            totals={d.totals_akhir}
            locale={locale}
            bold
          />
          <tr className="border-b border-line">
            <td />
            <td className="py-4 pr-8 text-ink-secondary">{t('accounting.neracaLajur.bridge')}</td>
            {/* One figure per column pair: the same amount comes off both the debit and the credit side. */}
            <td className="py-4 pr-8 text-right align-top tabular-nums text-ink-muted" colSpan={2}>
              {money(d.jembatan.ns, locale)}
            </td>
            <td className="py-4 pr-8 text-right align-top tabular-nums text-ink-muted" colSpan={2}>
              {money(d.jembatan.lr, locale)}
            </td>
            <td className="py-4 text-right align-top tabular-nums text-ink-muted" colSpan={2}>
              {money(d.jembatan.ner, locale)}
            </td>
          </tr>
          <BarisTotal
            label={t('accounting.neracaLajur.financeConvention')}
            totals={d.totals_konvensi}
            locale={locale}
            bold
          />
        </tfoot>
      </table>

      <p className="type-caption m-0 text-ink-muted">{t('accounting.neracaLajur.bridgeNote')}</p>
    </div>
  );
}

function BarisTotal({
  label,
  totals,
  locale,
  bold,
}: {
  label: string;
  totals: WorksheetTotals;
  locale: string;
  bold?: boolean;
}) {
  const weight = bold ? 'font-medium text-ink' : 'text-ink-secondary';
  return (
    <tr className="border-t border-line">
      <td />
      <td className={`py-8 pr-8 ${weight}`}>{label}</td>
      <Angka value={totals.ns_debit} locale={locale} bold={bold} />
      <Angka value={totals.ns_credit} locale={locale} bold={bold} />
      <Angka value={totals.lr_debit} locale={locale} bold={bold} />
      <Angka value={totals.lr_credit} locale={locale} bold={bold} />
      <Angka value={totals.ner_debit} locale={locale} bold={bold} />
      <Angka value={totals.ner_credit} locale={locale} bold last />
    </tr>
  );
}

function Angka({
  value,
  locale,
  last,
  bold,
  blank,
}: {
  value: number;
  locale: string;
  last?: boolean;
  bold?: boolean;
  blank?: boolean;
}) {
  return (
    <td
      className={`py-4 ${last ? '' : 'pr-8'} text-right align-top tabular-nums ${
        bold ? 'font-medium text-ink' : ''
      }`}
    >
      {blank ? '' : money(value, locale)}
    </td>
  );
}

/** Postings shown at once. A month runs to well over a thousand, and a table that long is slow to render and
 *  impossible to read; the page size keeps both in hand without pulling in a virtualiser. */
const PER_PAGE = 100;

type Sisi = 'penerimaan' | 'pengeluaran';

function CashFlow({ year, month }: { year: number; month: number }) {
  const { t, locale } = useI18n();
  const [sisi, setSisi] = useState<Sisi>('penerimaan');
  const sisiId = useId();
  const state = useResource(['accounting', 'cash-flow', year, month], () =>
    getCashFlow(year, month),
  );

  if (state.isPending) return <LoadingState message={t('accounting.loading')} />;
  if (state.error || !state.data) {
    return <ErrorState title={t('accounting.cashFlow.title')} message={t('accounting.failed')} />;
  }

  const d = state.data;
  const baris = sisi === 'penerimaan' ? d.penerimaan : d.pengeluaran;

  return (
    <div className="flex flex-col gap-16 overflow-auto">
      {/*
        Every figure here is the accounting application's own. None of them is added up from the rows on screen:
        only a hundred of those are rendered at a time, so a total computed here would quietly be the total of
        one page.
      */}
      <dl className="type-body m-0 grid grid-cols-[1fr_auto] gap-x-16 gap-y-8">
        <dt className="m-0 text-ink-secondary">{t('accounting.cashFlow.opening')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.saldo_awal, locale)}</dd>
        <dt className="m-0 text-ink-secondary">{t('accounting.cashFlow.in')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.total.penerimaan, locale)}</dd>
        <dt className="m-0 text-ink-secondary">{t('accounting.cashFlow.out')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.total.pengeluaran, locale)}</dd>
        <dt className="m-0 text-ink-secondary">{t('accounting.cashFlow.net')}</dt>
        <dd className="m-0 text-right tabular-nums">{money(d.total.net, locale)}</dd>
        <dt className="m-0 font-medium text-ink">{t('accounting.cashFlow.closing')}</dt>
        <dd className="m-0 text-right font-medium tabular-nums">{money(d.saldo_akhir, locale)}</dd>
      </dl>

      {/*
        Transfers between the hospital's own accounts are not here, and someone reconciling a bank statement will
        look for them. Said once, on the screen, rather than left for them to work out.
      */}
      <p className="type-caption m-0 text-ink-muted">{t('accounting.cashFlow.transfersNote')}</p>

      <div className={`${formStyles.field} max-w-[280px]`}>
        <label htmlFor={sisiId}>{t('accounting.cashFlow.side')}</label>
        <select
          id={sisiId}
          className={formStyles.input}
          value={sisi}
          onChange={(e) => setSisi(e.target.value === 'pengeluaran' ? 'pengeluaran' : 'penerimaan')}
        >
          <option value="penerimaan">
            {`${t('accounting.cashFlow.in')} (${d.penerimaan.length})`}
          </option>
          <option value="pengeluaran">
            {`${t('accounting.cashFlow.out')} (${d.pengeluaran.length})`}
          </option>
        </select>
      </div>

      {/* Remounting on the side resets the page: switching lists and landing on page 7 of the other one is a
          small confusion that costs nothing to avoid. */}
      <DaftarJurnal key={sisi} rows={baris} locale={locale} />
    </div>
  );
}

function DaftarJurnal({ rows, locale }: { rows: JournalLine[]; locale: string }) {
  const { t } = useI18n();
  const [page, setPage] = useState(0);

  if (rows.length === 0) {
    return <p className="type-body m-0 text-ink-muted">{t('accounting.cashFlow.noLines')}</p>;
  }

  const pages = Math.ceil(rows.length / PER_PAGE);
  const current = Math.min(page, pages - 1);
  const from = current * PER_PAGE;
  const shown = rows.slice(from, from + PER_PAGE);

  return (
    <div className="flex flex-col gap-8">
      <table className="type-body w-full border-collapse">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="py-8 pr-8 font-medium">{t('accounting.col.date')}</th>
            <th className="py-8 pr-8 font-medium">{t('accounting.col.journal')}</th>
            <th className="py-8 pr-8 font-medium">{t('accounting.col.kind')}</th>
            <th className="py-8 pr-8 font-medium">{t('accounting.col.note')}</th>
            <th className="py-8 pr-8 text-right font-medium">{t('accounting.col.debit')}</th>
            <th className="py-8 text-right font-medium">{t('accounting.col.credit')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} className="border-b border-line">
              <td className="py-4 pr-8 align-top whitespace-nowrap tabular-nums">
                {row.tanggal ?? ''}
              </td>
              <td className="py-4 pr-8 align-top whitespace-nowrap text-ink-muted">
                {row.no_jurnal ?? ''}
              </td>
              <td className="py-4 pr-8 align-top text-ink-muted">{row.jenis ?? ''}</td>
              <td className="py-4 pr-8 align-top">
                {row.keterangan ?? ''}
                {/* The subsidiary code is what ties a posting to a payer or supplier ledger; it is often absent,
                    and shown beside the note rather than in a column of its own that would mostly be empty. */}
                {row.kode_pembantu && (
                  <span className="ml-8 text-ink-muted">{row.kode_pembantu}</span>
                )}
              </td>
              <td className="py-4 pr-8 text-right align-top tabular-nums">
                {money(row.debit, locale)}
              </td>
              <td className="py-4 text-right align-top tabular-nums">
                {money(row.kredit, locale)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {pages > 1 && (
        <div className="flex items-center justify-between gap-8">
          <span className="type-caption text-ink-muted">
            {t('accounting.paging.range', {
              from: String(from + 1),
              to: String(from + shown.length),
              total: String(rows.length),
            })}
          </span>
          <span className="flex gap-8">
            <button
              type="button"
              className={pagingButton}
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              {t('accounting.paging.previous')}
            </button>
            <button
              type="button"
              className={pagingButton}
              disabled={current >= pages - 1}
              onClick={() => setPage(current + 1)}
            >
              {t('accounting.paging.next')}
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

const pagingButton =
  'type-body cursor-pointer rounded-sm border border-line bg-transparent px-12 py-4 text-ink-secondary ' +
  'hover:bg-hover disabled:cursor-default disabled:text-ink-disabled disabled:hover:bg-transparent';

function Group({
  title,
  group,
  locale,
}: {
  title: string;
  group: AccountingGroup;
  locale: string;
}) {
  const { t } = useI18n();

  if (group.baris.length === 0) {
    return (
      <section>
        <h3 className="type-title-sm mt-0 mb-8">{title}</h3>
        <p className="type-body m-0 text-ink-muted">{t('accounting.empty')}</p>
      </section>
    );
  }

  return (
    <section>
      <h3 className="type-title-sm mt-0 mb-8">{title}</h3>
      <table className="type-body w-full border-collapse">
        <tbody>
          {group.baris.map((row: AccountingLine) => (
            <tr key={row.kode} className="border-b border-line">
              <td className="py-4 pr-8 align-top text-ink-muted tabular-nums">{row.kode}</td>
              {/* depth comes from the account tree; the indent is the only thing it is used for here. */}
              <td className="py-4 pr-8 align-top" style={{ paddingLeft: `${indent(row.depth)}px` }}>
                {row.nama}
              </td>
              <td className="py-4 text-right align-top tabular-nums">{money(row.nilai, locale)}</td>
            </tr>
          ))}
          <tr>
            <td />
            <td className="py-8 font-medium text-ink">{t('accounting.total')}</td>
            <td className="py-8 text-right font-medium tabular-nums">
              {money(group.total, locale)}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

/**
 * Rupiah, two decimals, grouped. Rounded only for display — the figure behind it is the accounting application's,
 * and 4725470309.579999 reaching here is a float artefact of JSON, not a cent that exists.
 */
