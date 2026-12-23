import { useId, useState } from 'react';
import { isLiveApi } from '@/api/liveApi';
import { formStyles } from '@/components/formStyles';
import { ErrorState, LoadingState } from '@/components/QueryState';
import { useResource } from '@/lib/resource';
import { useI18n } from '@/locales/I18nProvider';
import { usePermission } from '@/state/auth';
import {
  ACCOUNTING_PERMISSIONS,
  getBandingBilling,
  type BandingAccount,
  type BandingClaim,
  type BandingMonth,
} from './accountingApi';
import { rupiahFromSen } from './money';

/**
 * "Banding Billing" window (`/banding-billing`): the hospital's tariff beside the revenue the ledger
 * recognises, for a whole year.
 *
 * A year, not a month, and that is the report itself: what it looks for is whether the ratio is STABLE from
 * month to month. A single month cannot answer that — 1,46 means nothing until the other eleven are known.
 *
 * THE EXPLANATION IS NOT DECORATION. The year's difference sits around Rp 17 miliar, and a reader without
 * the context takes it for money lost. It is not: tariff is the hospital's price, revenue is what the ledger
 * recognises, and for BPJS patients that is the INA-CBG package value, lower by design. The note below sits
 * above the figures deliberately and must stay there (ADR-SVC-014 Decision 14).
 */
export function BandingBillingWindow() {
  const { t, locale } = useI18n();
  const allowed = usePermission(ACCOUNTING_PERMISSIONS.banding);
  const [tahun, setTahun] = useState(() => new Date().getFullYear());
  const yearId = useId();

  const live = isLiveApi() && allowed;
  const state = useResource(
    ['accounting', 'banding', String(tahun)],
    () => getBandingBilling(tahun),
    {
      enabled: live,
      keepPrevious: true,
    },
  );

  if (!isLiveApi()) {
    return <ErrorState title={t('banding.title')} message={t('accounting.liveOnly')} />;
  }
  if (!allowed) {
    return <ErrorState title={t('banding.title')} message={t('banding.forbidden')} />;
  }
  if (state.isPending && !state.data) return <LoadingState message={t('banding.loading')} />;
  if (state.error || !state.data) {
    return <ErrorState title={t('banding.title')} message={t('accounting.failed')} />;
  }

  const d = state.data;
  const r = d.ringkas;
  const selisih = r.tarif_semua_sen - r.pendapatan_semua_sen;
  const rasio = r.pendapatan_semua_sen === 0 ? null : r.tarif_semua_sen / r.pendapatan_semua_sen;

  // The years the accounting application actually has periods for. Falls back to the year on screen so the
  // picker is never empty while the first response is still in flight.
  const tahunPilihan = d.tahun_tersedia.length > 0 ? d.tahun_tersedia : [tahun];

  return (
    <div className="flex h-full flex-col gap-16 overflow-auto p-16">
      {/*
        Above the figures, never below them. Someone who scrolls to the difference first and finds the
        explanation afterwards has already drawn the wrong conclusion.
      */}
      <p className="type-body m-0 max-w-[90ch] rounded-sm border border-line p-12 text-ink-secondary">
        {t('banding.note')}
      </p>

      <div className={`${formStyles.field} max-w-[180px]`}>
        <label htmlFor={yearId}>{t('banding.year')}</label>
        <select
          id={yearId}
          className={formStyles.input}
          value={tahun}
          onChange={(e) => setTahun(Number(e.target.value))}
        >
          {tahunPilihan.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap gap-16">
        <Card
          label={t('banding.card.tariff')}
          value={<Sen value={r.tarif_semua_sen} />}
          note={t('banding.card.tariffNote')}
        />
        <Card
          label={t('banding.card.revenue')}
          value={<Sen value={r.pendapatan_semua_sen} />}
          note={t('banding.card.revenueNote')}
        />
        <Card
          label={t('banding.card.difference')}
          value={<Sen value={selisih} />}
          note={t('banding.card.differenceNote')}
        />
        <Card
          label={t('banding.card.ratio')}
          value={<>{rasio === null ? t('accounting.noAmount') : ratio(rasio, locale)}</>}
          /*
            Acuannya selalu disertai periodenya. Untuk 2026 ia diukur dari data yang sedang dilihat, jadi
            kartunya cocok dengan dirinya sendiri dan tidak memberi tahu apa pun — pembacanya harus tahu itu,
            bukan menyimpulkan rasionya sedang wajar. Periodenya datang dari API, bukan ditulis di sini:
            kalau acuannya diperbarui, teks yang ditanam di layar akan berbohong diam-diam.
          */
          note={t('banding.card.ratioNote', {
            reference: ratio(d.rasio_acuan, locale),
            period: d.rasio_acuan_periode,
            median:
              r.median_rasio_bpjs === null
                ? t('accounting.noAmount')
                : ratio(r.median_rasio_bpjs, locale),
          })}
        />
      </div>

      <Section title={t('banding.all')} note={t('banding.allNote')}>
        <MonthTable rows={d.semua} />
      </Section>

      <Section title={t('banding.bpjs')} note={t('banding.bpjsNote')}>
        <MonthTable rows={d.bpjs} claims={d.klaim} />
      </Section>

      <Section
        title={t('banding.byAccount')}
        note={
          // Two roads to the same number. When they disagree the figures are not wrong — the mapping simply
          // does not reach everything yet, so the total cannot be asked where it came from.
          d.per_akun.cocok ? t('banding.byAccountNote') : t('banding.byAccountMismatch')
        }
      >
        <AccountTable rows={d.per_akun.baris} />
      </Section>

      <Section title={t('banding.rejected')} note={t('banding.rejectedNote')}>
        <p className="type-body m-0">
          {t('banding.rejectedCount', { nota: String(d.ditolak.nota) })}{' '}
          <span className="tabular-nums">
            <Sen value={d.ditolak.tarif_sen} />
          </span>
        </p>
        <ul className="type-body m-0 mt-8 list-none p-0 text-ink-secondary">
          {d.ditolak.per_jenis.map((j) => (
            <li key={j.jenis} className="py-2">
              {TEMUAN.has(j.jenis) ? t(`billingReg.temuan.${j.jenis}`) : j.jenis} — {j.nota}{' '}
              <span className="tabular-nums">
                <Sen value={j.tarif_sen} />
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function Card({ label, value, note }: { label: string; value: React.ReactNode; note: string }) {
  return (
    <div className="min-w-[220px] flex-1 rounded-sm border border-line p-12">
      <p className="type-caption m-0 text-ink-muted">{label}</p>
      <p className="type-data-lg m-0 mt-4 tabular-nums">{value}</p>
      <p className="type-caption m-0 mt-4 text-ink-muted">{note}</p>
    </div>
  );
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-8">
      <h3 className="type-title-md m-0">{title}</h3>
      <p className="type-caption m-0 max-w-[90ch] text-ink-muted">{note}</p>
      {children}
    </section>
  );
}

/** The monthly table, with the BPJS claim columns when claims are given. */
function MonthTable({ rows, claims }: { rows: BandingMonth[]; claims?: BandingClaim[] }) {
  const { t, locale } = useI18n();
  const byPeriod = new Map((claims ?? []).map((c) => [c.periode, c]));

  if (rows.length === 0) {
    return <p className="type-body m-0 text-ink-muted">{t('banding.empty')}</p>;
  }

  return (
    <table className="type-body w-full border-collapse">
      <thead>
        <tr className="border-b border-line text-left">
          <th className="py-8 pr-8 font-medium">{t('accounting.period')}</th>
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.notas')}</th>
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.tariff')}</th>
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.revenue')}</th>
          {claims && (
            <th className="py-8 pr-8 text-right font-medium">{t('billingReg.col.claim')}</th>
          )}
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.difference')}</th>
          <th className="py-8 text-right font-medium">{t('banding.col.ratio')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((m) => {
          const c = byPeriod.get(m.periode);
          return (
            <tr key={m.periode} className="border-b border-line">
              <td className="py-4 pr-8 whitespace-nowrap tabular-nums">{m.periode}</td>
              <td className="py-4 pr-8 text-right tabular-nums">{m.nota}</td>
              <td className="py-4 pr-8 text-right tabular-nums">
                <Sen value={m.tarif_sen} />
              </td>
              <td className="py-4 pr-8 text-right tabular-nums">
                <Sen value={m.pendapatan_sen} />
              </td>
              {claims && (
                // Null means not one claim has come back that month — not zero paid. November 2026 shows it
                // plainly: 4.203 notas, 22 returned.
                <td className="py-4 pr-8 text-right tabular-nums">
                  {!c || c.klaim_sen === null ? (
                    t('accounting.noAmount')
                  ) : (
                    <Sen value={c.klaim_sen} />
                  )}
                </td>
              )}
              <td className="py-4 pr-8 text-right tabular-nums">
                <Sen value={m.selisih_tarif_pendapatan_sen} />
              </td>
              {/*
                Null when revenue was zero: a division that cannot be done, not a ratio of zero. Months empty
                on both sides never arrive at all, so a dash here means tariff without revenue — a finding.
              */}
              <td className="py-4 text-right tabular-nums">
                {m.rasio === null ? t('accounting.noAmount') : ratio(m.rasio, locale)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function AccountTable({ rows }: { rows: BandingAccount[] }) {
  const { t, locale } = useI18n();

  if (rows.length === 0) {
    return <p className="type-body m-0 text-ink-muted">{t('banding.empty')}</p>;
  }

  return (
    <table className="type-body w-full border-collapse">
      <thead>
        <tr className="border-b border-line text-left">
          <th className="py-8 pr-8 font-medium">{t('accounting.col.code')}</th>
          <th className="py-8 pr-8 font-medium">{t('accounting.col.name')}</th>
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.tariff')}</th>
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.revenue')}</th>
          <th className="py-8 pr-8 text-right font-medium">{t('banding.col.difference')}</th>
          <th className="py-8 text-right font-medium">{t('banding.col.ratio')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.kode} className="border-b border-line">
            <td className="py-4 pr-8 whitespace-nowrap tabular-nums">{a.kode}</td>
            <td className="py-4 pr-8">
              {a.nama}
              {/*
                No counterpart in billing at all: the revenue came from a transaction that never produced a
                nota — medicine bought without becoming a patient, a sample sent by another hospital. Marked
                rather than left to look like a shortfall, and its difference and ratio are dashes, not zeroes.
              */}
              {!a.terpetakan && (
                <span className="ml-8 text-ink-muted">{t('banding.unmatched')}</span>
              )}
            </td>
            <td className="py-4 pr-8 text-right tabular-nums">
              <Sen value={a.tarif_sen} />
            </td>
            <td className="py-4 pr-8 text-right tabular-nums">
              <Sen value={a.pendapatan_sen} />
            </td>
            <td className="py-4 pr-8 text-right tabular-nums">
              {a.selisih_tarif_pendapatan_sen === null ? (
                t('accounting.noAmount')
              ) : (
                <Sen value={a.selisih_tarif_pendapatan_sen} />
              )}
            </td>
            <td className="py-4 text-right tabular-nums">
              {a.rasio === null ? t('accounting.noAmount') : ratio(a.rasio, locale)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Finding kinds that have a translation; anything else is shown as it arrived. */
const TEMUAN = new Set(['nota_tercetak_ganda', 'subtotal_tak_cocok', 'kenari_invarian']);

function Sen({ value }: { value: number }) {
  const { locale } = useI18n();
  return <>{rupiahFromSen(value, locale)}</>;
}

/**
 * Four decimals, as the accounting application prints them — the fourth is where a drifting month shows.
 *
 * Through Intl rather than a string replace: the decimal mark is the locale's, not a comma glued on.
 */
function ratio(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'id-ID', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(value);
}
