import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { DebtorMappingWindow, PayerMappingWindow } from './MappingWindow';

const ok = (body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

/** Two payers, one decided and one not. Synthetic. */
const payers = {
  jumlah: 2,
  belum_diputuskan: 1,
  baris: [
    {
      kd_pj: 'BPJ',
      nama: 'BPJS KESEHATAN',
      akun_ranap: { id: 12, kode: '1.142', nama: 'Piutang Pasien Bpjs' },
      akun_ralan: { id: 12, kode: '1.142', nama: 'Piutang Pasien Bpjs' },
      sudah_diputuskan: true,
      diputuskan_pada: '2026-12-24T10:00:00+07:00',
      catatan: null,
    },
    {
      kd_pj: 'UMU',
      nama: 'UMUM',
      akun_ranap: null,
      akun_ralan: null,
      sudah_diputuskan: false,
      diputuskan_pada: null,
      catatan: null,
    },
  ],
};

/** Two debtors whose names differ by one trailing space, and nothing else. */
const debtors = {
  jumlah: 2,
  total: 2,
  belum_diputuskan: 1,
  halaman: 1,
  per_halaman: 25,
  baris: [
    {
      nama: 'ASURANSI BRI LIFE RJ',
      akun: { id: 14, kode: '1.144', nama: 'Piutang Pasien Asuransi' },
      sudah_diputuskan: true,
      diputuskan_pada: '2026-12-24T10:00:00+07:00',
      catatan: null,
      sisa_piutang: 10000,
    },
    {
      nama: 'ASURANSI BRI LIFE RJ ',
      akun: null,
      sudah_diputuskan: false,
      diputuskan_pada: null,
      catatan: null,
      sisa_piutang: 0,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockImplementation(ok(payers));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resourceCache.clear();
});

function show(node: React.ReactNode, permissions: string[]) {
  return render(
    <AppProviders
      initialLocale="en"
      initialAuth={{ user: { ...demoUser('employee'), permissions }, notice: null }}
    >
      {node}
    </AppProviders>,
  );
}

describe('PayerMappingWindow', () => {
  it('needs its own permission, and asks for nothing without it', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<PayerMappingWindow />, ['accounting.pemetaan_debitur.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('states how many are undecided instead of leaving them to be counted', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<PayerMappingWindow />, ['accounting.pemetaan_penjamin.read']);

    // The count is why this screen exists: decisions sat recorded as "waiting for Keuangan" for months while
    // in fact nobody but super_admin could open the screen at all.
    expect(await screen.findByText('1 of 2 not decided yet')).toBeInTheDocument();
  });

  it('says a mapping is undecided rather than leaving the cell empty', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<PayerMappingWindow />, ['accounting.pemetaan_penjamin.read']);

    // "No account" and "decided there is none" are different answers; a blank cell gives the second.
    const row = within(await screen.findByRole('row', { name: /UMUM/ }));
    expect(row.getAllByText('not decided')).toHaveLength(2);
    expect(row.getByText('never')).toBeInTheDocument();
  });
});

describe('DebtorMappingWindow', () => {
  beforeEach(() => {
    fetchMock.mockImplementation(ok(debtors));
  });

  it('shows a trailing space rather than printing two rows that look identical', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<DebtorMappingWindow />, ['accounting.pemetaan_debitur.read']);

    // D71: two spellings are two debtors until Keuangan says otherwise. Here the whole difference is one
    // trailing space, and without the quotes a reader sees a duplicate and reports a bug that is not there.
    expect(await screen.findByText('\u201cASURANSI BRI LIFE RJ\u201d')).toBeInTheDocument();
    expect(screen.getByText('\u201cASURANSI BRI LIFE RJ \u201d')).toBeInTheDocument();
  });

  it('asks for only the undecided when the filter is ticked, and never for a bare false', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<DebtorMappingWindow />, ['accounting.pemetaan_debitur.read']);
    await screen.findAllByRole('row', { name: /ASURANSI/ });
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain('belum_diputuskan');

    // The endpoint refuses a value it cannot read, so the parameter must be absent rather than "0".
    await userEvent.click(screen.getByLabelText('Only the undecided'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1]![0])).toContain('belum_diputuskan=1');
  });

  it('states how many are undecided out of the whole table, not out of the filter', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<DebtorMappingWindow />, ['accounting.pemetaan_debitur.read']);

    // 391 names on the real system, and before this the only way to learn how many were still waiting was to
    // tick the filter and read the page count.
    expect(await screen.findByText('1 of 2 not decided yet')).toBeInTheDocument();

    // Still out of the whole table once filtered: "1 of 1" would lose the only good news the figure carries.
    await userEvent.click(screen.getByLabelText('Only the undecided'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('1 of 2 not decided yet')).toBeInTheDocument();
  });

  it('prints a settled debtor as zero, which is not the same as having none', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(<DebtorMappingWindow />, ['accounting.pemetaan_debitur.read']);

    // Their invoices are paid; the mapping still has to be decided for the next one.
    const row = within(await screen.findByRole('row', { name: /ASURANSI BRI LIFE RJ \u201d/ }));
    expect(row.getByText('0.00')).toBeInTheDocument();
  });
});
