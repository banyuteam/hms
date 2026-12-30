import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { AgingWindow } from './AgingWindow';

// A fresh Response per call: a body can only be read once, and this window fetches again when the kind changes.
const ok = (body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

const buckets = {
  current: { label: 'Current (0-30 hari)', min: 0, max: 30 },
  b31_60: { label: '31-60 hari', min: 31, max: 60 },
  b61_90: { label: '61-90 hari', min: 61, max: 90 },
  b91_180: { label: '91-180 hari', min: 91, max: 180 },
  over180: { label: '> 180 hari', min: 181, max: 99999 },
  // D74: no bounds at all, which is exactly what must not be rendered as a range.
  tanpa_tanggal: { label: 'TANPA TANGGAL', min: null, max: null },
};

const zero = { current: 0, b31_60: 0, b61_90: 0, b91_180: 0, over180: 0, tanpa_tanggal: 0 };

/** Receivable: one aged debtor and one that cannot be aged at all. Synthetic figures. */
const receivable = {
  type: 'receivable',
  rows: [
    { ...zero, name: 'PT SATU', penjamin: 'BPJS KESEHATAN', b91_180: 300, total: 300 },
    { ...zero, name: 'PT DUA', penjamin: '-', tanpa_tanggal: 125, total: 125 },
  ],
  // No name and no payer: that is what the accounting application sends for the foot of the table.
  grand_total: { ...zero, b91_180: 300, tanpa_tanggal: 125, total: 425 },
  buckets,
  as_of_date: '30 September 2026',
  cakupan: {
    rincian: [
      { code: '1.141', name: 'Piutang Contoh', saldo: 1700, tercatat: 1600, tercatat_baris: 42 },
    ],
    tercatat_luar: 125,
    tercatat_luar_baris: 3,
    buku_besar: 1700,
    bpjs: 1200,
    buku_tanpa_bpjs: 500,
    daftar: 441,
    selisih: 1259,
    sisa_selisih: -59,
    periode: '2026-09',
  },
  cakupan_hutang: null,
  kelebihan_bayar: [
    { debtor_name: 'PT TIGA', invoice_date: '03/11/2026', kelebihan: -25 },
    { debtor_name: 'PT EMPAT', invoice_date: null, kelebihan: -1 },
  ],
};

/** Payable: everything undated, because that source records no invoice dates at all. */
const payable = {
  type: 'payable',
  rows: [{ ...zero, name: 'CV LIMA', penjamin: null, tanpa_tanggal: 900, total: 900 }],
  grand_total: { ...zero, tanpa_tanggal: 900, total: 900 },
  buckets,
  as_of_date: '30 September 2026',
  cakupan: null,
  cakupan_hutang: {
    rincian: [{ code: '2.110', name: 'Hutang Usaha', saldo: 900 }],
    buku_besar: 900,
    tercatat: 900,
    jumlah_baris: 7,
    kode_awal: '2.110',
    kode_akhir: '2.130',
    periode: '2026-09',
  },
  kelebihan_bayar: [],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockImplementation(ok(receivable));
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
      <AgingWindow />
    </AppProviders>,
  );
}

describe('AgingWindow', () => {
  it('needs its own permission, and asks for nothing without it', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    // Ageing names counterparties and what each of them owes, which no other accounting permission implies.
    show(['accounting.neraca.read', 'accounting.billing.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the undated column even when the band is empty', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);

    // A band that vanishes when empty cannot be noticed when it fills: the header is always there.
    expect(await screen.findByRole('columnheader', { name: 'TANPA TANGGAL' })).toBeInTheDocument();

    // And what cannot be aged keeps its figure in that band instead of being folded into an age. Asserted by
    // cell position: name, payer, then the six bands, then the total.
    const cells = within(screen.getByRole('row', { name: /PT DUA/ })).getAllByRole('cell');
    expect(cells[7]).toHaveTextContent('125.00');
    expect(cells[2]).toHaveTextContent('0.00');
    expect(cells[6]).toHaveTextContent('0.00');
  });

  it('shows the coverage measurement above the figures, not after them', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);
    const note = await screen.findByText(/not meant to be equal/);
    const table = screen.getAllByRole('table')[0]!;

    // D76: whoever reads the total has to have passed the measurement first. Order is the whole point, so
    // it is asserted on the document rather than left to the reading order of the source.
    expect(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says the remaining difference is unexplained rather than printing it bare', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);
    // The wording that goes with it is asserted by the D76 test below; here only that the figure itself is
    // printed rather than rounded away or hidden behind a word.
    //
    // Twice, and both on purpose: once beside its label, once in the summary line so that folding the block
    // away hides the breakdown and not the measurement.
    expect(await screen.findAllByText(/-59\.00/)).toHaveLength(2);
  });

  it('lists overpayments, which the ageing itself leaves out', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);
    const row = await screen.findByRole('row', { name: /PT EMPAT/ });
    // No invoice date is said in words, never as an empty cell that reads as "nothing owed".
    expect(within(row).getByText('no date')).toBeInTheDocument();
  });

  it('shows arrears, overpayments and the net as three figures, never one (D78)', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);

    // The bands hold only what is still owed, so the foot of the table is the arrears alone. A reader who
    // takes that for the whole picture never learns that money belonging to someone else is being held.
    // Scoped to the block: the arrears figure is deliberately the same number as the table's foot, so an
    // unscoped query would match twice and prove nothing about this block.
    await screen.findByRole('heading', { name: 'Overpayments' });
    const block = screen.getByRole('heading', { name: 'Overpayments' }).closest('section')!;
    expect(within(block).getByText('Arrears')).toBeInTheDocument();
    expect(within(block).getByText('425.00')).toBeInTheDocument();
    expect(within(block).getByText('Overpaid')).toBeInTheDocument();
    expect(within(block).getByText('-26.00')).toBeInTheDocument();
    expect(within(block).getByText('Net')).toBeInTheDocument();
    expect(within(block).getByText('399.00')).toBeInTheDocument();
  });

  it('names each receivable account in the coverage block, not only their sum (D76)', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);

    // A single total cannot say which account the difference sits in, and that is the first question asked
    // of it.
    const row = await screen.findByRole('row', { name: /Piutang Contoh/ });
    expect(within(row).getByText('1.141')).toBeInTheDocument();
    expect(within(row).getByText('1,700.00')).toBeInTheDocument();
    expect(within(row).getByText('42')).toBeInTheDocument();
  });

  it('says plainly that coverage cannot explain a negative remaining difference (D76)', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);

    // The fixture's remaining difference is negative: the register is larger than the ledger outside BPJS,
    // which a narrower scope cannot produce. Hedging it as "roughly agrees" would close an open question.
    expect(await screen.findByText(/coverage is not the explanation/)).toBeInTheDocument();
    expect(
      screen.queryByText(/runs the other way, and that has no explanation/),
    ).not.toBeInTheDocument();
  });

  it('on the payable side it explains why the bands are empty instead of showing an empty table', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockImplementation(ok(payable));
    show(['accounting.aging.read']);
    await screen.findByRole('row', { name: /CV LIMA/ });

    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'payable');

    expect(await screen.findByText(/no invoice date and no due date/)).toBeInTheDocument();
    expect(screen.getByText(/the state of the source, not a fault/)).toBeInTheDocument();
    // The payer column belongs to receivables; a payable has none, so the column is absent, not blank.
    expect(screen.queryByRole('columnheader', { name: 'Payer' })).not.toBeInTheDocument();
  });

  it('asks the server for the kind and the date, and sends no date when none is chosen', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.aging.read']);
    await screen.findByRole('row', { name: /PT SATU/ });

    const first = String(fetchMock.mock.calls[0]?.[0]);
    expect(first).toContain('type=receivable');
    // as_of_date absent means "today" at the server. Sending an empty one would be a different question.
    expect(first).not.toContain('as_of_date');
  });
});
