import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { BillingWindow } from './BillingWindow';
import { rupiahFromSen } from './money';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const filters = {
  periode: ['2026-11', '2026-10'],
  penjamin: [{ kode: 'BPJ', nama: 'BPJS KESEHATAN' }],
};

/** One nota whose claim has come back and one whose has not. */
const page1 = {
  jumlah: 2,
  halaman: 1,
  per_halaman: 25,
  total_tarif_sen: 300000000,
  baris: [
    {
      id: 1,
      periode: '2026-11',
      no_rawat: '2026/11/16/000002',
      no_nota: 'NOTA-2',
      tgl_nota: '2026-11-16',
      penjamin: { kode: 'BPJ', nama: 'BPJS KESEHATAN', bpjs: true },
      jenis: 'Ranap',
      tarif_sen: 200000000,
      klaim_sen: 180000000,
      bayar_sen: 170000000,
      sep_jumlah: 2,
      penjaga_lolos: true,
      temuan: [],
    },
    {
      id: 2,
      periode: '2026-11',
      no_rawat: '2026/11/15/000001',
      no_nota: null,
      tgl_nota: '2026-11-15',
      penjamin: { kode: 'BPJ', nama: 'BPJS KESEHATAN', bpjs: true },
      jenis: 'Ralan',
      tarif_sen: 100000000,
      klaim_sen: null,
      bayar_sen: null,
      sep_jumlah: 1,
      penjaga_lolos: true,
      temuan: ['nota_tercetak_ganda'],
    },
  ],
};

/**
 * The charge detail of nota 2026/11/16/000002 as clinical returns it, totalling Rp 1.950.000,00 against the
 * register's tariff of Rp 2.000.000,00 for the same nota. Fifty thousand apart on purpose: the printed nota is
 * frozen at import and this is read live, so the two are allowed to disagree and the screen has to say so.
 */
const encounterBill = {
  encounter_number: '2026/11/16/000002',
  currency: 'IDR',
  basis: 'recorded_charges',
  care_setting: 'inpatient',
  groups: [
    {
      category: 'registration',
      legacy_category: 'Registrasi',
      subtotal: '1950000.00',
      lines: [
        {
          code: 'REG',
          label: 'Registrasi',
          quantity: '1',
          unit_price: '1950000.00',
          additional: '0.00',
          amount: '1950000.00',
          rate_percent: null,
          tariff: null,
          tariff_matches: null,
        },
      ],
    },
  ],
  total: '1950000.00',
  saved_bill: null,
  payments: [],
  receivable: null,
  truncated: [],
};

let fetchMock: ReturnType<typeof vi.fn>;

/** Answers the three endpoints by path; the list and the bill can be swapped per test. */
function serve(list: unknown = page1, bill: unknown = encounterBill) {
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/billing/pilihan')
        ? ok(filters)
        : url.includes('/encounters/')
          ? ok(bill)
          : ok(list),
    ),
  );
}

/** The query string of the last list request. */
function lastListQuery(): URLSearchParams {
  const calls = fetchMock.mock.calls.map((c) => String(c[0]));
  const last = calls.filter((u) => !u.includes('/pilihan')).at(-1) ?? '';
  return new URL(last, 'https://x.invalid').searchParams;
}

beforeEach(() => {
  fetchMock = vi.fn();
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
      <BillingWindow />
    </AppProviders>,
  );
}

describe('BillingWindow', () => {
  it('needs the live connection and its own permission, and asks nothing otherwise', () => {
    serve();
    const { unmount } = show(['accounting.billing.read']);
    expect(screen.getByText(/need the live connection/)).toBeInTheDocument();
    unmount();

    vi.stubEnv('VITE_DATA_SOURCE', 'bff');

    // A report permission does not open the register: every row here names an encounter, which the eight
    // reports never do.
    show(['accounting.neraca.read', 'accounting.akun.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a dash for a claim that has not come back, never a zero', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve();
    show(['accounting.billing.read']);

    await screen.findByText('2026/11/15/000001');

    // 19,9% of 2026 BPJS notas have no claim back yet. A zero in these cells reads as "BPJS paid nothing" on
    // a claim that is simply still running.
    const row = screen.getByText('2026/11/15/000001').closest('tr');
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement).getAllByRole('cell');
    expect(cells.at(-2)).toHaveTextContent('—');
    expect(cells.at(-1)).toHaveTextContent('—');
    expect(cells.at(-2)).not.toHaveTextContent('0');

    // The nota that does have one shows the figure, in rupiah from sen.
    const paid = screen.getByText('2026/11/16/000002').closest('tr');
    expect(
      within(paid as HTMLElement)
        .getAllByRole('cell')
        .at(-2),
    ).toHaveTextContent('1,800,000.00');
  });

  it('asks for the guarded set by default and withholds the total without it', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve();
    show(['accounting.billing.read']);

    await screen.findByText('2026/11/15/000001');
    expect(lastListQuery().get('lolos')).toBe('lolos');
    expect(screen.getByText(/3,000,000\.00/)).toBeInTheDocument();

    // With rejected notas in the filter the server sends no total, because a duplicate-printed nota carries
    // its tariff twice. The screen must print a dash and say why, not a number.
    serve({ ...page1, total_tarif_sen: null });
    await userEvent.selectOptions(screen.getByLabelText('Guard'), 'semua');

    await waitFor(() => expect(lastListQuery().get('lolos')).toBe('semua'));
    await waitFor(() => expect(screen.getByText(/Not totalled/)).toBeInTheDocument());
    expect(screen.queryByText(/3,000,000\.00/)).not.toBeInTheDocument();
  });

  it('searches on submit rather than per keystroke', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve();
    show(['accounting.billing.read']);
    await screen.findByText('2026/11/15/000001');

    const before = fetchMock.mock.calls.length;
    await userEvent.type(screen.getByLabelText('Search'), 'NOTA-2');

    // Each keystroke would otherwise be a LIKE across 59 thousand rows on the accounting server.
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(lastListQuery().get('q')).toBeNull();

    await userEvent.type(screen.getByLabelText('Search'), '{Enter}');
    await waitFor(() => expect(lastListQuery().get('q')).toBe('NOTA-2'));
  });

  it('goes back to page one when a filter changes', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve({ ...page1, jumlah: 60, halaman: 1 });
    show(['accounting.billing.read']);
    await screen.findByText('2026/11/15/000001');

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(lastListQuery().get('halaman')).toBe('2'));

    // Page 7 of the old result is not page 7 of the new one, and asking for it shows an empty table that
    // looks exactly like "no matches".
    await userEvent.selectOptions(screen.getByLabelText('Period'), '2026-10');
    await waitFor(() => {
      const q = lastListQuery();
      expect(q.get('periode')).toBe('2026-10');
      expect(q.get('halaman')).toBe('1');
    });
  });
});

describe('BillingWindow claim columns', () => {
  /** Dua nota tanpa klaim: satu BPJS yang menunggu, satu Umum yang tidak akan pernah mengajukan. */
  const campuran = {
    ...page1,
    baris: [
      {
        ...page1.baris[1],
        id: 11,
        no_rawat: '2026/11/15/000001',
        penjamin: { kode: 'BPJ', nama: 'BPJS KESEHATAN', bpjs: true },
      },
      {
        ...page1.baris[1],
        id: 12,
        no_rawat: '2026/11/15/000002',
        penjamin: { kode: 'UMU', nama: 'UMUM', bpjs: false },
      },
    ],
  };

  it('membedakan belum kembali dari tidak akan pernah ada', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve(campuran);
    show(['accounting.billing.read']);

    await screen.findByText('2026/11/15/000001');

    // Keduanya klaim_sen null. Yang membedakan artinya penanda penjaminnya, bukan nilainya — dan sebelum
    // penanda itu ada, pertanyaan yang paling berguna dari daftar ini tidak bisa dijawab dengan melihatnya.
    const bpjs = screen.getByText('2026/11/15/000001').closest('tr');
    expect(
      within(bpjs as HTMLElement)
        .getAllByRole('cell')
        .at(-2),
    ).toHaveTextContent('—');

    const umum = screen.getByText('2026/11/15/000002').closest('tr');
    const selUmum = within(umum as HTMLElement).getAllByRole('cell');
    expect(selUmum.at(-2)).toHaveTextContent('');
    expect(selUmum.at(-2)).not.toHaveTextContent('—');
    expect(selUmum.at(-1)).not.toHaveTextContent('—');

    // Kosongnya dijelaskan, bukan dibiarkan terbaca sebagai data hilang.
    expect(screen.getByText(/do not file claims at all/)).toBeInTheDocument();
  });
});

describe('rupiahFromSen', () => {
  it('converts without dividing by 100', () => {
    // The amounts are carried as integer sen so that nothing on the path can round them; `sen / 100` at the
    // last step would hand that guarantee back to binary floating point.
    expect(rupiahFromSen(11775517200, 'id')).toBe('117.755.172,00');
    expect(rupiahFromSen(1, 'id')).toBe('0,01');
    expect(rupiahFromSen(-250, 'id')).toBe('-2,50');
    expect(rupiahFromSen(0, 'id')).toBe('0,00');
    expect(rupiahFromSen(123456789, 'en')).toBe('1,234,567.89');
  });

  it('opens the detail under a heading that names its source', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve();
    show(['accounting.billing.read', 'billing.read']);

    await userEvent.click(await screen.findByRole('button', { name: '2026/11/16/000002' }));

    // The register's tariff comes from the snapshot frozen at import; the detail is read from Khanza now. The
    // heading says which is which, and the row's own tariff is printed beside it — showing one under the
    // heading of the other is the failure the snapshot was built to prevent.
    expect(screen.getByText(/read from Khanza/)).toBeInTheDocument();
    expect(screen.getByText(/Nota tariff:/)).toHaveTextContent(rupiahFromSen(200000000, 'en'));
  });

  it('does not offer the detail without billing.read', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    serve();
    show(['accounting.billing.read']);

    // Reading totals is not by itself leave to read a drug list, so the control is absent rather than
    // present and refused.
    await screen.findByText('2026/11/16/000002');
    expect(screen.queryByRole('button', { name: '2026/11/16/000002' })).toBeNull();
    expect(
      fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.includes('/encounters/')),
    ).toBe(false);
  });
});
