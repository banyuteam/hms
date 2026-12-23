import { useEffect, useId, useState, type FormEvent } from 'react';
import { useBill } from '@/api/hooks';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { BillCharges } from '@/features/emr/components/BillCharges';
import { useResource } from '@/lib/resource';
import { rupiahFromSen, senFromDecimal } from './money';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getBillingFilters,
  getBillingList,
  type BillingGuard,
  type BillingNota,
} from './accountingApi';

/**
 * "Daftar Billing" window (`/billing-register`): the billing register from the accounting application, read
 * through hms_services. Read-only, and that application's own screen has no edit control either — it is a
 * mirror of Khanza's billing, and a mirror you can write on stops being a mirror.
 *
 * Not a tab in Keuangan. The eight reports there answer "what did the hospital earn this month"; every row
 * here names an encounter, which is a different kind of data with its own permission and a narrower audit
 * trail (ADR-SVC-014 Decision 13).
 *
 * Paged on the server, unlike every other accounting screen: 59 thousand notas do not fit in a response.
 */
export function BillingWindow() {
  const { t } = useI18n();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.billing);

  const [guard, setGuard] = useState<BillingGuard>('lolos');
  const [periode, setPeriode] = useState('');
  const [payer, setPayer] = useState('');
  const [page, setPage] = useState(1);

  // The search box is applied on submit, not per keystroke. Each change is a LIKE across 59 thousand rows on
  // the accounting server; typing eight characters would be eight scans to throw seven away.
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');

  const guardId = useId();
  const periodeId = useId();
  const payerId = useId();
  const searchId = useId();

  const live = isLiveApi() && allowed;

  const filters = useResource(['accounting', 'billing', 'pilihan'], () => getBillingFilters(), {
    enabled: live,
  });

  const query = {
    halaman: page,
    lolos: guard,
    periode: periode || undefined,
    kd_pj: payer || undefined,
    q: search || undefined,
  };
  const state = useResource(
    ['accounting', 'billing', guard, periode, payer, search, String(page)],
    () => getBillingList(query),
    { enabled: live, keepPrevious: true },
  );

  // Any change to the filters makes the current page number meaningless: page 7 of the old result is not
  // page 7 of the new one, and asking for it shows an empty table that looks like "no matches".
  useEffect(() => {
    setPage(1);
  }, [guard, periode, payer, search]);

  if (!isLiveApi()) {
    return <ErrorState title={t('billingReg.title')} message={t('accounting.liveOnly')} />;
  }
  if (!allowed) {
    return <ErrorState title={t('billingReg.title')} message={t('billingReg.forbidden')} />;
  }
  if (state.isPending && !state.data) return <LoadingState message={t('billingReg.loading')} />;
  if (state.error || !state.data) {
    return <ErrorState title={t('billingReg.title')} message={t('accounting.failed')} />;
  }

  const data = state.data;
  const pages = Math.max(1, Math.ceil(data.jumlah / data.per_halaman));
  const from = (data.halaman - 1) * data.per_halaman;

  return (
    <div className="flex h-full flex-col gap-16 overflow-auto p-16">
      <div className="flex flex-wrap items-end gap-16">
        <div className={`${formStyles.field} max-w-[220px]`}>
          <label htmlFor={guardId}>{t('billingReg.guard')}</label>
          <select
            id={guardId}
            className={formStyles.input}
            value={guard}
            onChange={(e) => setGuard(e.target.value as BillingGuard)}
          >
            <option value="lolos">{t('billingReg.guard.lolos')}</option>
            <option value="ditolak">{t('billingReg.guard.ditolak')}</option>
            <option value="semua">{t('billingReg.guard.semua')}</option>
          </select>
        </div>

        <div className={`${formStyles.field} max-w-[180px]`}>
          <label htmlFor={periodeId}>{t('accounting.period')}</label>
          <select
            id={periodeId}
            className={formStyles.input}
            value={periode}
            onChange={(e) => setPeriode(e.target.value)}
          >
            <option value="">{t('billingReg.allPeriods')}</option>
            {(filters.data?.periode ?? []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className={`${formStyles.field} max-w-[260px]`}>
          <label htmlFor={payerId}>{t('billingReg.col.payer')}</label>
          <select
            id={payerId}
            className={formStyles.input}
            value={payer}
            onChange={(e) => setPayer(e.target.value)}
          >
            <option value="">{t('billingReg.allPayers')}</option>
            {(filters.data?.penjamin ?? []).map((p) => (
              <option key={p.kode} value={p.kode}>
                {p.nama}
              </option>
            ))}
          </select>
        </div>

        <form
          className={`${formStyles.field} max-w-[260px]`}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setSearch(typed.trim());
          }}
        >
          <label htmlFor={searchId}>{t('billingReg.search')}</label>
          <input
            id={searchId}
            type="search"
            className={`${formStyles.input} px-12`}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={t('billingReg.searchHint')}
          />
        </form>
      </div>

      <p className="type-caption m-0 text-ink-muted">
        {t('billingReg.count', { total: String(data.jumlah) })}
        {' · '}
        {t('billingReg.totalTariff')}{' '}
        {/*
          Null whenever rejected notas are in the filter. A duplicate-printed nota carries its tariff twice
          because the source rows are genuinely doubled, so a total over an unguarded set overstates by an
          amount invisible everywhere else. A dash, never a number.
        */}
        <span className="tabular-nums text-ink">
          {data.total_tarif_sen === null ? (
            t('accounting.noAmount')
          ) : (
            <Sen value={data.total_tarif_sen} />
          )}
        </span>
        {data.total_tarif_sen === null && (
          <span className="ml-8">{t('billingReg.totalWithheld')}</span>
        )}
      </p>

      <p className="type-caption m-0 max-w-[80ch] text-ink-muted">{t('billingReg.tariffNote')}</p>

      <p className="type-caption m-0 max-w-[80ch] text-ink-muted">{t('billingReg.claimNote')}</p>

      <div className="overflow-auto">
        <table className="type-body w-full border-collapse">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-8 pr-8 font-medium">{t('accounting.col.date')}</th>
              <th className="py-8 pr-8 font-medium">{t('billingReg.col.encounter')}</th>
              <th className="py-8 pr-8 font-medium">{t('billingReg.col.nota')}</th>
              <th className="py-8 pr-8 font-medium">{t('billingReg.col.payer')}</th>
              <th className="py-8 pr-8 font-medium">{t('accounting.col.kind')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('billingReg.col.sep')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('billingReg.col.tariff')}</th>
              <th className="py-8 pr-8 text-right font-medium">{t('billingReg.col.claim')}</th>
              <th className="py-8 text-right font-medium">{t('billingReg.col.paid')}</th>
            </tr>
          </thead>
          <tbody>
            {data.baris.map((n) => (
              <Row key={n.id} nota={n} />
            ))}
          </tbody>
        </table>

        {data.baris.length === 0 && (
          <p className="type-body m-0 py-16 text-ink-muted">{t('billingReg.noMatch')}</p>
        )}
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-between gap-8">
          <span className="type-caption text-ink-muted">
            {t('accounting.paging.range', {
              from: String(from + 1),
              to: String(from + data.baris.length),
              total: String(data.jumlah),
            })}
          </span>
          <span className="flex gap-8">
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
          </span>
        </div>
      )}
    </div>
  );
}

function Row({ nota }: { nota: BillingNota }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  // The detail is a different permission from the register: this row shows what a visit was billed, the
  // detail shows what the patient was given. Someone who may read totals is not by that fact someone who
  // may read a drug list, so the control is not offered without it rather than opening on a refusal.
  const canDetail = usePermission('billing.read');

  return (
    <>
      <tr className="border-b border-line">
        <td className="py-4 pr-8 align-top whitespace-nowrap tabular-nums">
          {nota.tgl_nota ?? ''}
        </td>
        <td className="py-4 pr-8 align-top whitespace-nowrap tabular-nums">
          {canDetail ? (
            <button
              type="button"
              className={encounterButton}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              {nota.no_rawat}
            </button>
          ) : (
            nota.no_rawat
          )}
          {/*
          Findings are shown by name, not as a count: the name is what decides what to do about it. A nota
          printed twice has to be split; a subtotal that no longer matches means the detail changed after
          printing.
        */}
          {nota.temuan.length > 0 && (
            <span className="ml-8 text-ink-muted">
              {nota.temuan
                .map((kind) => (TEMUAN.has(kind) ? t(`billingReg.temuan.${kind}`) : kind))
                .join(', ')}
            </span>
          )}
        </td>
        <td className="py-4 pr-8 align-top whitespace-nowrap text-ink-muted">
          {nota.no_nota ?? ''}
        </td>
        <td className="py-4 pr-8 align-top">{nota.penjamin.nama ?? nota.penjamin.kode ?? ''}</td>
        <td className="py-4 pr-8 align-top text-ink-muted">{nota.jenis ?? ''}</td>
        <td className="py-4 pr-8 text-right align-top tabular-nums">{nota.sep_jumlah}</td>
        <td className="py-4 pr-8 text-right align-top tabular-nums">
          <Sen value={nota.tarif_sen} />
        </td>
        {/*
        Three states, and only two of them have ever been distinguishable from a number.

        A figure: claims have come back. A dash: NOT ONE has come back — 19,9% of 2026 BPJS notas, and a zero
        there would read as "BPJS paid nothing" on a claim that is still running. Empty: this payer does not
        claim at all, because the patient pays their own bill.

        Before `penjamin.bpjs` the last two printed the same dash, so the question the register is most
        useful for — which BPJS notas are still outstanding — could not be answered by looking at it.
      */}
        <td className="py-4 pr-8 text-right align-top tabular-nums">
          {!nota.penjamin.bpjs ? (
            ''
          ) : nota.klaim_sen === null ? (
            t('accounting.noAmount')
          ) : (
            <Sen value={nota.klaim_sen} />
          )}
        </td>
        <td className="py-4 text-right align-top tabular-nums">
          {!nota.penjamin.bpjs ? (
            ''
          ) : nota.bayar_sen === null ? (
            t('accounting.noAmount')
          ) : (
            <Sen value={nota.bayar_sen} />
          )}
        </td>
      </tr>
      {open && (
        <tr className="border-b border-line">
          <td colSpan={9} className="py-8">
            <Rincian nota={nota} />
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * The charge detail of one nota — read LIVE from Khanza through clinical, NOT from the nota this row came from.
 *
 * The two are different artefacts and the screen says so rather than hiding it. `billing_rows` in the accounting
 * application is a snapshot frozen at import, and it exists because Khanza's `billing` was proven to change after
 * the nota was printed: nota 2025/08/20/000164 had `administrasi RI` zeroed and `Ganti Balut / Verband Besar`
 * raised in quantity without its amount, two edits after printing in one nota. So the row's tariff and this
 * total CAN disagree, and a detail that quietly reported one under the heading of the other would be the exact
 * failure the snapshot was built to prevent.
 *
 * Both numbers are therefore printed side by side, and a difference is shown rather than reconciled. How often
 * it happens is not known yet; this is also how it starts being counted.
 */
function Rincian({ nota }: { nota: BillingNota }) {
  const { t, locale } = useI18n();
  const allowed = usePermission('billing.read');

  // BillCharges di bawah memanggil useBill lagi untuk no_rawat yang sama, dan itu BUKAN dua permintaan:
  // useResource berkunci pada emrKeys.bill(norawat), jadi yang kedua membaca cache yang sama. Jangan
  // "memperbaikinya" dengan mengoper bill lewat prop — BillCharges dipakai juga di tempat lain dan harus
  // tetap bisa berdiri sendiri.
  const bill = useBill(nota.no_rawat, isLiveApi() && allowed);

  const liveSen = bill.data ? senFromDecimal(bill.data.total) : null;
  const differs = liveSen !== null && liveSen !== nota.tarif_sen;

  return (
    <div className="flex flex-col gap-8">
      <p className="type-caption m-0 max-w-[80ch] text-ink-muted">
        {t('billingReg.detail.source')}
      </p>

      <p className="type-body m-0 flex flex-wrap gap-x-24 gap-y-4 tabular-nums">
        <span>
          {t('billingReg.detail.notaTariff')} <Sen value={nota.tarif_sen} />
        </span>
        {/*
          Kalau totalnya datang dalam bentuk yang tidak terbaca sebagai angka, senFromDecimal menolak
          menebaknya. Yang muncul keterangannya, bukan baris yang hilang begitu saja — baris yang lenyap
          terbaca sebagai rincian yang gagal dimuat, padahal yang terjadi perbandingannya yang tidak
          dilakukan.
        */}
        {liveSen !== null ? (
          <span>
            {t('billingReg.detail.liveTotal')} <Sen value={liveSen} />
          </span>
        ) : (
          bill.data && <span className="text-ink-muted">{t('billingReg.detail.unreadable')}</span>
        )}
      </p>

      {differs && (
        <p className="type-caption m-0 max-w-[80ch] font-semibold" role="note">
          {t('billingReg.detail.differs', {
            amount: rupiahFromSen(liveSen - nota.tarif_sen, locale),
          })}
        </p>
      )}

      <BillCharges norawat={nota.no_rawat} />
    </div>
  );
}

/** The finding kinds that have a translation. Anything else is shown as it arrived rather than as a missing key. */
const TEMUAN = new Set(['nota_tercetak_ganda', 'subtotal_tak_cocok', 'kenari_invarian']);

function Sen({ value }: { value: number }) {
  const { locale } = useI18n();
  return <>{rupiahFromSen(value, locale)}</>;
}

const encounterButton =
  'cursor-pointer border-0 bg-transparent p-0 text-left tabular-nums underline ' +
  'decoration-dotted underline-offset-4';

const pagingButton =
  'type-body cursor-pointer rounded-sm border border-line bg-transparent px-12 py-4 text-ink-secondary ' +
  'disabled:cursor-default disabled:opacity-40';
