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
  opening_balance: z.number(),
  debit_amount: z.number(),
  credit_amount: z.number(),
  closing_balance: z.number(),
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