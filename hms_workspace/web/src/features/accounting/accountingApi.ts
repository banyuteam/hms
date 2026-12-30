import { z } from 'zod';
import { ApiError, liveGet } from '@/api/liveApi';

/**
 * Accounting reports client (contract ADR-SVC-014): the financial statements of the accounting application
 * (akutansi-rsb2), read through hms_services. Read-only — writing would bypass the approval flow over there.
 *
 * One permission per report, the same split hms_services and the accounting application both use. The check in the
 * UI only decides what is offered; hms_services authorizes every request.
 */
export const ACCOUNTING_PERMISSIONS = {
  neraca: 'accounting.neraca.read',
  labaRugi: 'accounting.laba_rugi.read',
  neracaSaldo: 'accounting.neraca_saldo.read',
  cashFlow: 'accounting.cash_flow.read',
  neracaLajur: 'accounting.neraca_lajur.read',
  bukuBesar: 'accounting.buku_besar.read',
  akun: 'accounting.akun.read',
  billing: 'accounting.billing.read',
  banding: 'accounting.banding_billing.read',
  piutang: 'accounting.piutang.read',
  hutang: 'accounting.hutang.read',
  pemetaanPenjamin: 'accounting.pemetaan_penjamin.read',
  pemetaanDebitur: 'accounting.pemetaan_debitur.read',
  periode: 'accounting.periode.read',
  aging: 'accounting.aging.read',
  pembantu: 'accounting.buku_pembantu.read',
} as const;

const period = z.object({ tahun: z.number(), bulan: z.number() });

/**
 * One account on a report. `nilai` carries its sign: contra accounts arrive negative (accumulated depreciation on
 * the balance sheet, purchase discounts in cost of sales), and the sign is what makes the column add up. Never take
 * its absolute value here.
 */
const line = z.object({
  kode: z.string(),
  nama: z.string(),
  tipe: z.string(),
  saldo_normal: z.string().nullable(),
  depth: z.number(),
  is_header: z.boolean(),
  nilai: z.number(),
});
export type AccountingLine = z.infer<typeof line>;

const group = z.object({ baris: z.array(line), total: z.number() });
export type AccountingGroup = z.infer<typeof group>;

const balanceSheetSchema = z.object({
  periode: period,
  aset: group,
  kewajiban: group,
  ekuitas: group,
  laba_tahun_lalu: z.number(),
  laba_rugi_berjalan: z.number(),
  total_kewajiban_ekuitas: z.number(),
  selisih: z.number(),
});
export type BalanceSheet = z.infer<typeof balanceSheetSchema>;

const incomeStatementSchema = z.object({
  periode: period,
  pendapatan: z.array(line),
  hpp: z.array(line),
  beban: z.array(line),
  biaya_lain: z.array(line),
  pajak: z.array(line),
  total: z.object({
    pendapatan: z.number(),
    hpp: z.number(),
    beban: z.number(),
    biaya_lain: z.number(),
    pajak: z.number(),
    laba_kotor: z.number(),
    laba_operasi: z.number(),
    laba_rugi: z.number(),
  }),
});
export type IncomeStatement = z.infer<typeof incomeStatementSchema>;

/**
 * One account on the trial balance. Two flags decide how a row may be read, and ignoring either produces a figure
 * that looks right and is not.
 *
 * `subtotal_campuran` marks a group whose children run in both directions — revenue sitting under the same parent
 * as expense. Adding those together gives a number with no meaning, so the accounting application refuses to: its
 * own screen, PDF and Excel all print an em dash there. Zero would be a lie, because the amount does not exist.
 *
 * `subtotal_turunan` marks a group row whose figures ALREADY contain its children's. A column holding both group
 * rows and their children counts everything twice.
 */
const trialBalanceRow = z.object({
  account_id: z.number(),
  code: z.string(),
  name: z.string(),
  type: z.string(),
  normal_side: z.string().nullable(),
  is_header: z.boolean(),
  depth: z.number(),
  parent_id: z.number().nullable(),
  // Null on a mixed-direction subtotal: there is no lawful balance for such a row, and zero is a real amount.
  // The movement columns stay numbers — debit is debit whichever way the children run.
  opening_balance: z.number().nullable(),
  debit_amount: z.number(),
  credit_amount: z.number(),
  closing_balance: z.number().nullable(),
  subtotal_turunan: z.boolean(),
  subtotal_campuran: z.boolean(),
});
export type TrialBalanceRow = z.infer<typeof trialBalanceRow>;

const trialBalanceSchema = z.object({
  periode: period,
  data: z.object({
    rows: z.array(trialBalanceRow),
    total_debit: z.number(),
    total_credit: z.number(),
    // Whether the two columns match is the accounting application's verdict, not one reached again here: two
    // definitions of "balanced" drift, and the one that owns the books wins.
    is_balanced: z.boolean(),
    period_year: z.number(),
    period_month: z.number(),
  }),
});
export type TrialBalance = z.infer<typeof trialBalanceSchema>;

/**
 * One posting as the ledger holds it. Debit and credit are kept as the two columns they are rather than folded
 * into a single signed amount: a cash receipt is a debit to a cash account, a payment is a credit, and collapsing
 * them would make the screen guess which it was looking at.
 *
 * Everything but the amounts can be absent — hms_services sends null rather than inventing a blank string.
 */
const journalLine = z.object({
  id: z.number(),
  tanggal: z.string().nullable(),
  no_jurnal: z.string().nullable(),
  jenis: z.string().nullable(),
  keterangan: z.string().nullable(),
  kode_pembantu: z.string().nullable(),
  debit: z.number(),
  kredit: z.number(),
});
export type JournalLine = z.infer<typeof journalLine>;

/**
 * Cash flow for a month: every posting that touched a cash or bank account, in two lists.
 *
 * Transfers between the hospital's own accounts are left out by the accounting application — moving money from
 * the cash box to a bank account is not cash entering or leaving, and counting it would answer "how much came in
 * this month" too high on both sides.
 *
 * The lists are long: November 2026 is 1.077 receipts and 491 payments. The totals below are the accounting
 * application's own, and the screen must report those rather than adding up whatever rows it happens to show.
 */
const cashFlowSchema = z.object({
  periode: period,
  penerimaan: z.array(journalLine),
  pengeluaran: z.array(journalLine),
  total: z.object({
    penerimaan: z.number(),
    pengeluaran: z.number(),
    net: z.number(),
  }),
  saldo_awal: z.number(),
  saldo_akhir: z.number(),
});
export type CashFlow = z.infer<typeof cashFlowSchema>;

/** One set of the worksheet's six columns: trial balance, income statement, balance sheet, each debit and credit. */
const worksheetTotals = z.object({
  ns_debit: z.number(),
  ns_credit: z.number(),
  lr_debit: z.number(),
  lr_credit: z.number(),
  ner_debit: z.number(),
  ner_credit: z.number(),
});
export type WorksheetTotals = z.infer<typeof worksheetTotals>;

const worksheetRow = worksheetTotals.extend({
  code: z.string(),
  name: z.string(),
  type: z.string(),
  // A derived row already contains its children's figures; summing a column that holds both counts them twice.
  turunan: z.boolean(),
});
export type WorksheetRow = z.infer<typeof worksheetRow>;

/**
 * The worksheet (neraca lajur): every account across three column pairs, with three sets of totals that are not
 * alternatives but stages. Verified against November 2026:
 *
 *   totals_akhir     = totals + penyeimbang
 *   totals_konvensi  = totals_akhir − jembatan
 *
 * `penyeimbang` is the balancing figure. Which side it falls on is accounting, not layout: when expenses exceed
 * revenue the income columns are short on the credit side, so the figure goes there and the matching amount goes
 * to the debit side of the balance columns. `laba_rugi` carries the sign — negative is a loss.
 *
 * `jembatan` bridges to the Finance department's own convention. They write contra accounts as negative numbers;
 * this system stores them as positive amounts on the opposite side. Both totals are correct about different
 * things: `totals_akhir` matches the ledger, `totals_konvensi` matches their workbook. Showing only one of them
 * is how someone ends up comparing the wrong figure against LAP KEU and reporting a discrepancy that is not one.
 */
const worksheetSchema = z.object({
  periode: period,
  data: z.object({
    rows: z.array(worksheetRow),
    totals: worksheetTotals,
    penyeimbang: z.object({
      lr_debit: z.number(),
      lr_credit: z.number(),
      ner_debit: z.number(),
      ner_credit: z.number(),
    }),
    totals_akhir: worksheetTotals,
    // One amount per column pair, not a debit and a credit: the same figure comes off both sides.
    jembatan: z.object({ ns: z.number(), lr: z.number(), ner: z.number() }),
    totals_konvensi: worksheetTotals,
    laba_rugi: z.number(),
    laba_tahun_lalu: z.number(),
    year: z.number(),
    month: z.number(),
  }),
});
export type Worksheet = z.infer<typeof worksheetSchema>;

/**
 * One choice in the ledger's account picker. Code and name only — a picker carrying balances would be a second
 * trial balance behind a different permission.
 *
 * The list is composed by hms_services from the period's trial balance (ADR-SVC-014 Decision 12): the accounting
 * application has no account-list endpoint, and taking it per period means the picker offers only accounts that
 * exist in the books that month.
 */
const ledgerAccountOption = z.object({
  id: z.number(),
  kode: z.string(),
  nama: z.string(),
});
export type LedgerAccountOption = z.infer<typeof ledgerAccountOption>;

const ledgerAccountsSchema = z.object({
  periode: period,
  akun: z.array(ledgerAccountOption),
});
export type LedgerAccounts = z.infer<typeof ledgerAccountsSchema>;

/**
 * The ledger of one account for one month: its opening balance, the postings, and where it ended.
 *
 * One account at a time is not a limitation of this screen but of the report: October 2026 across every account
 * is 5.225 rows, and both the accounting application's own PDF route and hms_services refuse that.
 */
const ledgerAccountSchema = z.object({
  kode: z.string(),
  nama: z.string(),
  saldo_normal: z.string().nullable(),
  saldo_awal: z.number(),
  total_debit: z.number(),
  total_kredit: z.number(),
  saldo_akhir: z.number(),
  baris: z.array(journalLine),
});
export type LedgerAccount = z.infer<typeof ledgerAccountSchema>;

const ledgerSchema = z.object({
  periode: period,
  akun: z.array(ledgerAccountSchema),
});
export type Ledger = z.infer<typeof ledgerSchema>;

/**
 * One account in the chart of accounts, as the accounting application's own Daftar Akun screen shows it.
 *
 * `saldo` is that application's all-time balance ON THE ACCOUNT'S NORMAL SIDE — not a signed value, and not a
 * period figure. So it must not be summed across accounts whose normal sides differ (accumulated depreciation
 * would add to total assets), and it is not the number the balance sheet reports: that is read through a
 * different path for a chosen month. This screen answers "what is this account's balance now".
 */
const chartAccount = z.object({
  id: z.number(),
  kode: z.string(),
  nama: z.string(),
  tipe: z.string(),
  saldo_normal: z.string().nullable(),
  depth: z.number(),
  parent_id: z.number().nullable(),
  is_header: z.boolean(),
  aktif: z.boolean(),
  status_approval: z.string(),
  saldo: z.number(),
});
export type ChartAccount = z.infer<typeof chartAccount>;

const chartOfAccountsSchema = z.object({
  jumlah: z.number(),
  akun: z.array(chartAccount),
});
export type ChartOfAccounts = z.infer<typeof chartOfAccountsSchema>;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(502, 'BAD_SHAPE');
  return parsed.data;
}

export async function getBalanceSheet(year: number, month: number): Promise<BalanceSheet> {
  return parse(balanceSheetSchema, await liveGet('/accounting/neraca', { year, month }));
}

export async function getIncomeStatement(year: number, month: number): Promise<IncomeStatement> {
  return parse(incomeStatementSchema, await liveGet('/accounting/laba-rugi', { year, month }));
}

export async function getTrialBalance(year: number, month: number): Promise<TrialBalance> {
  return parse(trialBalanceSchema, await liveGet('/accounting/neraca-saldo', { year, month }));
}

export async function getCashFlow(year: number, month: number): Promise<CashFlow> {
  return parse(cashFlowSchema, await liveGet('/accounting/cash-flow', { year, month }));
}

export async function getWorksheet(year: number, month: number): Promise<Worksheet> {
  return parse(worksheetSchema, await liveGet('/accounting/neraca-lajur', { year, month }));
}

export async function getLedgerAccounts(year: number, month: number): Promise<LedgerAccounts> {
  return parse(ledgerAccountsSchema, await liveGet('/accounting/buku-besar/akun', { year, month }));
}

export async function getLedger(year: number, month: number, accountId: number): Promise<Ledger> {
  return parse(
    ledgerSchema,
    await liveGet('/accounting/buku-besar', { year, month, account_id: accountId }),
  );
}
export async function getChartOfAccounts(): Promise<ChartOfAccounts> {
  return parse(chartOfAccountsSchema, await liveGet('/accounting/akun'));
}

/**
 * One billing nota in the register.
 *
 * Money is an integer number of SEN, not rupiah — the form it is stored in, carried across every boundary
 * without a division anywhere on the way (ADR-SVC-014 Decision 13). Divide only when formatting, and see
 * `rupiahFromSen` for why even that is done without `sen / 100`.
 *
 * `klaim_sen` and `bayar_sen` null mean NOT ONE CLAIM HAS COME BACK — not zero. 19,9% of 2026 BPJS notas are
 * in that state. A zero printed there says BPJS paid nothing on a claim that is still running, so the cell
 * must show a dash.
 *
 * `tarif_sen` is the hospital's tariff, which is neither revenue nor claim: for BPJS patients it measured 1,55x
 * the claim value the ledger recognises over Jan-Nov 2026. The gap is hospital tariff against INA-CBG package.
 * It is not a shortfall, and no label here may call it one.
 */
const billingNota = z.object({
  id: z.number(),
  periode: z.string(),
  no_rawat: z.string(),
  no_nota: z.string().nullable(),
  tgl_nota: z.string().nullable(),
  penjamin: z.object({
    kode: z.string().nullable(),
    nama: z.string().nullable(),
    // Keputusan dari aplikasi akuntansi, bukan kode untuk ditafsirkan di sini. Tanpa ini sel klaim kosong
    // berarti dua hal sekaligus: belum kembali, dan tidak akan pernah ada.
    bpjs: z.boolean(),
  }),
  jenis: z.string().nullable(),
  tarif_sen: z.number(),
  klaim_sen: z.number().nullable(),
  bayar_sen: z.number().nullable(),
  sep_jumlah: z.number(),
  penjaga_lolos: z.boolean(),
  temuan: z.array(z.string()),
});
export type BillingNota = z.infer<typeof billingNota>;

/**
 * One page of the register. `jumlah` and `total_tarif_sen` both cover the whole filtered set, not the page.
 *
 * `total_tarif_sen` is null whenever rejected notas are in the filter: a duplicate-printed nota carries its
 * tariff twice because the source rows are genuinely doubled (November 2026: 10 notas, Rp 117.755.172). The
 * cell shows a dash — an overstated total is worse than no total.
 */
const billingListSchema = z.object({
  jumlah: z.number(),
  halaman: z.number(),
  per_halaman: z.number(),
  total_tarif_sen: z.number().nullable(),
  baris: z.array(billingNota),
});
export type BillingList = z.infer<typeof billingListSchema>;

const billingFiltersSchema = z.object({
  periode: z.array(z.string()),
  penjamin: z.array(z.object({ kode: z.string(), nama: z.string() })),
});
export type BillingFilters = z.infer<typeof billingFiltersSchema>;

/** Which notas the register shows. `lolos` is the guarded set and the default; see the window for why. */
export type BillingGuard = 'lolos' | 'ditolak' | 'semua';

export interface BillingQuery {
  halaman: number;
  lolos: BillingGuard;
  periode?: string;
  kd_pj?: string;
  q?: string;
}

export async function getBillingList(query: BillingQuery): Promise<BillingList> {
  return parse(billingListSchema, await liveGet('/accounting/billing', { ...query }));
}

export async function getBillingFilters(): Promise<BillingFilters> {
  return parse(billingFiltersSchema, await liveGet('/accounting/billing/pilihan'));
}

/**
 * Banding Billing: the hospital's tariff beside the revenue the ledger recognises, for a whole year.
 *
 * The most misreadable numbers in the module. The year's difference sits around Rp 17 miliar, and anyone
 * seeing it without context reads it as money lost. It is not: tariff is the hospital's price, revenue is
 * what the ledger recognises, and for BPJS patients that is the INA-CBG package value, lower by design. The
 * window must print that explanation wherever it prints the difference (ADR-SVC-014 Decision 14).
 *
 * `rasio` null means revenue was zero — a division that cannot be done, not a ratio of zero. Months empty on
 * both sides are absent from the list entirely, so a null here is a month with tariff and no revenue, which
 * is exactly what has to be visible.
 */
const bandingMonth = z.object({
  periode: z.string(),
  tahun: z.number(),
  bulan: z.number(),
  nota: z.number(),
  tarif_sen: z.number(),
  pendapatan_sen: z.number(),
  selisih_tarif_pendapatan_sen: z.number(),
  rasio: z.number().nullable(),
});
export type BandingMonth = z.infer<typeof bandingMonth>;

/** `klaim_sen` null means not one claim has come back that month — not zero paid. */
const bandingClaim = z.object({
  periode: z.string(),
  klaim_sen: z.number().nullable(),
  bayar_sen: z.number().nullable(),
  kembali: z.number(),
  nota: z.number(),
  nota_kembali: z.number(),
  belum: z.number(),
});
export type BandingClaim = z.infer<typeof bandingClaim>;

/**
 * One revenue account's tariff beside its recognised revenue.
 *
 * `terpetakan` false means the account has no counterpart in billing at all — its revenue came from a
 * transaction that never produced a nota, such as someone buying medicine without becoming a patient. Its
 * difference and ratio are null rather than zero, and the row must not be read as a shortfall.
 */
const bandingAccount = z.object({
  kode: z.string(),
  nama: z.string(),
  tarif_sen: z.number(),
  pendapatan_sen: z.number(),
  selisih_tarif_pendapatan_sen: z.number().nullable(),
  rasio: z.number().nullable(),
  terpetakan: z.boolean(),
});
export type BandingAccount = z.infer<typeof bandingAccount>;

const bandingSchema = z.object({
  tahun: z.number(),
  tahun_tersedia: z.array(z.number()),
  catatan: z.string(),
  rasio_acuan: z.number(),
  // Dari mana acuannya diukur. Wajib ikut ditampilkan: untuk 2026 acuannya diukur dari data yang sedang
  // dilihat, jadi ia selalu cocok dengan dirinya sendiri dan tidak memberi tahu apa pun.
  rasio_acuan_periode: z.string(),

  ringkas: z.object({
    tarif_semua_sen: z.number(),
    pendapatan_semua_sen: z.number(),
    tarif_bpjs_sen: z.number(),
    pendapatan_bpjs_sen: z.number(),
    tarif_lain_sen: z.number(),
    pendapatan_lain_sen: z.number(),
    // True while the non-BPJS side still comes from subtraction, and the ledger side of it holds accounts
    // with no billing counterpart. Those two figures must not be shown as firm as the BPJS ones.
    lain_dari_pengurangan: z.boolean(),
    median_rasio_bpjs: z.number().nullable(),
  }),

  semua: z.array(bandingMonth),
  bpjs: z.array(bandingMonth),
  klaim: z.array(bandingClaim),

  per_akun: z.object({
    baris: z.array(bandingAccount),
    belum_terpetakan_sen: z.number(),
    belum_terpetakan: z.array(
      z.object({ kd_pj: z.string(), nama_penjamin: z.string().nullable(), tarif_sen: z.number() }),
    ),
    tanpa_status_sen: z.number(),
    tarif_pengurangan_sen: z.number(),
    tarif_penjumlahan_sen: z.number(),
    cocok: z.boolean(),
  }),

  // `per_jenis` must be shown wherever its total is: on a duplicate-printed nota the source rows are
  // genuinely doubled, so the stored tariff is already inflated and the total alone overstates what is
  // missing by about twice.
  ditolak: z.object({
    nota: z.number(),
    tarif_sen: z.number(),
    per_jenis: z.array(z.object({ jenis: z.string(), nota: z.number(), tarif_sen: z.number() })),
  }),
});
export type Banding = z.infer<typeof bandingSchema>;

export async function getBandingBilling(tahun: number): Promise<Banding> {
  return parse(bandingSchema, await liveGet('/accounting/banding-billing', { tahun }));
}

/**
 * Ageing of receivables or payables (`GET /accounting/aging`).
 *
 * `tanpa_tanggal` is not an age band. It holds what cannot be aged at all — invoices with no date — kept apart
 * rather than guessed at or dropped (accounting decision D74), so that what cannot be aged is visible as such. On
 * the payable side it is normally the only band carrying a figure, because that source records no invoice dates;
 * `cakupan_hutang` is what says so.
 *
 * `min` and `max` are null for that band, because it genuinely has no bounds. Never render them as "0-0".
 */
const ageingBucket = z.object({
  label: z.string(),
  min: z.number().nullable(),
  max: z.number().nullable(),
});

/** The bands and the total. The foot of the table carries exactly this and no more. */
const ageingTotals = z.object({
  current: z.number(),
  b31_60: z.number(),
  b61_90: z.number(),
  b91_180: z.number(),
  over180: z.number(),
  tanpa_tanggal: z.number(),
  total: z.number(),
});

/** A counterparty's line: the same figures, plus who owes them. */
const ageingRow = ageingTotals.extend({
  name: z.string(),
  penjamin: z.string().nullable(),
});
export type AgeingRow = z.infer<typeof ageingRow>;

/**
 * The receivable register measured against the general ledger (accounting decision D76). The two are not meant to
 * be equal: one is a collections worksheet, the other the books. A difference shown without this measurement
 * beside it reads as a system fault, and hunting that non-existent fault has already cost this project days. So
 * the screen shows them together or not at all.
 */
const ageingCoverage = z.object({
  rincian: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      saldo: z.number(),
      tercatat: z.number(),
      tercatat_baris: z.number(),
    }),
  ),
  tercatat_luar: z.number(),
  tercatat_luar_baris: z.number(),
  buku_besar: z.number(),
  bpjs: z.number(),
  buku_tanpa_bpjs: z.number(),
  daftar: z.number(),
  selisih: z.number(),
  sisa_selisih: z.number(),
  periode: z.string(),
});

/** The payable side of D76, answering a different question: not why two figures differ but why the table is empty. */
const ageingPayableCoverage = z.object({
  rincian: z.array(z.object({ code: z.string(), name: z.string(), saldo: z.number() })),
  buku_besar: z.number(),
  tercatat: z.number(),
  jumlah_baris: z.number(),
  kode_awal: z.string(),
  kode_akhir: z.string(),
  periode: z.string(),
});

export type AgeingCoverage = z.infer<typeof ageingCoverage>;
export type AgeingPayableCoverage = z.infer<typeof ageingPayableCoverage>;

const ageingSchema = z.object({
  type: z.string(),
  rows: z.array(ageingRow),
  // Not a row: a total belongs to no counterparty, so it has no name and no payer.
  grand_total: ageingTotals,
  buckets: z.record(ageingBucket),
  // Written out for a reader ("30 September 2026"), not the ISO date that was asked for. Display it; never send
  // it back as as_of_date.
  as_of_date: z.string(),
  cakupan: ageingCoverage.nullable(),
  cakupan_hutang: ageingPayableCoverage.nullable(),
  // Receivables paid beyond their amount. The ageing itself skips anything with nothing left owing, so without
  // this list money held on someone else's behalf appears nowhere.
  kelebihan_bayar: z.array(
    z.object({
      debtor_name: z.string(),
      invoice_date: z.string().nullable(),
      kelebihan: z.number(),
    }),
  ),
});
export type Ageing = z.infer<typeof ageingSchema>;
export type AgeingKind = 'receivable' | 'payable';

export async function getAgeing(type: AgeingKind, asOfDate?: string): Promise<Ageing> {
  return parse(ageingSchema, await liveGet('/accounting/aging', { type, as_of_date: asOfDate }));
}

/**
 * Subsidiary ledger (`GET /accounting/buku-pembantu`): one account's balance broken down by counterparty.
 *
 * `jumlah`, `buku_besar` and `selisih` arrive every time, including when they agree. Accounting decision D70:
 * a subsidiary ledger that does not agree with its parent account is a wrong subsidiary ledger, and that has
 * to be readable without being looked for. Sent only on disagreement, a reader could not tell "agrees" from
 * "not checked".
 *
 * `batas_saldo_awal` is null when the per-counterparty opening balances were never imported. Then every
 * opening figure is zero for that reason rather than because nothing was owed, and the screen has to say so —
 * a zero column that means "unknown" is the kind of figure people build on.
 */
const subsidiaryTotals = z.object({
  awal: z.number(),
  debet: z.number(),
  kredit: z.number(),
  akhir: z.number(),
});

const subsidiaryRow = subsidiaryTotals.extend({ kode: z.string() });
export type SubsidiaryRow = z.infer<typeof subsidiaryRow>;

const subsidiarySchema = z.object({
  periode: period,
  akun: z.object({
    id: z.number(),
    kode: z.string(),
    nama: z.string(),
    saldo_normal: z.string().nullable(),
  }),
  batas_saldo_awal: z.string().nullable(),
  baris: z.array(subsidiaryRow),
  jumlah: subsidiaryTotals,
  buku_besar: subsidiaryTotals,
  selisih: z.number(),
});
export type Subsidiary = z.infer<typeof subsidiarySchema>;

const subsidiaryAccountsSchema = z.object({
  akun: z.array(z.object({ id: z.number(), kode: z.string(), nama: z.string() })),
  batas_saldo_awal: z.string().nullable(),
});
export type SubsidiaryAccounts = z.infer<typeof subsidiaryAccountsSchema>;

export async function getSubsidiary(
  year: number,
  month: number,
  accountId: number,
): Promise<Subsidiary> {
  return parse(
    subsidiarySchema,
    await liveGet('/accounting/buku-pembantu', { year, month, account_id: accountId }),
  );
}

/** The accounts that have a subsidiary ledger. Not period-scoped: it is derived from what exists at all. */
export async function getSubsidiaryAccounts(): Promise<SubsidiaryAccounts> {
  return parse(subsidiaryAccountsSchema, await liveGet('/accounting/buku-pembantu/pilihan'));
}

/* ------------------------------------------------------------------ registers: piutang and hutang ------- */

/**
 * One invoice. The same shape for receivables and payables, because the two tables are twins; payables send
 * `penjamin` and `jenis` as null rather than omitting them, so nothing here needs a second branch.
 *
 * `tanggal_faktur` is null for the invoices the finance worksheet records without a usable date. Their age is
 * not guessed (accounting decision D74), and this screen must not guess it either.
 *
 * The approval trail stops at `status_persetujuan`. Who approved or rejected something, and why, never leaves
 * the accounting application — but the state does, because it decides what the row means: an approved row is
 * already in the general ledger, a draft is not.
 */
/** The account an invoice or a mapping points at. One definition, because it is one shape. */
const akunRingkas = z.object({ id: z.number(), kode: z.string(), nama: z.string() });
export type AkunRingkas = z.infer<typeof akunRingkas>;

const tagihanRow = z.object({
  id: z.number(),
  nomor_faktur: z.string(),
  pihak: z.string(),
  penjamin: z.string().nullable(),
  jenis: z.string().nullable(),
  akun: akunRingkas.nullable(),
  tanggal_faktur: z.string().nullable(),
  jatuh_tempo: z.string().nullable(),
  tanggal_bayar: z.string().nullable(),
  nilai: z.number(),
  dibayar: z.number(),
  sisa: z.number(),
  status: z.string(),
  status_persetujuan: z.string(),
  catatan: z.string().nullable(),
});
export type TagihanRow = z.infer<typeof tagihanRow>;

/** Totals for the WHOLE filtered set, not the page on screen. Arrears and overpayments stay apart (D78). */
const tagihanTotals = {
  jumlah: z.number(),
  halaman: z.number(),
  per_halaman: z.number(),
  total_nilai: z.number(),
  total_dibayar: z.number(),
  total_sisa: z.number(),
  total_kelebihan_bayar: z.number(),
  baris: z.array(tagihanRow),
};

const receivablesSchema = z.object({ ...tagihanTotals, cakupan: ageingCoverage.nullable() });
export type Receivables = z.infer<typeof receivablesSchema>;

const payablesSchema = z.object({ ...tagihanTotals, cakupan: ageingPayableCoverage.nullable() });
export type Payables = z.infer<typeof payablesSchema>;

export type TagihanStatus = 'unpaid' | 'partial' | 'paid';

export interface TagihanQuery {
  halaman?: number;
  per_halaman?: number;
  status?: TagihanStatus | '';
  account_id?: number;
  q?: string;
}

/** Undefined params are dropped by liveGet, so an empty filter simply does not travel. */
function tagihanParams(query: TagihanQuery): Record<string, string | number | undefined> {
  return {
    halaman: query.halaman,
    per_halaman: query.per_halaman,
    status: query.status === '' ? undefined : query.status,
    account_id: query.account_id,
    q: query.q === '' ? undefined : query.q,
  };
}

export async function getReceivables(query: TagihanQuery = {}): Promise<Receivables> {
  return parse(receivablesSchema, await liveGet('/accounting/piutang', tagihanParams(query)));
}

export async function getPayables(query: TagihanQuery = {}): Promise<Payables> {
  return parse(payablesSchema, await liveGet('/accounting/hutang', tagihanParams(query)));
}

/* ------------------------------------------------------------------ mappings: penjamin and debitur ----- */

/**
 * One payer and the REVENUE accounts its billing is recognised in — 4.101, 4.201 and their neighbours, not
 * the 1.14x receivable accounts. Inpatient and outpatient are mapped apart because the hospital earns them
 * apart.
 *
 * In capitals because this file said "receivable" until 30 December 2026 and the wrong word reached the
 * screen. Payer maps to revenue; debtor maps to receivable.
 *
 * A null account means nobody has decided yet. `sudah_diputuskan` says whether anyone ever looked, and the
 * two must stay distinguishable on screen: "no account" and "decided there is none" are different answers.
 */
const payerMapping = z.object({
  kd_pj: z.string(),
  nama: z.string(),
  akun_ranap: akunRingkas.nullable(),
  akun_ralan: akunRingkas.nullable(),
  sudah_diputuskan: z.boolean(),
  diputuskan_pada: z.string().nullable(),
  catatan: z.string().nullable(),
});
export type PayerMapping = z.infer<typeof payerMapping>;

const payerMappingsSchema = z.object({
  jumlah: z.number(),
  belum_diputuskan: z.number(),
  baris: z.array(payerMapping),
});
export type PayerMappings = z.infer<typeof payerMappingsSchema>;

/**
 * One debtor name and the account its receivables are posted to.
 *
 * Names are kept verbatim and never merged (D71): two spellings are two debtors until Keuangan says
 * otherwise. `sisa_piutang` is zero for a name whose invoices are all settled, which is not the same as never
 * having had any — the mapping still has to be decided for the next invoice.
 */
const debtorMapping = z.object({
  nama: z.string(),
  akun: akunRingkas.nullable(),
  sudah_diputuskan: z.boolean(),
  diputuskan_pada: z.string().nullable(),
  catatan: z.string().nullable(),
  sisa_piutang: z.number(),
});
export type DebtorMapping = z.infer<typeof debtorMapping>;

/**
 * Three counts with three jobs: `jumlah` follows the filter because it decides the pages, `total` and
 * `belum_diputuskan` do not, because they answer "how many are still waiting for someone".
 */
const debtorMappingsSchema = z.object({
  jumlah: z.number(),
  total: z.number(),
  belum_diputuskan: z.number(),
  halaman: z.number(),
  per_halaman: z.number(),
  baris: z.array(debtorMapping),
});
export type DebtorMappings = z.infer<typeof debtorMappingsSchema>;

export async function getPayerMappings(): Promise<PayerMappings> {
  return parse(payerMappingsSchema, await liveGet('/accounting/pemetaan/penjamin'));
}

export async function getDebtorMappings(query: {
  halaman?: number;
  belum_diputuskan?: boolean;
}): Promise<DebtorMappings> {
  return parse(
    debtorMappingsSchema,
    await liveGet('/accounting/pemetaan/debitur', {
      halaman: query.halaman,
      // Sent only when asked for: the endpoint refuses a value it cannot read rather than guessing false.
      belum_diputuskan: query.belum_diputuskan ? '1' : undefined,
    }),
  );
}

/* ------------------------------------------------------------------ accounting periods ----------------- */

/**
 * One accounting month and whether anything may still be posted into it.
 *
 * `status` is the authority, and it has THREE values: a closing that has only been SUBMITTED already stops
 * posting, so `terkunci` is true while `dikunci_pada` is still null. Reading `terkunci` alone calls a period
 * that is waiting for approval "closed", and reads the null date as missing data when the null is the signal.
 * The accounting model decides this from `locked_by`, which never crosses the boundary because it is a
 * person's name — so the decision is sent, not re-derived here.
 *
 * Dates, never names: who locked a period, who sent a closing back and why all stay in the accounting
 * application. `closing_ditolak` says a closing was returned; what was wrong with it is read there.
 */
const periodState = z.object({
  tahun: z.number(),
  bulan: z.number(),
  periode: z.string(),
  terkunci: z.boolean(),
  status: z.enum(['open', 'pending_approval', 'locked']),
  dikunci_pada: z.string().nullable(),
  closing_diajukan_pada: z.string().nullable(),
  closing_ditolak: z.boolean(),
});
export type PeriodState = z.infer<typeof periodState>;

/**
 * A month with no row is NOT an open month. Periods are born when the first journal arrives (accounting
 * decision D52), so a gap means no journal ever reached that month — a different fact, and the more
 * alarming of the two for a month that has already passed.
 */
const periodStatesSchema = z.object({ jumlah: z.number(), baris: z.array(periodState) });
export type PeriodStates = z.infer<typeof periodStatesSchema>;

export async function getPeriods(): Promise<PeriodStates> {
  return parse(periodStatesSchema, await liveGet('/accounting/periode'));
}
