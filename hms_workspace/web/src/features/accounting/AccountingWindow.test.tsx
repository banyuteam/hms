import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { AccountingWindow } from './AccountingWindow';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** A balance sheet with one account per group. Synthetic: no figure here comes from the hospital's books. */
const balanceSheet = {
  periode: { tahun: 2026, bulan: 11 },
  aset: {
    baris: [
      {
        kode: '1.110',
        nama: 'Kas Bendahara',
        tipe: 'asset',
        saldo_normal: 'debit',
        depth: 2,
        is_header: false,
        nilai: 1000,
      },
      // A contra account arrives negative, and the sign must survive to the screen: it is what makes the column add up.
      {
        kode: '1.260',
        nama: 'Akum. Penyusutan',
        tipe: 'asset',
        saldo_normal: 'credit',
        depth: 2,
        is_header: false,
        nilai: -400,
      },
    ],
    total: 600,
  },
  kewajiban: { baris: [], total: 0 },
  ekuitas: { baris: [], total: 600 },
  laba_tahun_lalu: 0,
  laba_rugi_berjalan: 0,
  total_kewajiban_ekuitas: 600,
  selisih: 0,
};

const incomeStatement = {
  periode: { tahun: 2026, bulan: 11 },
  pendapatan: [
    {
      kode: '4.100',
      nama: 'Pendapatan Rawat Jalan',
      tipe: 'revenue',
      saldo_normal: 'credit',
      depth: 2,
      is_header: false,
      nilai: 900,
    },
  ],
  hpp: [],
  beban: [],
  biaya_lain: [],
  pajak: [],
  total: {
    pendapatan: 900,
    hpp: 0,
    beban: 0,
    biaya_lain: 0,
    pajak: 0,
    laba_kotor: 900,
    laba_operasi: 900,
    laba_rugi: 900,
  },
};

/**
 * A trial balance with the three kinds of row that matter: an ordinary account, a group whose figures already
 * contain its children's, and a group whose children run in both directions and therefore has no lawful subtotal.
 * Synthetic throughout.
 */
const trialBalance = {
  periode: { tahun: 2026, bulan: 11 },
  data: {
    rows: [
      {
        account_id: 1,
        code: '1.110',
        name: 'Kas Bendahara',
        type: 'asset',
        normal_side: 'debit',
        is_header: false,
        depth: 2,
        parent_id: 9,
        opening_balance: 500,
        debit_amount: 700,
        credit_amount: 200,
        closing_balance: 1000,
        subtotal_turunan: false,
        subtotal_campuran: false,
      },
      {
        account_id: 9,
        code: '1.100',
        name: 'Aktiva Lancar',
        type: 'asset',
        normal_side: 'debit',
        is_header: true,
        depth: 1,
        parent_id: null,
        opening_balance: 500,
        debit_amount: 700,
        credit_amount: 200,
        closing_balance: 1000,
        subtotal_turunan: true,
        subtotal_campuran: false,
      },
      {
        account_id: 7,
        code: '7.000',
        name: 'Pendapatan & Biaya Lain-Lain',
        type: 'revenue',
        normal_side: null,
        is_header: true,
        depth: 1,
        parent_id: null,
        opening_balance: null,
        debit_amount: 120,
        credit_amount: 90,
        closing_balance: null,
        subtotal_turunan: true,
        subtotal_campuran: true,
      },
    ],
    total_debit: 700,
    total_credit: 200,
    is_balanced: false,
    period_year: 2026,
    period_month: 11,
  },
};

/**
 * A cash flow month long enough to page: 150 receipts and 3 payments. The totals deliberately do NOT equal the
 * sum of the rows, so a screen that adds up what it is showing fails instead of looking plausible.
 */
const cashFlow = {
  periode: { tahun: 2026, bulan: 11 },
  penerimaan: Array.from({ length: 150 }, (_, i) => ({
    id: 1000 + i,
    tanggal: '2026-11-02',
    no_jurnal: `JNL-2026-${String(i).padStart(6, '0')}`,
    jenis: 'kas',
    keterangan: `Penerimaan ${i}`,
    kode_pembantu: i === 0 ? 'PB-001' : null,
    debit: 10,
    kredit: 0,
  })),
  pengeluaran: Array.from({ length: 3 }, (_, i) => ({
    id: 2000 + i,
    tanggal: '2026-11-03',
    no_jurnal: `JNL-2026-9${String(i).padStart(5, '0')}`,
    jenis: 'bank',
    keterangan: `Pengeluaran ${i}`,
    kode_pembantu: null,
    debit: 0,
    kredit: 5,
  })),
  total: { penerimaan: 7777, pengeluaran: 888, net: 6889 },
  saldo_awal: 100,
  saldo_akhir: 6989,
};

/**
 * A worksheet that holds the two relationships verified against November 2026:
 *   totals_akhir    = totals + penyeimbang
 *   totals_konvensi = totals_akhir − jembatan
 * Expenses exceed revenue, so the balancing figure sits on the credit side of the income columns and laba_rugi
 * is negative.
 */
const worksheet = {
  periode: { tahun: 2026, bulan: 11 },
  data: {
    rows: [
      {
        code: '1.110',
        name: 'Kas Bendahara',
        type: 'asset',
        turunan: false,
        ns_debit: 1000,
        ns_credit: 0,
        lr_debit: 0,
        lr_credit: 0,
        ner_debit: 1000,
        ner_credit: 0,
      },
    ],
    totals: {
      ns_debit: 1000,
      ns_credit: 1000,
      lr_debit: 600,
      lr_credit: 400,
      ner_debit: 400,
      ner_credit: 600,
    },
    penyeimbang: { lr_debit: 0, lr_credit: 200, ner_debit: 200, ner_credit: 0 },
    totals_akhir: {
      ns_debit: 1000,
      ns_credit: 1000,
      lr_debit: 600,
      lr_credit: 600,
      ner_debit: 600,
      ner_credit: 600,
    },
    jembatan: { ns: 100, lr: 0, ner: 100 },
    totals_konvensi: {
      ns_debit: 900,
      ns_credit: 900,
      lr_debit: 600,
      lr_credit: 600,
      ner_debit: 500,
      ner_credit: 500,
    },
    laba_rugi: -200,
    laba_tahun_lalu: 0,
    year: 2026,
    month: 11,
  },
};

/** The picker, composed by hms_services from the period's trial balance: code and name, never a balance. */
const ledgerAccounts = {
  periode: { tahun: 2026, bulan: 11 },
  akun: [
    { id: 3, kode: '1.110', nama: 'Kas Bendahara' },
    { id: 4, kode: '1.111', nama: 'Kas Kasir' },
  ],
};

const ledger = {
  periode: { tahun: 2026, bulan: 11 },
  akun: [
    {
      kode: '1.110',
      nama: 'Kas Bendahara',
      saldo_normal: 'debit',
      saldo_awal: 2000,
      total_debit: 3000,
      total_kredit: 1000,
      saldo_akhir: 4000,
      baris: [
        {
          id: 5001,
          tanggal: '2026-11-02',
          no_jurnal: 'JNL-2026-000001',
          jenis: 'kas',
          keterangan: 'Setoran tunai',
          kode_pembantu: null,
          debit: 3000,
          kredit: 0,
        },
      ],
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));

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
      <AccountingWindow />
    </AppProviders>,
  );
}

describe('AccountingWindow (financial reports)', () => {
  it('needs the live connection and a permission, and asks nothing otherwise', () => {
    const { unmount } = show(['accounting.neraca.read']);
    expect(screen.getByText(/need the live connection/)).toBeInTheDocument();
    unmount();

    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show([]);
    expect(screen.getByText(/permission to view financial reports/)).toBeInTheDocument();
    // A session without the permission must not reach the server at all: the refusal is not something to find out
    // from a 403.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the balance sheet with contra accounts still negative', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(balanceSheet));

    show(['accounting.neraca.read']);

    expect(await screen.findByText('Kas Bendahara')).toBeInTheDocument();
    expect(screen.getByText('-400.00')).toBeInTheDocument();
    expect(urls()[0]).toContain('/api/v1/accounting/neraca');
  });

  it('offers only the reports the session may read', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(balanceSheet));

    show(['accounting.neraca.read']);

    await screen.findByText('Kas Bendahara');
    // One permission, one report: no tab for the others, and nothing asked for them either. A report the session
    // may not read is not fetched and then hidden — it is never asked for.
    expect(screen.queryByRole('tab', { name: 'Income statement' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Trial balance' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Cash flow' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Worksheet' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'General ledger' })).not.toBeInTheDocument();
    expect(urls().some((u) => u.includes('laba-rugi'))).toBe(false);
    expect(urls().some((u) => u.includes('neraca-saldo'))).toBe(false);
    expect(urls().some((u) => u.includes('cash-flow'))).toBe(false);
    expect(urls().some((u) => u.includes('neraca-lajur'))).toBe(false);
    expect(urls().some((u) => u.includes('buku-besar'))).toBe(false);
  });

  it('switches between the two reports, asking for each in turn', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(ok(url.includes('laba-rugi') ? incomeStatement : balanceSheet)),
    );

    show(['accounting.neraca.read', 'accounting.laba_rugi.read']);

    await screen.findByText('Kas Bendahara');
    await userEvent.click(screen.getByRole('tab', { name: 'Income statement' }));

    expect(await screen.findByText('Pendapatan Rawat Jalan')).toBeInTheDocument();
    expect(urls().some((u) => u.includes('/api/v1/accounting/laba-rugi'))).toBe(true);
  });

  it('prints an em dash, not zero, for a subtotal that has no lawful figure', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(trialBalance));

    show(['accounting.neraca_saldo.read']);

    expect(await screen.findByText('Kas Bendahara')).toBeInTheDocument();
    expect(urls()[0]).toContain('/api/v1/accounting/neraca-saldo');

    // 7.000 sums revenue and expense, so its BALANCES have no lawful value and arrive as null: two dashes, and
    // no 0.00, which would read as "this subtotal is nil".
    //
    // Its movement columns keep their figures. Debit is debit whichever way the children run, and the accounting
    // application prints them, so dashing them here would hide two lawful numbers. This assertion used to demand
    // four dashes; that was correct only while Go turned the nulls into zeros on the way out, leaving a dash as
    // the only way to avoid printing four zeros.
    const campuran = screen.getByText('Pendapatan & Biaya Lain-Lain').closest('tr')!;
    expect(within(campuran).getAllByText('—')).toHaveLength(2);
    expect(within(campuran).queryByText('0.00')).not.toBeInTheDocument();
    expect(within(campuran).getByText('120.00')).toBeInTheDocument();
    expect(within(campuran).getByText('90.00')).toBeInTheDocument();

    // An ordinary row still shows its figures.
    const kas = screen.getByText('Kas Bendahara').closest('tr')!;
    expect(within(kas).getByText('1,000.00')).toBeInTheDocument();
  });

  it('reports the accounting application’s own balanced verdict', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(trialBalance));

    show(['accounting.neraca_saldo.read']);
    expect(await screen.findByText(/Debit and credit do not match/)).toBeInTheDocument();

    // is_balanced is the only thing consulted: the totals here differ, but the warning follows the flag, not a
    // comparison made again on this side.
    resourceCache.clear();
    fetchMock.mockResolvedValue(
      ok({ ...trialBalance, data: { ...trialBalance.data, is_balanced: true } }),
    );
    const { unmount } = show(['accounting.neraca_saldo.read']);
    await screen.findAllByText('Kas Bendahara');
    expect(screen.queryByText(/Debit and credit do not match/)).not.toBeInTheDocument();
    unmount();
  });

  it('reports the cash flow totals the accounting application sent, not the page it is showing', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(cashFlow));

    show(['accounting.cash_flow.read']);

    expect(await screen.findByText('Penerimaan 0')).toBeInTheDocument();
    expect(urls()[0]).toContain('/api/v1/accounting/cash-flow');

    // 150 receipts of 10 would sum to 1,500 if the screen added up what it holds, and to 1,000 if it added up the
    // hundred rows it renders. Both are wrong: the month's figure is the one the books computed.
    expect(screen.getByText('7,777.00')).toBeInTheDocument();
    expect(screen.getByText('6,989.00')).toBeInTheDocument();
    expect(screen.queryByText('1,500.00')).not.toBeInTheDocument();
    expect(screen.queryByText('1,000.00')).not.toBeInTheDocument();
  });

  it('pages a long list and starts the other side at its first page', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(cashFlow));

    show(['accounting.cash_flow.read']);
    await screen.findByText('Penerimaan 0');

    // A hundred rows at a time: the hundred-and-first is on the next page, not in the DOM.
    expect(screen.getByText('Penerimaan 99')).toBeInTheDocument();
    expect(screen.queryByText('Penerimaan 100')).not.toBeInTheDocument();
    expect(screen.getByText('1–100 of 150')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Penerimaan 100')).toBeInTheDocument();
    expect(screen.queryByText('Penerimaan 99')).not.toBeInTheDocument();

    // Switching to the short side must not land on a page that no longer exists.
    await userEvent.selectOptions(screen.getByLabelText('Show'), 'pengeluaran');
    expect(screen.getByText('Pengeluaran 0')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
  });

  it('shows the worksheet totals as three stages, including the Finance convention', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(worksheet));

    show(['accounting.neraca_lajur.read']);

    expect(await screen.findByText('Kas Bendahara')).toBeInTheDocument();
    expect(urls()[0]).toContain('/api/v1/accounting/neraca-lajur');

    // All three must be on screen. Showing only the ledger total is how someone compares the wrong figure
    // against LAP KEU and reports a discrepancy that is not one.
    const akhir = screen.getByText('Total after the balancing figure').closest('tr')!;
    expect(within(akhir).getAllByText('600.00')).toHaveLength(4);

    const konvensi = screen.getByText(/Finance department.s convention/).closest('tr')!;
    expect(within(konvensi).getAllByText('900.00')).toHaveLength(2);
    expect(within(konvensi).getAllByText('500.00')).toHaveLength(2);

    const jembatan = screen.getByText('Convention adjustment').closest('tr')!;
    expect(within(jembatan).getAllByText('100.00')).toHaveLength(2);
  });

  it('names the balancing figure from the sign the books reported', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(worksheet));

    show(['accounting.neraca_lajur.read']);
    // laba_rugi is negative, so this month is a loss — read from the figure, not guessed from the columns.
    expect(await screen.findByText('Net loss')).toBeInTheDocument();
    expect(screen.queryByText('Net profit')).not.toBeInTheDocument();

    resourceCache.clear();
    fetchMock.mockResolvedValue(ok({ ...worksheet, data: { ...worksheet.data, laba_rugi: 200 } }));
    const { unmount } = show(['accounting.neraca_lajur.read']);
    expect(await screen.findAllByText('Net profit')).not.toHaveLength(0);
    unmount();
  });

  it('opens the ledger only once an account is chosen', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(ok(url.includes('/akun') ? ledgerAccounts : ledger)),
    );

    show(['accounting.buku_besar.read']);

    // The picker arrives first, and nothing is asked of the ledger until an account is named: the report
    // refuses a request without one, so asking would only produce a 400.
    expect(await screen.findByLabelText('Account')).toBeInTheDocument();
    expect(screen.getByText(/Choose an account first/)).toBeInTheDocument();
    expect(urls().some((u) => u.includes('/buku-besar/akun'))).toBe(true);
    expect(urls().some((u) => /buku-besar\?/.test(u))).toBe(false);

    await userEvent.selectOptions(screen.getByLabelText('Account'), '3');

    expect(await screen.findByText('Setoran tunai')).toBeInTheDocument();
    expect(urls().some((u) => u.includes('account_id=3'))).toBe(true);
    expect(screen.getByText('4,000.00')).toBeInTheDocument();
  });

  it('drops a chosen account that the new period does not have', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');

    // Keyed on which period was asked for rather than on a month number: the picker starts at the current
    // month, whatever month the test happens to run in.
    const firstPeriod: string[] = [];
    fetchMock.mockImplementation((url: string) => {
      if (!url.includes('/akun')) return Promise.resolve(ok(ledger));
      const period = new URL(url, 'http://x').searchParams;
      const key = `${period.get('year')}-${period.get('month')}`;
      if (firstPeriod.length === 0) firstPeriod.push(key);
      // The month the test opens on has account 3; any other month has a different account entirely.
      return Promise.resolve(
        ok(
          key === firstPeriod[0]
            ? ledgerAccounts
            : {
                periode: { tahun: 2026, bulan: 10 },
                akun: [{ id: 9, kode: '2.110', nama: 'Hutang Usaha' }],
              },
        ),
      );
    });

    show(['accounting.buku_besar.read']);
    await screen.findByLabelText('Account');
    await userEvent.selectOptions(screen.getByLabelText('Account'), '3');
    await screen.findByText('Setoran tunai');

    const period = screen.getByLabelText('Period') as HTMLSelectElement;
    const other = Array.from(period.options).find((o) => o.value !== period.value)!;
    await userEvent.selectOptions(period, other.value);

    // Account 3 is not in the other month's list, so nothing is chosen and the ledger is not asked for an
    // account that does not exist there.
    expect(await screen.findByText(/Choose an account first/)).toBeInTheDocument();
    expect(screen.queryByText('Setoran tunai')).not.toBeInTheDocument();
  });

  it('asks for the period the person picked', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(balanceSheet));

    show(['accounting.neraca.read']);
    await screen.findByText('Kas Bendahara');

    const select = screen.getByLabelText('Period') as HTMLSelectElement;
    const other = Array.from(select.options).find((o) => o.value !== select.value);
    await userEvent.selectOptions(select, other!.value);

    const [year, month] = other!.value.split('-');
    expect(urls().some((u) => u.includes(`year=${year}`) && u.includes(`month=${month}`))).toBe(
      true,
    );
  });
});
