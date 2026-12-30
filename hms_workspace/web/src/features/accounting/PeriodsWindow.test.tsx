import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/AppProviders';
import { resourceCache } from '@/lib/resource';
import { demoUser } from '@/state/auth';
import { PeriodsWindow } from './PeriodsWindow';

const ok = (body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

/**
 * 2026 with three months only: January closed, February's closing sent back, March submitted and waiting.
 * April onwards never received a journal — the server sends nothing for them, which is exactly one of the
 * cases this screen exists for.
 *
 * March is the case that was got wrong on the real system: `terkunci` is true because posting has already
 * stopped, but nobody has approved it, so `dikunci_pada` is null and `status` is the only thing that says so.
 */
const periods = {
  jumlah: 3,
  baris: [
    {
      tahun: 2026,
      bulan: 1,
      periode: '2026-01',
      terkunci: true,
      status: 'locked',
      dikunci_pada: '2026-02-10T09:00:00+07:00',
      closing_diajukan_pada: '2026-02-08T09:00:00+07:00',
      closing_ditolak: false,
    },
    {
      tahun: 2026,
      bulan: 2,
      periode: '2026-02',
      terkunci: false,
      status: 'open',
      dikunci_pada: null,
      closing_diajukan_pada: '2026-03-05T09:00:00+07:00',
      closing_ditolak: true,
    },
    {
      tahun: 2026,
      bulan: 3,
      periode: '2026-03',
      terkunci: true,
      status: 'pending_approval',
      dikunci_pada: null,
      closing_diajukan_pada: '2026-12-22T09:00:00+07:00',
      closing_ditolak: false,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Fixed so "elapsed" is a fact of the test, not of the day it runs on.
  //
  // shouldAdvanceTime, because Testing Library's findBy* waits on the very timers these fake ones freeze:
  // without it the clock is right and every query hangs until the suite is killed.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-30T08:00:00+07:00'));
  fetchMock = vi.fn().mockImplementation(ok(periods));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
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
      <PeriodsWindow />
    </AppProviders>,
  );
}

describe('PeriodsWindow', () => {
  it('needs its own permission, and asks for nothing without it', () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.neraca.read']);
    expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('draws all twelve months, not only the ones the server sent', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.periode.read']);

    // D52: a period is born when its first journal arrives. Listing only what came back would make a
    // missing April read as an open April, which is the opposite of what it means.
    expect(await screen.findByRole('row', { name: /January/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /December/ })).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(13); // twelve months plus the header
  });

  it('says a month never received a journal rather than calling it open', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.periode.read']);

    const april = within(await screen.findByRole('row', { name: /April/ }));
    expect(april.getByText('no journal ever')).toBeInTheDocument();
    expect(april.queryByText('Open')).not.toBeInTheDocument();
  });

  it('counts the gaps against the elapsed months only', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.periode.read']);

    // Today is 30 December 2026, so twelve months have elapsed and nine of them are empty. A year is not
    // failing because a month has not happened yet, which is why the count is of elapsed months.
    expect(
      await screen.findByText('9 of 12 elapsed months have never received a journal'),
    ).toBeInTheDocument();
  });

  it('shows a returned closing as returned, not merely as submitted', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.periode.read']);

    // February carries both facts. The later one is the one that tells the reader what to do next.
    const february = within(await screen.findByRole('row', { name: /February/ }));
    expect(february.getByText('Sent back')).toBeInTheDocument();
    expect(february.queryByText(/Submitted/)).not.toBeInTheDocument();
  });

  it('tells a submitted closing apart from a closed month', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.periode.read']);

    // Both months carry terkunci: true, because a submitted closing already stops posting. Reading the flag
    // alone calls March closed and makes its empty date column look like missing data — which is what this
    // screen did to January 2026 on the real system.
    const march = within(await screen.findByRole('row', { name: /March/ }));
    expect(march.getByText('Awaiting approval')).toBeInTheDocument();
    expect(march.queryByText('Closed')).not.toBeInTheDocument();

    const january = within(screen.getByRole('row', { name: /January/ }));
    expect(january.getByText('Closed')).toBeInTheDocument();
  });

  it('keeps the locking date and leaves no bare blank where there is none', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'bff');
    show(['accounting.periode.read']);

    const january = within(await screen.findByRole('row', { name: /January/ }));
    expect(january.getByText('2026-02-10')).toBeInTheDocument();

    // An unlocked month has no locking date, and an em dash says so; an empty cell reads as a fault.
    const march = within(screen.getByRole('row', { name: /March/ }));
    expect(march.getAllByText('—').length).toBeGreaterThan(0);
  });
});
