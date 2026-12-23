import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { BandingBillingWindow } from './BandingBillingWindow';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/**
 * One ordinary month, one month with tariff and no revenue, one month whose claims have not come back, and
 * one revenue account with no counterpart in billing — the four shapes that are wrong if printed as zero.
 */
const body = {
  tahun: 2026,
  tahun_tersedia: [2026, 2025],
  catatan: 'Selisih tarif terhadap pendapatan BUKAN kekurangan bayar.',
  rasio_acuan: 1.3616,
  rasio_acuan_periode: 'Jan–Nov 2026',
  ringkas: {
    tarif_semua_sen: 6582759810136,
    pendapatan_semua_sen: 4834601593639,
    tarif_bpjs_sen: 5474646256490,
    pendapatan_bpjs_sen: 3624280992100,
    tarif_lain_sen: 1108113553646,
    pendapatan_lain_sen: 1210320601539,
    lain_dari_pengurangan: true,
    median_rasio_bpjs: 1.5211,
  },
  semua: [
    {
      periode: '2026-01',
      tahun: 2026,
      bulan: 1,
      nota: 5204,
      tarif_sen: 583851239852,
      pendapatan_sen: 438032997866,
      selisih_tarif_pendapatan_sen: 145818241986,
      rasio: 1.3329,
    },
    {
      periode: '2026-03',
      tahun: 2026,
      bulan: 3,
      nota: 12,
      tarif_sen: 5000000,
      pendapatan_sen: 0,
      selisih_tarif_pendapatan_sen: 5000000,
      rasio: null,
    },
  ],
  bpjs: [
    {
      periode: '2026-11',
      tahun: 2026,
      bulan: 11,
      nota: 4609,
      tarif_sen: 544871702750,
      pendapatan_sen: 334075569900,
      selisih_tarif_pendapatan_sen: 210796132850,
      rasio: 1.631,
    },
  ],
  klaim: [
    {
      periode: '2026-11',
      klaim_sen: null,
      bayar_sen: null,
      kembali: 0,
      nota: 4203,
      nota_kembali: 0,
      belum: 4203,
    },
  ],
  per_akun: {
    baris: [
      {
        kode: '4.100',
        nama: 'Rawat Inap Pasien Umum',
        tarif_sen: 191629060600,
        pendapatan_sen: 314099318462,
        selisih_tarif_pendapatan_sen: -122470257862,
        rasio: 0.6101,
        terpetakan: true,
      },
      {
        kode: '4.500',
        nama: 'Penjualan Obat Umum',
        tarif_sen: 0,
        pendapatan_sen: 25660155930,
        selisih_tarif_pendapatan_sen: null,
        rasio: null,
        terpetakan: false,
      },
    ],
    belum_terpetakan_sen: 0,
    belum_terpetakan: [],
    tanpa_status_sen: 0,
    tarif_pengurangan_sen: 1108113553646,
    tarif_penjumlahan_sen: 1108113553646,
    cocok: true,
  },
  ditolak: {
    nota: 116,
    tarif_sen: 145260667120,
    per_jenis: [
      { jenis: 'nota_tercetak_ganda', nota: 111, tarif_sen: 138450667200 },
      { jenis: 'subtotal_tak_cocok', nota: 5, tarif_sen: 6809999920 },
    ],
  },
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(ok(body));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resourceCache.clear();
});

function show(permissions: string[]) {
  return render(
    <AppProviders
      initialLocale="en"
      initialAuth={{ user: { ...demoUser('employee'), permissions }, notice: null }}
    >
      <BandingBillingWindow />
    </AppProviders>,
  );
}

describe('BandingBillingWindow', () => {
  it('needs its own permission; a report permission does not open it', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');

    // This resource puts two different sources side by side and its difference is the easiest figure in the
    // module to misread, so it is not implied by the balance sheet.
    show(['accounting.neraca.read', 'accounting.billing.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prints the explanation above the figures, not after them', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.banding_billing.read']);

    const note = await screen.findByText(/not supposed to be 1\.0/);
    expect(note).toBeInTheDocument();
    expect(note.textContent).toMatch(/not a shortfall, not a receivable, and not money lost/);

    // Someone who meets the difference before the explanation has already drawn the wrong conclusion, so
    // the order on the page is part of the behaviour.
    const difference = screen.getByText('Tariff − revenue');
    expect(
      note.compareDocumentPosition(difference) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows a dash wherever a zero would lie', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.banding_billing.read']);

    await screen.findByText('2026-01');

    // A month with tariff and no revenue: a division that cannot be done, not a ratio of zero.
    const maret = screen.getByText('2026-03').closest('tr');
    expect(
      within(maret as HTMLElement)
        .getAllByRole('cell')
        .at(-1),
    ).toHaveTextContent('—');

    // Not one claim back that month — not zero paid.
    const november = screen.getByText('2026-11').closest('tr');
    const claimCell = within(november as HTMLElement).getAllByRole('cell')[4];
    expect(claimCell).toHaveTextContent('—');

    // An account whose revenue never passed through billing at all. Marked, and its difference is a dash:
    // nothing was measured, so nothing fell short.
    const obat = screen.getByText(/Penjualan Obat Umum/).closest('tr');
    expect(obat).toHaveTextContent('(no counterpart in billing)');
    const obatCells = within(obat as HTMLElement).getAllByRole('cell');
    expect(obatCells.at(-1)).toHaveTextContent('—');
    expect(obatCells.at(-2)).toHaveTextContent('—');
  });

  it('shows the rejected notas broken down by reason, never the total alone', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.banding_billing.read']);

    await screen.findByText(/116 notas/);

    // On a duplicate-printed nota the source rows are genuinely doubled, so the stored tariff is already
    // inflated. The total without its breakdown overstates what is missing by about twice.
    expect(screen.getByText(/printed twice/)).toBeInTheDocument();
    expect(screen.getByText(/subtotal mismatch/)).toBeInTheDocument();
  });

  it('says where the reference ratio came from, beside it', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.banding_billing.read']);

    // Untuk 2026 acuannya diukur dari data yang sedang dilihat, jadi ia selalu cocok dengan dirinya
    // sendiri. Tanpa periodenya, kartu itu terbaca sebagai pembanding luar yang kebetulan pas.
    expect(await screen.findByText(/measured over Jan–Nov 2026/)).toBeInTheDocument();
  });

  it('asks for the year chosen and offers the years the ledger has', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.banding_billing.read']);

    await screen.findByText('2026-01');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('tahun=');

    const picker = screen.getByLabelText('Year');
    expect(
      within(picker)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['2026', '2025']);
  });
});
