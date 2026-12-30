import { useEffect, useId, useState, type FormEvent } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getPayables,
  getReceivables,
  type Payables,
  type Receivables,
  type TagihanRow,
  type TagihanStatus,
} from './accountingApi';
import { Coverage, PayableCoverage } from './Coverage';
import { rupiahFromDecimal as money } from './money';

export type RegisterKind = 'receivable' | 'payable';

/**
 * The receivables and payables registers (`/receivables`, `/payables`): one row per invoice, read-only, from
 * the accounting application through hms_services.
 *
 * One component serves both because the two tables are twins — the same columns but for the counterparty's
 * name, `penjamin` and `jenis`, which only receivables carry. They are two windows rather than one with a
 * toggle because that is how the finance side names them: Piutang and Hutang are separate modules on their
 * list, and a screen that answers to a name nobody uses is a screen nobody opens.
 *
 * Three things here are deliberate and should survive editing.
 *
 * The coverage block (D76) sits ABOVE the table, and it is the reason this screen is safe to show at all.
 * Every one of the 1.198 receivable rows points at 1.150 Piutang Lain-Lain while the real patient receivables
 * stand in 1.141-1.144, so the register comes to 3,4x its parent account. Without the comparison beside them,
 * these rows say the hospital's entire receivables are "other receivables" worth Rp 2,9 miliar. Both halves of
 * that are wrong and both look like facts.
 *
 * Arrears and overpayments are shown apart and never netted (D78). One party overpaying does not reduce
 * another party's arrears, and the net alone hides that money belonging to someone else is being held.
 *
 * An invoice with no usable date is labelled as having none, not given a blank cell and not guessed at (D74).
 * A blank reads as a rendering fault; the label is the fact.
 */
export function RegisterWindow({ kind }: { kind: RegisterKind }) {
  const { t, locale } = useI18n();
  const k = kind === 'receivable' ? 'piutang' : 'hutang';
  const allowed = usePermission(
    kind === 'receivable' ? ACCOUNTING_PERMISSIONS.piutang : ACCOUNTING_PERMISSIONS.hutang,
  );

  const [status, setStatus] = useState<TagihanStatus | ''>('');
  const [page, setPage] = useState(1);

  // Applied on submit, not per keystroke: each change is a LIKE across the whole register on the accounting
  // server, and typing eight characters would be eight scans to throw seven away.
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');

  const statusId = useId();
  const searchId = useId();
  const live = isLiveApi() && allowed;

  // Annotated rather than inferred: a bare ternary takes the type of its first branch, and the two payloads
  // differ in `cakupan`, so the compiler would quietly treat a payable answer as a receivable one.
  const load = (): Promise<Receivables | Payables> =>
    kind === 'receivable'
      ? getReceivables({ halaman: page, status, q: search })
      : getPayables({ halaman: page, status, q: search });

  const state = useResource(['accounting', k, status, search, String(page)], load, {
    enabled: live,
    keepPrevious: true,
  });

  // Any change to the filters makes the current page number meaningless: page 7 of the old result is not
  // page 7 of the new one, and asking for it shows an empty table that looks like "no matches".
  useEffect(() => {
    setPage(1);
  }, [status, search]);

  if (!isLiveApi())
    return <ErrorState title={t(`${k}.title`)} message={t('accounting.liveOnly')} />;
  if (!allowed) return <ErrorState title={t(`${k}.title`)} message={t(`${k}.forbidden`)} />;

  const data = state.data;
  const rp = (v: number) => money(v, locale);
  const pages = data ? Math.max(1, Math.ceil(data.jumlah / data.per_halaman)) : 1;

  return (
    <div className="flex h-full flex-col gap-12 overflow-auto p-16">
      <div className="flex flex-wrap items-end gap-16">
        <div className={`${formStyles.field} max-w-[220px]`}>
          <label htmlFor={statusId}>{t('register.status')}</label>
          <select
            id={statusId}
            className={formStyles.input}
            value={status}
            onChange={(e) => setStatus(e.target.value as TagihanStatus | '')}
          >
            <option value="">{t('register.status.all')}</option>
            <option value="unpaid">{t('register.status.unpaid')}</option>
            <option value="partial">{t('register.status.partial')}</option>
            <option value="paid">{t('register.status.paid')}</option>
          </select>
        </div>
        <form
          className={`${formStyles.field} max-w-[280px]`}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setSearch(typed.trim());
          }}
        >
          <label htmlFor={searchId}>{t('register.search')}</label>
          <input
            id={searchId}
            type="search"
            className={`${formStyles.input} px-12`}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={t(`${k}.searchHint`)}
          />
        </form>
      </div>

      {state.isPending && !data && <LoadingState message={t('accounting.loading')} />}
      {!state.isPending && (state.error || !data) && (
        <ErrorState title={t(`${k}.title`)} message={t('accounting.failed')} />
      )}

      {data && (
        <>
          {isReceivables(data) && data.cakupan && <Coverage c={data.cakupan} rp={rp} />}
          {isPayables(data) && data.cakupan && <PayableCoverage c={data.cakupan} rp={rp} />}

          <Totals data={data} rp={rp} />

          <div className="min-h-[240px] flex-1 overflow-auto">
            <table className="type-body w-full border-collapse">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-8 pr-8 font-medium">{t('register.col.invoice')}</th>
                  <th className="py-8 pr-8 font-medium">{t(`${k}.col.party`)}</th>
                  {kind === 'receivable' && (
                    <>
                      <th className="py-8 pr-8 font-medium">{t('register.col.payer')}</th>
                      <th className="py-8 pr-8 font-medium">{t('register.col.kind')}</th>
                    </>
                  )}
                  <th className="py-8 pr-8 font-medium">{t('register.col.account')}</th>
                  <th className="py-8 pr-8 font-medium">{t('register.col.date')}</th>
                  <th className="py-8 pr-8 text-right font-medium">{t('register.col.amount')}</th>
                  <th className="py-8 pr-8 text-right font-medium">{t('register.col.paid')}</th>
                  <th className="py-8 pr-8 text-right font-medium">
                    {t('register.col.outstanding')}
                  </th>
                  <th className="py-8 font-medium">{t('register.col.state')}</th>
                </tr>
              </thead>
              <tbody>
                {data.baris.map((r) => (
                  <Row key={r.id} r={r} kind={kind} rp={rp} />
                ))}
              </tbody>
            </table>

            {data.baris.length === 0 && (
              <p className="type-body m-0 py-16 text-ink-muted">{t('register.noRows')}</p>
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

/*
 * The two payloads differ in exactly one field, `cakupan`, whose shape is not the same — the receivable block
 * explains why two figures differ, the payable one says what the accounts hold. These narrow the union on that
 * field rather than on the `kind` prop, so the compiler, not a convention, decides which block may be rendered.
 */
function isReceivables(d: Receivables | Payables): d is Receivables {
  return d.cakupan === null || 'sisa_selisih' in d.cakupan;
}
function isPayables(d: Receivables | Payables): d is Payables {
  return d.cakupan !== null && 'kode_awal' in d.cakupan;
}

/** Totals for the whole filtered set, not the page. Arrears and overpayments apart, never netted (D78). */
function Totals({ data, rp }: { data: Receivables | Payables; rp: (v: number) => string }) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-8">
      {/* Side by side rather than stacked: four figures cost four lines of a window the rows need. */}
      <dl className="m-0 flex flex-wrap gap-x-32 gap-y-8">
        <Stat label={t('register.total.amount')} value={rp(data.total_nilai)} />
        <Stat label={t('register.total.paid')} value={rp(data.total_dibayar)} />
        <Stat label={t('register.total.outstanding')} value={rp(data.total_sisa)} />
        {data.total_kelebihan_bayar !== 0 && (
          <Stat label={t('register.total.overpaid')} value={rp(data.total_kelebihan_bayar)} />
        )}
      </dl>
      {data.total_kelebihan_bayar !== 0 && (
        <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{t('register.total.note')}</p>
      )}
    </section>
  );
}

/** One figure, label above value. The dt/dd pairing is what lets a reader — and a test — tie the two. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="type-caption m-0 text-ink-muted">{label}</dt>
      <dd className="type-body m-0 tabular-nums">{value}</dd>
    </div>
  );
}

function Row({ r, kind, rp }: { r: TagihanRow; kind: RegisterKind; rp: (v: number) => string }) {
  const { t } = useI18n();
  return (
    <tr className="border-b border-line">
      <td className="py-4 pr-8 align-top tabular-nums">{r.nomor_faktur}</td>
      <td className="py-4 pr-8 align-top">{r.pihak}</td>
      {kind === 'receivable' && (
        <>
          <td className="py-4 pr-8 align-top text-ink-muted">{r.penjamin ?? ''}</td>
          <td className="py-4 pr-8 align-top text-ink-muted">{r.jenis ?? ''}</td>
        </>
      )}
      <td className="py-4 pr-8 align-top text-ink-muted">
        {r.akun ? (
          <>
            <span className="tabular-nums">{r.akun.kode}</span> {r.akun.nama}
          </>
        ) : (
          t('register.noAccount')
        )}
      </td>
      {/* D74: an invoice with no usable date is said to have none. A blank cell reads as a rendering fault. */}
      <td className="py-4 pr-8 align-top tabular-nums">
        {r.tanggal_faktur ?? <span className="text-ink-muted">{t('register.undated')}</span>}
      </td>
      <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(r.nilai)}</td>
      <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(r.dibayar)}</td>
      <td className="py-4 pr-8 text-right align-top tabular-nums">{rp(r.sisa)}</td>
      <td className="py-4 align-top">{t(`register.state.${r.status}`)}</td>
    </tr>
  );
}

const pagingButton =
  'rounded border border-line px-12 py-4 type-body disabled:opacity-40 disabled:cursor-not-allowed';
