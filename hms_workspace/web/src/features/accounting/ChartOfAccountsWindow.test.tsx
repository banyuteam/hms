import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { ChartOfAccountsWindow } from './ChartOfAccountsWindow';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** Three accounts: a group, a postable one under it, and a contra account whose balance is a credit magnitude. */
const chart = {
  jumlah: 3,
  akun: [
    {
      id: 9, kode: '1.100', nama: 'Aktiva Lancar', tipe: 'asset', saldo_normal: 'debit',
      depth: 1, parent_id: null, is_header: true, aktif: true, status_approval: 'approved', saldo: 0,
    },
    {
      id: 3, kode: '1.110', nama: 'Kas Bendahara', tipe: 'asset', saldo_normal: 'debit',
      depth: 2, parent_id: 9, is_header: false, aktif: true, status_approval: 'approved', saldo: 1000,
    },
    {
      id: 7, kode: '1.260', nama: 'Akum. Penyusutan Bangunan', tipe: 'asset', saldo_normal: 'credit',
      depth: 2, parent_id: 9, is_header: false, aktif: false, status_approval: 'pending_approval', saldo: 400,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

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
      <ChartOfAccountsWindow />
    </AppProviders>,
  );
}

describe('ChartOfAccountsWindow', () => {
  it('needs the live connection and the permission, and asks nothing otherwise', () => {
    const { unmount } = show(['accounting.akun.read']);
    expect(screen.getByText(/need the live connection/)).toBeInTheDocument();
    unmount();

    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show([]);
    expect(screen.getByText(/permission to view the chart of accounts/)).toBeInTheDocument();
    // Refused here, not found out from a 403: a session without the permission never reaches the server.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists the accounts without totalling the balance column', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(chart));

    show(['accounting.akun.read']);

    expect(await screen.findByText('Kas Bendahara')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/v1/accounting/akun');

    // Balances are magnitudes on each account's own normal side: 1,000 debit and 400 credit. A total of 1,400
    // would be adding a credit to a debit, and 600 would be subtracting them — neither is a lawful figure, so
    // no total is shown at all.
    expect(screen.getByText('1,000.00')).toBeInTheDocument();
    expect(screen.getByText('400.00')).toBeInTheDocument();
    expect(screen.queryByText('1,400.00')).not.toBeInTheDocument();
    expect(screen.queryByText('600.00')).not.toBeInTheDocument();

    // Status and active flag come through as the accounting application reported them.
    const kontra = screen.getByText('Akum. Penyusutan Bangunan').closest('tr')!;
    expect(within(kontra).getByText('Awaiting approval')).toBeInTheDocument();
    expect(within(kontra).getByText('No')).toBeInTheDocument();
  });

  it('filters on code and name, and says how many of the whole it is showing', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock.mockResolvedValue(ok(chart));

    show(['accounting.akun.read']);
    await screen.findByText('Kas Bendahara');
    expect(screen.getByText('3 of 3 accounts')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Search accounts'), 'penyusutan');
    expect(screen.getByText('Akum. Penyusutan Bangunan')).toBeInTheDocument();
    expect(screen.queryByText('Kas Bendahara')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 3 accounts')).toBeInTheDocument();

    // Filtering happens here, over a list already in memory: no second request.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.clear(screen.getByLabelText('Search accounts'));
    await userEvent.type(screen.getByLabelText('Search accounts'), '1.110');
    expect(screen.getByText('Kas Bendahara')).toBeInTheDocument();
    expect(screen.queryByText('Akum. Penyusutan Bangunan')).not.toBeInTheDocument();
  });
});
