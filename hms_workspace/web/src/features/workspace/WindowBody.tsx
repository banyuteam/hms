import { DiagnosticsWindow } from '@/features/emr/windows/DiagnosticsWindow';
import { EncounterWindow } from '@/features/emr/windows/EncounterWindow';
import { ProfileWindow } from '@/features/emr/windows/ProfileWindow';
import { RecordsWindow } from '@/features/emr/windows/RecordsWindow';
import { ViewerWindow } from '@/features/emr/windows/ViewerWindow';
import { AccessWindow } from '@/features/iam/AccessWindow';
import { TariffWindow } from '@/features/tariffs/TariffWindow';
import { AccountingWindow } from '@/features/accounting/AccountingWindow';
import { AgingWindow } from '@/features/accounting/AgingWindow';
import { BandingBillingWindow } from '@/features/accounting/BandingBillingWindow';
import { DebtorMappingWindow, PayerMappingWindow } from '@/features/accounting/MappingWindow';
import { PeriodsWindow } from '@/features/accounting/PeriodsWindow';
import { RegisterWindow } from '@/features/accounting/RegisterWindow';
import { SubsidiaryWindow } from '@/features/accounting/SubsidiaryWindow';
import { BillingWindow } from '@/features/accounting/BillingWindow';
import { ChartOfAccountsWindow } from '@/features/accounting/ChartOfAccountsWindow';
import { WindowOpenerProvider, type WindowState } from '@/state/home';
import { WindowIdProvider } from './windowGuard';

/** Content of one window. `key={win.id}` resets local state when a window is pointed at another record. */
export function WindowBody({ win }: { win: WindowState }) {
  return (
    <WindowIdProvider id={win.id}>
      <WindowOpenerProvider id={win.id}>
        <Content win={win} />
      </WindowOpenerProvider>
    </WindowIdProvider>
  );
}

function Content({ win }: { win: WindowState }) {
  const { mrn, norawat, item } = win.params;
  switch (win.kind) {
    case 'emr-profile':
      return <ProfileWindow key={win.id} winId={win.id} mrn={mrn} />;
    case 'emr-records':
      return <RecordsWindow key={win.id} winId={win.id} norawat={norawat} />;
    case 'emr-encounter':
      return <EncounterWindow key={win.id} winId={win.id} norawat={norawat} />;
    case 'emr-diagnostics':
      return <DiagnosticsWindow key={win.id} winId={win.id} norawat={norawat} />;
    case 'lab':
    case 'radiology':
    case 'billing':
    case 'prescription':
      return (
        <ViewerWindow key={win.id} winId={win.id} kind={win.kind} norawat={norawat} item={item} />
      );
    case 'iam-admin':
      return <AccessWindow key={win.id} winId={win.id} />;
    case 'tariffs':
      return <TariffWindow key={win.id} winId={win.id} />;
    case 'accounting':
      return <AccountingWindow key={win.id} />;
    case 'accounting-chart':
      return <ChartOfAccountsWindow key={win.id} />;
    case 'accounting-billing':
      return <BillingWindow key={win.id} />;
    case 'accounting-banding':
      return <BandingBillingWindow key={win.id} />;
    case 'accounting-aging':
      return <AgingWindow key={win.id} />;
    case 'accounting-subsidiary':
      return <SubsidiaryWindow key={win.id} />;
    case 'accounting-receivables':
      return <RegisterWindow key={win.id} kind="receivable" />;
    case 'accounting-payables':
      return <RegisterWindow key={win.id} kind="payable" />;
    case 'accounting-payer-mapping':
      return <PayerMappingWindow key={win.id} />;
    case 'accounting-debtor-mapping':
      return <DebtorMappingWindow key={win.id} />;
    case 'accounting-periods':
      return <PeriodsWindow key={win.id} />;
  }
}
