import { queryOptions, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/errors';
import { AppText } from '@/components/ui/app-text';
import { Badge, STATUS_TONE } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, SectionLabel } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Screen } from '@/components/ui/screen';
import { api } from '@/features/auth/session';
import { longDate, rupees } from '@/features/billing/api';
import { colors, radius, space } from '@/theme/tokens';

import type { JobType } from './job-type';

// ---------- API (D-047) ----------

type Outcome = 'COMPLETED' | 'NEEDS_FOLLOW_UP' | 'NOT_COMPLETED';
export type SiteVisit = {
  jobId: string;
  jobNumber: number;
  status: string;
  date: string | null;
  team: string | null;
  outcome: Outcome | null;
  note: string | null;
  stoppedAt: string | null;
  materials: { name: string; qty: number; unit: string; rate: number }[];
  parts: { name: string; qty: number }[];
};
export type Site = {
  rootJobId: string;
  jobType: JobType;
  customerId: string;
  siteId: string;
  customer: { id: string; name: string; phone: string } | null;
  address: string | null;
  bill: { id: string; number: string } | null;
  visits: SiteVisit[];
  stoppedAt: string | null;
  materials: { name: string; unit: string; rate: number; qty: number; amount: number }[];
  units: {
    id: string;
    type: string;
    brand: string | null;
    model: string | null;
    locationLabel: string | null;
    unitNumber: string | null;
    serialNumber: string | null;
    outdoorSerialNumber: string | null;
  }[];
  checklist: {
    id: string;
    section: string;
    text: string;
    blanks: number;
    done: null | { date: string | null; team: string | null; jobNumber: number; values: string[] };
  }[];
};

export const useSite = (jobId: string) =>
  queryOptions({ queryKey: ['jobs', jobId, 'site'], queryFn: () => api.get<Site>(`/jobs/${jobId}/site`) });

/** "2.5" not "2.5000"; whole numbers stay whole. */
export const qtyText = (qty: number) => String(Math.round(qty * 1000) / 1000);

/** Items in order, grouped under their section (first appearance order). */
export function bySection<T extends { section: string }>(items: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const it of items) groups.set(it.section, [...(groups.get(it.section) ?? []), it]);
  return [...groups.entries()];
}

const OUTCOME_TONE = { COMPLETED: 'ok', NEEDS_FOLLOW_UP: 'warn', NOT_COMPLETED: 'bad' } as const;

// ---------- Screen ----------

/**
 * One view of a multi-day site (D-047): every visit added up — date, team, work,
 * where it stopped — the materials with prices, unit serials and the checklist,
 * and the bill made from the site total.
 */
export function SiteScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const site = useQuery(useSite(id));

  if (site.isPending) return <ActivityIndicator style={styles.flex} color={colors.teal} />;
  if (site.isError) {
    return (
      <Screen>
        <AppText color={colors.bad}>{errorMessage(t, site.error)}</AppText>
      </Screen>
    );
  }
  const s = site.data;
  const lastDone = [...s.visits].reverse().find((v) => v.status === 'COMPLETED');
  const total = s.materials.reduce((sum, m) => sum + m.amount, 0);
  const missing = s.units.filter((u) => !u.serialNumber).length;
  const doneSteps = s.checklist.filter((c) => c.done).length;

  const footer = s.bill ? (
    <Button
      size="large"
      icon="receipt-text-outline"
      label={t('uiSiteOwner.openBill', { number: s.bill.number })}
      onPress={() => router.push({ pathname: '/bills/[id]', params: { id: s.bill!.id } })}
    />
  ) : (
    <>
      {!lastDone ? (
        <AppText variant="support" color={colors.slate}>
          {t('uiSiteOwner.noCompleted')}
        </AppText>
      ) : null}
      <Button
        size="large"
        icon="receipt-text-outline"
        label={t('uiSiteOwner.makeBill')}
        disabled={!lastDone}
        onPress={() => lastDone && router.push({ pathname: '/bills/new', params: { jobId: lastDone.jobId } })}
      />
    </>
  );

  return (
    <Screen footer={footer}>
      {/* Header: who, where, how many visits, where the work stopped. */}
      <Card>
        <AppText variant="section">{s.customer?.name ?? ''}</AppText>
        {s.address ? (
          <AppText variant="support" color={colors.slate}>
            {s.address}
          </AppText>
        ) : null}
        <AppText variant="support" color={colors.slate}>
          {[t(`jobs.types.${s.jobType}`), t('uiSiteOwner.visits', { count: s.visits.length })].join(' · ')}
        </AppText>
      </Card>
      {s.stoppedAt ? (
        <Card tone="warm">
          <SectionLabel color={colors.warn}>{t('uiSiteOwner.lastStopped')}</SectionLabel>
          <AppText variant="section" testID="last-stopped">
            {s.stoppedAt}
          </AppText>
        </Card>
      ) : null}

      <SectionLabel>{t('uiSiteOwner.visitsSection')}</SectionLabel>
      {s.visits.map((v) => (
        <Card
          key={v.jobId}
          onPress={() => router.push({ pathname: '/jobs/[id]', params: { id: v.jobId } })}
          accessibilityLabel={`#${v.jobNumber}, ${v.date ? longDate(v.date) : t('jobs.noDate')}`}
        >
          <View style={styles.between}>
            <AppText variant="support" color={colors.slate} style={styles.flex}>
              {[`#${v.jobNumber}`, v.date ? longDate(v.date) : t('jobs.noDate'), v.team ?? t('uiOwner.noTeamYet')].join(' · ')}
            </AppText>
            {v.outcome ? (
              <Badge label={t(`jobs.outcome.${v.outcome}`)} tone={OUTCOME_TONE[v.outcome]} />
            ) : (
              <Badge label={t(`jobs.status.${v.status}`)} tone={STATUS_TONE[v.status] ?? 'grey'} />
            )}
          </View>
          {v.note ? <AppText>{v.note}</AppText> : null}
          {v.stoppedAt ? (
            <AppText weight="semibold" color={colors.warn}>
              {t('uiSiteOwner.stoppedAt')}: {v.stoppedAt}
            </AppText>
          ) : null}
          {v.materials.length || v.parts.length ? (
            <AppText variant="support" color={colors.slate}>
              {[...v.materials.map((m) => `${m.name} ${qtyText(m.qty)} ${m.unit}`), ...v.parts.map((p) => `${p.name} × ${p.qty}`)].join(', ')}
            </AppText>
          ) : null}
        </Card>
      ))}

      <Card>
        <AppText variant="section">{t('uiSiteOwner.materialsSection')}</AppText>
        {s.materials.length ? (
          <>
            <View style={[styles.tableRow, styles.tableHead]}>
              <AppText variant="small" color={colors.muted} style={styles.colName}>
                {t('uiSiteOwner.colItem')}
              </AppText>
              <AppText variant="small" color={colors.muted} style={styles.colNum}>
                {t('uiSiteOwner.colQty')}
              </AppText>
              <AppText variant="small" color={colors.muted} style={styles.colNum}>
                {t('uiSiteOwner.colRate')}
              </AppText>
              <AppText variant="small" color={colors.muted} style={styles.colNum}>
                {t('uiSiteOwner.colAmount')}
              </AppText>
            </View>
            {s.materials.map((m) => (
              <View key={`${m.name}|${m.unit}|${m.rate}`} style={styles.tableRow}>
                <AppText variant="support" style={styles.colName}>
                  {m.name}
                </AppText>
                <AppText variant="support" style={styles.colNum}>
                  {`${qtyText(m.qty)} ${m.unit}`}
                </AppText>
                <AppText variant="support" color={colors.slate} style={styles.colNum}>
                  {rupees(m.rate)}
                </AppText>
                <AppText variant="support" weight="semibold" style={styles.colNum}>
                  {rupees(m.amount)}
                </AppText>
              </View>
            ))}
            <View style={[styles.between, styles.totalRow]}>
              <AppText weight="semibold">{t('uiSiteOwner.total')}</AppText>
              <AppText variant="section" testID="materials-total">
                {rupees(total)}
              </AppText>
            </View>
          </>
        ) : (
          <AppText variant="support" color={colors.slate}>
            {t('uiSiteOwner.noMaterials')}
          </AppText>
        )}
      </Card>

      <Card>
        <View style={styles.between}>
          <AppText variant="section" style={styles.flex}>
            {t('uiSiteOwner.unitsSection')}
          </AppText>
          {s.units.length ? (
            <Badge
              label={missing ? t('uiSiteOwner.missingSerials', { count: missing }) : t('uiSiteOwner.allSerials')}
              tone={missing ? 'warn' : 'ok'}
            />
          ) : null}
        </View>
        {s.units.length ? (
          <AppText variant="small" color={colors.muted}>
            {t('uiSiteOwner.tapUnit')}
          </AppText>
        ) : (
          <AppText variant="support" color={colors.slate}>
            {t('uiSiteOwner.noUnits')}
          </AppText>
        )}
        {s.units.map((u) => (
          <Pressable
            key={u.id}
            accessibilityRole="button"
            accessibilityLabel={[u.unitNumber, u.locationLabel, t(`customers.acTypes.${u.type}`)].filter(Boolean).join(', ')}
            onPress={() =>
              router.push({
                pathname: '/customers/[id]/ac',
                params: {
                  id: s.customerId,
                  siteId: s.siteId,
                  acId: u.id,
                  // The customer page does not carry these two; the form starts from them.
                  ...(u.unitNumber ? { unitNumber: u.unitNumber } : {}),
                  ...(u.outdoorSerialNumber ? { outdoorSerial: u.outdoorSerialNumber } : {}),
                },
              })
            }
            style={({ pressed }) => [styles.unit, pressed && styles.pressed]}
          >
            <AppText weight="semibold">
              {[u.unitNumber, t(`customers.acTypes.${u.type}`), u.brand, u.locationLabel].filter(Boolean).join(' · ')}
            </AppText>
            <Serial label={t('uiSiteOwner.indoorSerial')} value={u.serialNumber} />
            <Serial label={t('uiSiteOwner.outdoorSerial')} value={u.outdoorSerialNumber} />
          </Pressable>
        ))}
      </Card>

      <Card>
        <View style={styles.between}>
          <AppText variant="section" style={styles.flex}>
            {t('uiSiteOwner.checklistSection')}
          </AppText>
          {s.checklist.length ? (
            <Badge
              label={t('uiSiteOwner.progress', { done: doneSteps, total: s.checklist.length })}
              tone={doneSteps === s.checklist.length ? 'ok' : 'info'}
            />
          ) : null}
        </View>
        {s.checklist.length ? null : (
          <AppText variant="support" color={colors.slate}>
            {t('uiSiteOwner.noChecklist')}
          </AppText>
        )}
        {bySection(s.checklist).map(([section, steps]) => (
          <View key={section} style={styles.group}>
            <SectionLabel>{section}</SectionLabel>
            {steps.map((c) => (
              <View key={c.id} style={styles.step}>
                <Icon
                  name={c.done ? 'check-circle' : 'circle-outline'}
                  size={22}
                  color={c.done ? colors.ok : colors.line2}
                />
                <View style={styles.flex}>
                  <AppText color={c.done ? colors.ink : colors.slate}>{c.text}</AppText>
                  {c.done ? (
                    <AppText variant="small" color={colors.slate}>
                      {[
                        c.done.values.length ? c.done.values.join(', ') : null,
                        c.done.date ? longDate(c.done.date) : null,
                        c.done.team,
                        `#${c.done.jobNumber}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </AppText>
                  ) : (
                    <AppText variant="small" weight="semibold" color={colors.warn}>
                      {t('uiSiteOwner.pending')}
                    </AppText>
                  )}
                </View>
              </View>
            ))}
          </View>
        ))}
      </Card>
    </Screen>
  );
}

function Serial({ label, value }: { label: string; value: string | null }) {
  const { t } = useTranslation();
  return (
    <View style={styles.between}>
      <AppText variant="support" color={colors.slate}>
        {label}
      </AppText>
      <AppText variant="support" weight={value ? 'semibold' : 'regular'} color={value ? colors.ink : colors.warn}>
        {value ?? t('uiSiteOwner.notNoted')}
      </AppText>
    </View>
  );
}

/** Row on the job page that opens the site diary. */
export function SiteDiaryLink({ jobId }: { jobId: string }) {
  const { t } = useTranslation();
  return (
    <Card onPress={() => router.push({ pathname: '/jobs/[id]/site', params: { id: jobId } })} accessibilityLabel={t('uiSiteOwner.title')}>
      <View style={styles.linkRow}>
        <Icon name="notebook-outline" size={24} color={colors.teal} />
        <View style={styles.flex}>
          <AppText weight="semibold">{t('uiSiteOwner.title')}</AppText>
          <AppText variant="support" color={colors.slate}>
            {t('uiSiteOwner.openHint')}
          </AppText>
        </View>
        <Icon name="chevron-right" size={24} color={colors.muted} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  tableRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs, paddingVertical: space.xs },
  tableHead: { borderBottomWidth: 1, borderBottomColor: colors.rowLine },
  colName: { flex: 2 },
  colNum: { flex: 1, textAlign: 'right' },
  totalRow: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space.sm },
  unit: { minHeight: 48, gap: 2, padding: space.md, borderRadius: radius.md, backgroundColor: colors.soft },
  pressed: { backgroundColor: colors.tealTint },
  group: { gap: space.xs },
  step: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', paddingVertical: space.xs },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48 },
});
