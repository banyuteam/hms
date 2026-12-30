import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { RegisterWindow, type RegisterKind } from './RegisterWindow';

// A fresh Response per call: a body can only be read once, and this window fetches again on every filter.
const ok = (body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

/** Receivables: one in arrears, one overpaid, one with no usable invoice date. Synthetic figures. */
const receivables = {
  jumlah: 3,
  halaman: 1,
  per_halaman: 25,
  total_nilai: 1150,
  total_dibayar: 350,
  total_sisa: 800,
  total_kelebihan_bayar: -50,
  cakupan: {
    rincian: [
      { code: '1.141', name: 'Piutang Contoh', saldo: 209, tercatat: 0, tercatat_baris: 0 },
    ],
    tercatat_luar: 2949,
    tercatat_luar_baris: 1198,
    buku_besar: 8705,
    bpjs: 6910,
    buku_tanpa_bpjs: 1795,
    daftar: 2949,
    selisih: 5756,
    sisa_selisih: -1154,
    periode: '2026-11',
  },
  baris: [
    {
      id: 1,
      nomor_faktur: 'INV-A',
      pihak: 'PT MENUNGGAK',
      penjamin: '-',
      jenis: 'RJ',
      akun: { id: 9, kode: '1.150', nama: 'Piutang Lain-Lain' },
      tanggal_faktur: '2026-01-31',
      jatuh_tempo: '2026-02-28',
      tanggal_bayar: null,
      nilai: 1000,
      dibayar: 200,
      sisa: 800,
      status: 'partial',
      status_persetujuan: 'draft',
      catatan: 'baris 41 LAP KEU 10 2026',
    },
    {
      id: 2,
      nomor_faktur: 'INV-B',
      pihak: 'PT KELEBIHAN',
      penjamin: null,
      jenis: 'RI',
      akun: { id: 9, kode: '1.150', nama: 'Piutang Lain-Lain' },
      tanggal_faktur: '2026-02-01',
      jatuh_tempo: null,
      tanggal_bayar: null,
      nilai: 100,
      dibayar: 150,
      sisa: -50,
      status: 'paid',
      status_persetujuan: 'draft',
      catatan: null,
    },
    {
      id: 3,
      nomor_faktur: 'INV-C',
      pihak: 'PT TANPA TANGGAL',
      penjamin: null,
      jenis: null,
      akun: null,
      tanggal_faktur: null,
      jatuh_tempo: null,
      tanggal_bayar: null,
      nilai: 50,
      dibayar: 0,
      sisa: 50,
      status: 'unpaid',
      status_persetujuan: 'draft',
      catatan: '6 ,13,19 febuari 2024',
    },
  ],
};

/** Payables: the same row shape, and a coverage block that answers a different question. */
const payables = {
  jumlah: 1,
  halaman: 1,
  per_halaman: 25,
  total_nilai: 500,
  total_dibayar: 0,
  total_sisa: 500,
  total_kelebihan_bayar: 0,
  cakupan: {
    rincian: [{ code: '2.110', name: 'Hutang Usaha', saldo: 4836 }],
    buku_besar: 4836,
    tercatat: 500,
    jumlah_baris: 1,
    kode_awal: '2.110',
    kode_akhir: '2.130',
    periode: '2026-11',
  },
  baris: [
    {
      id: 7,
      nomor_faktur: 'INV-H',
      pihak: 'PT PEMASOK',
      penjamin: null,
      jenis: null,
      akun: { id: 20, kode: '2.110', nama: 'Hutang Usaha' },
      tanggal_faktur: '2026-11-02',
      jatuh_tempo: null,
      tanggal_bayar: null,
      nilai: 500,
      dibayar: 0,
      sisa: 500,
      status: 'unpaid',
      status_persetujuan: 'draft',
      catatan: null,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockImplementation(ok(receivables));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resourceCache.clear();
});

function show(permissions: string[], kind: RegisterKind = 'receivable') {
  return render(
    <AppProviders
      initialLocale="en"
      initialAuth={{ user: { ...demoUser('employee'), permissions }, notice: null }}
    >
      <RegisterWindow kind={kind} />
    </AppProviders>,
  );
}

describe('RegisterWindow', () => {
  it('needs its own permission, and asks for nothing without it', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    // Every row names a debtor and what they owe, which no report permission implies.
    show(['accounting.neraca.read', 'accounting.aging.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not let the payables permission open the receivables register', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.hutang.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the coverage measurement above the rows, not after them', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.piutang.read']);

    // D76 is the reason this screen is safe to show: without it the rows claim the hospital's whole
    // receivables are "other receivables". Whoever reads a figure has to have passed the measurement first,
    // so the order is the assertion, not the mere presence of the block.
    const note = await screen.findByText(/not meant to be equal/);
    const table = screen.getAllByRole('table').at(-1)!;
    expect(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('folds the coverage away without folding the measurement away', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.piutang.read']);

    // Open to begin with, because D76 asks that the measurement be read before the totals. Foldable, because
    // on a register of 1.198 invoices the breakdown left two rows visible.
    const block = await screen.findByRole('group');
    expect(block).toHaveAttribute('open');

    // The headline sits in the summary, so shutting it hides the breakdown and not the number it is about.
    const summary = within(block).getByText(/Coverage against the ledger/);
    expect(summary.closest('summary')).toHaveTextContent('-1,154.00');
  });

  it('keeps arrears and overpayments apart instead of netting them', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.piutang.read']);

    // D78: 800 owed and 50 held on someone else's behalf are two facts. Their difference, 750, is a third
    // figure that states neither of them, and it must not be the only one on screen.
    //
    // Read off the labels rather than searching the page: 800.00 is also one row's outstanding figure, and a
    // test that finds the right number in the wrong place proves nothing about the totals.
    expect((await screen.findByText('Total outstanding')).nextElementSibling).toHaveTextContent(
      '800.00',
    );
    expect(screen.getByText('Overpaid').nextElementSibling).toHaveTextContent('-50.00');
    expect(screen.queryByText('750.00')).not.toBeInTheDocument();
  });

  it('says an invoice has no date rather than leaving the cell blank', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.piutang.read']);

    // D74: the age of these is not guessed. An empty cell reads as a rendering fault; the label is the fact.
    const row = within(await screen.findByRole('row', { name: /PT TANPA TANGGAL/ }));
    expect(row.getByText('undated')).toBeInTheDocument();
  });

  it('searches on submit, not on every keystroke', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.piutang.read']);
    await screen.findByRole('row', { name: /PT MENUNGGAK/ });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Each change is a LIKE across the whole register on the accounting server. Eight characters typed must
    // not be eight scans, seven of them thrown away.
    await userEvent.type(screen.getByLabelText('Search'), 'MENUNGGAK');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.type(screen.getByLabelText('Search'), '{Enter}');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1]![0])).toContain('q=MENUNGGAK');
  });

  it('shows the payable coverage, which asks a different question from the receivable one', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockImplementation(ok(payables));
    show(['accounting.hutang.read'], 'payable');

    // The two blocks are not interchangeable: this one says what the payable accounts hold, and naming the
    // account range is the whole of it. Matched on the label, because 2.110 is also an account code in the
    // rows below and finding it there would say nothing about the coverage block.
    expect(await screen.findByText('General ledger (2.110-2.130)')).toBeInTheDocument();
    expect(screen.queryByText(/not meant to be equal/)).not.toBeInTheDocument();
  });

  it('does not name the columns receivables have on the payables register', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockImplementation(ok(payables));
    show(['accounting.hutang.read'], 'payable');

    expect(await screen.findByRole('columnheader', { name: 'Creditor' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Payer' })).not.toBeInTheDocument();
  });
});
