import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { SubsidiaryWindow } from './SubsidiaryWindow';

/** A fresh Response per call: a body can only be read once, and this window fetches twice. */
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const accounts = {
  akun: [{ id: 3, kode: '2.111', nama: 'Hutang Obat' }],
  batas_saldo_awal: '2025-12-31',
};

/** Two spellings of what is probably one supplier, kept apart as the source keeps them (D71). */
const report = {
  periode: { tahun: 2026, bulan: 1 },
  akun: { id: 3, kode: '2.111', nama: 'Hutang Obat', saldo_normal: 'credit' },
  batas_saldo_awal: '2025-12-31',
  baris: [
    { kode: 'PT. ANTARMITRA SEMBADA', awal: 100, debet: 53.5, kredit: 76, akhir: 122.5 },
    { kode: 'PT ANTARMITRA SEMBADA', awal: 0, debet: 1.5, kredit: 0, akhir: -1.5 },
  ],
  jumlah: { awal: 100, debet: 55, kredit: 76, akhir: 121 },
  buku_besar: { awal: 100, debet: 55, kredit: 76, akhir: 121 },
  selisih: 0,
};

let fetchMock: ReturnType<typeof vi.fn>;

/** Answers the picker and the report from one mock, by the path asked for. */
function serve(overrides: { report?: unknown; accounts?: unknown } = {}) {
  return vi
    .fn()
    .mockImplementation((url: string) =>
      Promise.resolve(
        String(url).includes('/pilihan')
          ? ok(overrides.accounts ?? accounts)
          : ok(overrides.report ?? report),
      ),
    );
}

beforeEach(() => {
  fetchMock = serve();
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
      <SubsidiaryWindow />
    </AppProviders>,
  );
}

async function pickTheAccount() {
  await screen.findByRole('option', { name: '2.111 — Hutang Obat' });
  await userEvent.selectOptions(screen.getByLabelText('Account'), '3');
}

describe('SubsidiaryWindow', () => {
  it('needs its own permission, and asks for nothing without it', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    // This report names counterparties one by one; the balance sheet names none.
    show(['accounting.neraca.read', 'accounting.buku_besar.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for nothing until an account is chosen', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.buku_pembantu.read']);

    expect(await screen.findByText(/Choose an account first/)).toBeInTheDocument();
    // Only the picker, never the report: one account at a time is the report's own rule.
    expect(fetchMock.mock.calls.every((c) => String(c[0]).includes('/pilihan'))).toBe(true);
  });

  it('shows the comparison against the ledger even when the two agree (D70)', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.buku_pembantu.read']);
    await pickTheAccount();

    // Shown only on disagreement, a reader could not tell "agrees" from "not checked".
    const block = (await screen.findByText('Compared with the general ledger')).closest('section')!;
    expect(within(block).getByText('Subsidiary total')).toBeInTheDocument();
    expect(within(block).getByText('Account balance in the ledger')).toBeInTheDocument();
    expect(within(block).getByText('Difference')).toBeInTheDocument();
    expect(within(block).getByText(/can be told apart from/)).toBeInTheDocument();
  });

  it('puts the comparison before the rows, not after them', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.buku_pembantu.read']);
    await pickTheAccount();

    // Reading the breakdown first and the verdict afterwards is how a wrong breakdown gets believed, so the
    // order is asserted on the document rather than left to whoever edits the JSX next.
    const verdict = await screen.findByText('Compared with the general ledger');
    const table = screen.getByRole('table');
    expect(verdict.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says plainly when the two do not agree', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock = serve({
      report: { ...report, buku_besar: { ...report.buku_besar, akhir: 130 }, selisih: -9 },
    });
    vi.stubGlobal('fetch', fetchMock);
    show(['accounting.buku_pembantu.read']);
    await pickTheAccount();

    expect(await screen.findByText(/is a wrong subsidiary ledger/)).toBeInTheDocument();
    expect(screen.queryByText(/can be told apart from/)).not.toBeInTheDocument();
  });

  it('keeps two spellings of one party as two rows (D71)', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.buku_pembantu.read']);
    await pickTheAccount();

    // Merging them is a decision only finance may take, and one nobody could undo afterwards.
    expect(await screen.findByText('PT. ANTARMITRA SEMBADA')).toBeInTheDocument();
    expect(screen.getByText('PT ANTARMITRA SEMBADA')).toBeInTheDocument();
  });

  it('warns when the per-counterparty opening balances were never imported', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    fetchMock = serve({ accounts: { ...accounts, batas_saldo_awal: null } });
    vi.stubGlobal('fetch', fetchMock);
    show(['accounting.buku_pembantu.read']);

    // The first version of this message said every opening figure would be zero. It is not: with no import
    // the opening is still computed from the journals, and what is missing is the SPLIT — the opening journal
    // names no helper code, so the whole opening position sits in one row. Written from the screen rather
    // than from the code, and wrong until the screen was looked at.
    expect(
      await screen.findByText(/the opening position is not split by counterparty/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/agreement here does not mean the breakdown is complete/),
    ).toBeInTheDocument();
  });
});
