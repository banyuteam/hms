import { StatusPill } from '@/components/StatusPill';
import { RecordSearch } from '@/features/emr/components/RecordSearch';
import { HOME_CARDS, windowIcon, windowTitle } from '@/features/workspace/windowMeta';
import { useNow } from '@/lib/useNow';
import { dayPart, formatLongDate } from '@/locales/format';
import { useI18n } from '@/locales/I18nProvider';
import { useAssistantActions } from '@/state/assistant';
import { PERMISSIONS } from '@/features/iam/iamApi';
import { TARIFF_PERMISSION } from '@/features/tariffs/tariffApi';
import { ACCOUNTING_PERMISSIONS } from '@/features/accounting/accountingApi';
import { displayName, useAuth, usePermission, useRole, useRoleLabelKey } from '@/state/auth';
import { useHome, useHomeActions } from '@/state/home';
import { ModuleCard } from './ModuleCard';

const overline = 'type-overline mt-0 mb-12 text-ink-muted uppercase';

/**
 * Home: search first (name / MRN / no_rawat), four task cards ("Open": no edits are saved yet), the AI assistant card, and the records
 * already open in this session (from the window state, in memory only — nothing stored).
 */
export function Home() {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const role = useRole();
  const roleLabel = useRoleLabelKey();
  // UI hint only: hms_services authorizes every IAM request.
  const canAdminister = usePermission(PERMISSIONS.usersRead);
  const canReadTariffs = usePermission(TARIFF_PERMISSION);
  const { windows } = useHome();
  const { open, activate } = useHomeActions();
  const { setMode: setAssistant } = useAssistantActions();
  const now = useNow(60_000);
  const name = user ? displayName(user, t) : '';
  const openRecords = windows.filter((w) => w.params.mrn || w.params.norawat);
  const canNeraca = usePermission(ACCOUNTING_PERMISSIONS.neraca);
  const canLabaRugi = usePermission(ACCOUNTING_PERMISSIONS.labaRugi);
  const canAccounting = canNeraca || canLabaRugi;
  const canChart = usePermission(ACCOUNTING_PERMISSIONS.akun);
  const canBilling = usePermission(ACCOUNTING_PERMISSIONS.billing);
  const canBanding = usePermission(ACCOUNTING_PERMISSIONS.banding);
  const canAging = usePermission(ACCOUNTING_PERMISSIONS.aging);
  const canPembantu = usePermission(ACCOUNTING_PERMISSIONS.pembantu);
  const canPiutang = usePermission(ACCOUNTING_PERMISSIONS.piutang);
  const canHutang = usePermission(ACCOUNTING_PERMISSIONS.hutang);
  const canPetaPenjamin = usePermission(ACCOUNTING_PERMISSIONS.pemetaanPenjamin);
  const canPetaDebitur = usePermission(ACCOUNTING_PERMISSIONS.pemetaanDebitur);
  const canPeriode = usePermission(ACCOUNTING_PERMISSIONS.periode);

  return (
    <div className="@container">
      <div className="mx-auto flex w-[min(var(--hms-size-home-content),100%)] flex-col gap-32 px-24 py-48 cq-compact:gap-24 cq-compact:px-16 cq-compact:py-24">
        <header className="flex items-start justify-between gap-16 cq-compact:flex-col">
          <div>
            <h1 className="type-title-lg mt-0 mb-4">
              {t('home.greeting', { part: dayPart(now), name })}
            </h1>
            <p className="m-0 text-ink-muted">{formatLongDate(now, locale)}</p>
          </div>
          <StatusPill status={role === 'doctor' ? 'info' : 'neutral'}>{t(roleLabel)}</StatusPill>
        </header>

        <section aria-labelledby="home-search" className="flex flex-col">
          <h2 id="home-search" className={overline}>
            {t('emr.home.find')}
          </h2>
          <RecordSearch
            patients
            label={t('emr.search.labelAny')}
            onPick={(pick) =>
              pick.type === 'patient'
                ? open('emr-profile', { mrn: pick.hit.mrn })
                : open('emr-records', { norawat: pick.item.no_rawat })
            }
          />
        </section>

        <section aria-labelledby="home-start">
          <h2 id="home-start" className={overline}>
            {t('emr.home.start')}
          </h2>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(var(--hms-size-card-min),1fr))] gap-16 p-0">
            {HOME_CARDS.map((c) => (
              <li key={c.kind}>
                <ModuleCard
                  icon={windowIcon(c.kind)}
                  title={t(`emr.${c.key}.title`)}
                  description={t(`emr.${c.key}.desc`)}
                  shortcut={c.shortcut}
                  verb={t('emr.home.verbOpen')}
                  onOpen={() => open(c.kind)}
                />
              </li>
            ))}
            <li className="col-span-full">
              <ModuleCard
                icon="assistant"
                tone="ai"
                layout="row"
                title={t('emr.ai.title')}
                description={t('emr.ai.homeDesc')}
                verb={t('emr.ai.openPanel')}
                onOpen={() => setAssistant('docked')}
              />
            </li>
          </ul>
        </section>

        {/*
          Every card below must be named here. A card is rendered inside this section, so a permission that is
          missing from this condition hides a screen the user is allowed to open — silently, with no error and
          nothing to notice. Aging and Buku Pembantu were in that position until 30 December 2026.
        */}
        {(canReadTariffs ||
          canAccounting ||
          canChart ||
          canBilling ||
          canBanding ||
          canAging ||
          canPembantu ||
          canPiutang ||
          canHutang ||
          canPetaPenjamin ||
          canPetaDebitur ||
          canPeriode) && (
          <section aria-labelledby="home-finance">
            <h2 id="home-finance" className={overline}>
              {t('tariff.home.section')}
            </h2>
            <div className="flex flex-col gap-16">
              {canReadTariffs && (
                <ModuleCard
                  icon={windowIcon('tariffs')}
                  layout="row"
                  title={t('tariff.title')}
                  description={t('tariff.home.desc')}
                  verb={t('tariff.home.open')}
                  onOpen={() => open('tariffs')}
                />
              )}
              {canAccounting && (
                <ModuleCard
                  icon={windowIcon('accounting')}
                  layout="row"
                  title={t('accounting.title')}
                  description={t('accounting.home.desc')}
                  verb={t('accounting.home.open')}
                  onOpen={() => open('accounting')}
                />
              )}
              {canChart && (
                <ModuleCard
                  icon={windowIcon('accounting-chart')}
                  layout="row"
                  title={t('chart.title')}
                  description={t('chart.home.desc')}
                  verb={t('chart.home.open')}
                  onOpen={() => open('accounting-chart')}
                />
              )}
              {canBilling && (
                <ModuleCard
                  icon={windowIcon('accounting-billing')}
                  layout="row"
                  title={t('billingReg.title')}
                  description={t('billingReg.home.desc')}
                  verb={t('billingReg.home.open')}
                  onOpen={() => open('accounting-billing')}
                />
              )}
              {canBanding && (
                <ModuleCard
                  icon={windowIcon('accounting-banding')}
                  layout="row"
                  title={t('banding.title')}
                  description={t('banding.home.desc')}
                  verb={t('banding.home.open')}
                  onOpen={() => open('accounting-banding')}
                />
              )}
              {canAging && (
                <ModuleCard
                  icon={windowIcon('accounting-aging')}
                  layout="row"
                  title={t('aging.title')}
                  description={t('aging.home.desc')}
                  verb={t('aging.home.open')}
                  onOpen={() => open('accounting-aging')}
                />
              )}
              {canPembantu && (
                <ModuleCard
                  icon={windowIcon('accounting-subsidiary')}
                  layout="row"
                  title={t('pembantu.title')}
                  description={t('pembantu.home.desc')}
                  verb={t('pembantu.home.open')}
                  onOpen={() => open('accounting-subsidiary')}
                />
              )}
              {canPiutang && (
                <ModuleCard
                  icon={windowIcon('accounting-receivables')}
                  layout="row"
                  title={t('piutang.title')}
                  description={t('piutang.home.desc')}
                  verb={t('piutang.home.open')}
                  onOpen={() => open('accounting-receivables')}
                />
              )}
              {canHutang && (
                <ModuleCard
                  icon={windowIcon('accounting-payables')}
                  layout="row"
                  title={t('hutang.title')}
                  description={t('hutang.home.desc')}
                  verb={t('hutang.home.open')}
                  onOpen={() => open('accounting-payables')}
                />
              )}
              {canPetaPenjamin && (
                <ModuleCard
                  icon={windowIcon('accounting-payer-mapping')}
                  layout="row"
                  title={t('pemetaanPenjamin.title')}
                  description={t('pemetaanPenjamin.home.desc')}
                  verb={t('pemetaanPenjamin.home.open')}
                  onOpen={() => open('accounting-payer-mapping')}
                />
              )}
              {canPetaDebitur && (
                <ModuleCard
                  icon={windowIcon('accounting-debtor-mapping')}
                  layout="row"
                  title={t('pemetaanDebitur.title')}
                  description={t('pemetaanDebitur.home.desc')}
                  verb={t('pemetaanDebitur.home.open')}
                  onOpen={() => open('accounting-debtor-mapping')}
                />
              )}
              {canPeriode && (
                <ModuleCard
                  icon={windowIcon('accounting-periods')}
                  layout="row"
                  title={t('periode.title')}
                  description={t('periode.home.desc')}
                  verb={t('periode.home.open')}
                  onOpen={() => open('accounting-periods')}
                />
              )}
            </div>
          </section>
        )}
        {canAdminister && (
          <section aria-labelledby="home-admin">
            <h2 id="home-admin" className={overline}>
              {t('iam.home.section')}
            </h2>
            <ModuleCard
              icon={windowIcon('iam-admin')}
              layout="row"
              title={t('iam.title')}
              description={t('iam.home.desc')}
              verb={t('iam.home.open')}
              onOpen={() => open('iam-admin')}
            />
          </section>
        )}

        {openRecords.length > 0 && (
          <section aria-labelledby="home-open">
            <h2 id="home-open" className={overline}>
              {t('emr.home.open')}
            </h2>
            <ul className="m-0 flex list-none flex-wrap gap-8 p-0">
              {openRecords.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    className="type-body cursor-pointer rounded-full border border-line bg-surface px-12 py-6 text-ink-secondary [font-variant-numeric:tabular-nums] hover:bg-selected hover:text-ink-link focus-visible:focus-ring"
                    onClick={() => activate(w.id)}
                  >
                    {windowTitle(t, w)}
                  </button>
                </li>
              ))}
            </ul>
            <p className="type-caption mt-8 mb-0 text-ink-muted">{t('emr.home.openNote')}</p>
          </section>
        )}
      </div>
    </div>
  );
}
