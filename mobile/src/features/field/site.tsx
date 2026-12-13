import { randomUUID } from 'expo-crypto';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Card, SectionLabel } from '@/components/ui/card';
import { ChoiceChips } from '@/components/ui/choice-chips';
import { Icon } from '@/components/ui/icon';
import { TextField } from '@/components/ui/text-field';
import { useLanguage } from '@/localization/i18n';
import type { Language } from '@/localization/languages';
import { colors, radius, space, touch } from '@/theme/tokens';

import { rupees, shortDate, UNIT_TYPES, type CheckItem, type Site, type SiteUnit, type SiteVisit, type UnitPayload, type UnitType } from './data';

// ---------- Site diary on the technician's phone (D-047) ----------

/** "Done Sat, 21 Nov · Team A · 40 psi, 24 h" for a checklist step done on an earlier (or this) visit. */
export function doneLine(item: CheckItem, language: Language): string {
  if (!item.done) return '';
  const values = item.done.values.filter((v) => v.trim()).join(', ');
  return [item.done.date ? shortDate(item.done.date, language) : null, item.done.team, `#${item.done.jobNumber}`, values || null]
    .filter(Boolean)
    .join(' · ');
}

/**
 * One label per "___" in a checklist step, from the words around it:
 * "Pressure test at ___ psi for ___ hours" → ["test at ___ psi", "psi for ___ hours"].
 */
export function blankLabels(text: string, blanks: number, fallback: (n: number) => string): string[] {
  const parts = text.split(/_{3,}/);
  return Array.from({ length: blanks }, (_, i) => {
    const before = (parts[i] ?? '').trim().split(/\s+/).filter(Boolean).slice(-2).join(' ');
    const after = (parts[i + 1] ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join(' ');
    return before || after ? `${before} ___ ${after}`.trim() : fallback(i + 1);
  });
}

/** Checklist steps in their sections, in the owner's order. */
export function bySection(items: CheckItem[]): [string, CheckItem[]][] {
  const out = new Map<string, CheckItem[]>();
  for (const i of items) out.set(i.section, [...(out.get(i.section) ?? []), i]);
  return [...out.entries()];
}

function outcomeLabel(t: TFunction, v: SiteVisit): string | null {
  if (v.outcome === 'COMPLETED') return t('field.done');
  if (v.outcome === 'NEEDS_FOLLOW_UP') return t('field.again');
  if (v.outcome === 'NOT_COMPLETED') return t('field.couldnt');
  return null;
}

/**
 * Site card (job page, helper's card): where the last team stopped (the
 * next team starts here), the visits, checklist progress and the steps.
 * Read only; prices only when the server sent them (seniors).
 */
export function SiteCard({ site, jobId }: { site: Site; jobId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [open, setOpen] = useState(false);
  const total = site.checklist.length;
  const done = site.checklist.filter((c) => c.done).length;
  const materials = site.materials ?? [];
  const materialsTotal = materials.reduce((s, m) => s + m.amount, 0);

  return (
    <View style={styles.wrap}>
      <Card tone="warm">
        <SectionLabel color={colors.warn}>{t('uiSiteField.lastStopped')}</SectionLabel>
        {site.stoppedAt ? (
          <>
            <AppText variant="section" testID="site-stopped-at">
              {site.stoppedAt}
            </AppText>
            <AppText variant="support" color={colors.slate}>
              {t('uiSiteField.startHere')}
            </AppText>
          </>
        ) : (
          <AppText color={colors.slate}>{t('uiSiteField.noStopYet')}</AppText>
        )}
      </Card>

      <Card>
        <SectionLabel>{`${t('uiSiteField.title')} · ${t('uiSiteField.visits')} ${site.visits.length}`}</SectionLabel>
        {site.visits.map((v, i) => {
          const mine = v.jobId === jobId;
          return (
            <View key={v.jobId} style={[styles.visit, i < site.visits.length - 1 && styles.divider]}>
              <View style={styles.between}>
                <AppText weight="semibold" style={styles.flex}>
                  {[v.date ? shortDate(v.date, language) : null, v.team, `#${v.jobNumber}`].filter(Boolean).join(' · ')}
                </AppText>
                {mine ? (
                  <AppText variant="small" weight="bold" color={colors.tealTintText}>
                    {t('uiSiteField.thisVisit')}
                  </AppText>
                ) : null}
              </View>
              {outcomeLabel(t, v) || v.stoppedAt ? (
                <AppText variant="support" color={colors.slate}>
                  {[outcomeLabel(t, v), v.stoppedAt].filter(Boolean).join(' · ')}
                </AppText>
              ) : null}
            </View>
          );
        })}
      </Card>

      {total > 0 ? (
        <Card>
          <View style={styles.between}>
            <View style={styles.flex}>
              <SectionLabel>{t('uiSiteField.checklist')}</SectionLabel>
              <AppText weight="semibold">{t('uiSiteField.stepsDone', { done, total })}</AppText>
            </View>
          </View>
          <View style={styles.bar}>
            <View style={[styles.barFill, { width: `${Math.round((done / total) * 100)}%` }]} />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            style={styles.toggle}
          >
            <AppText weight="semibold" color={colors.teal} style={styles.flex}>
              {open ? t('uiSiteField.hideChecklist') : t('uiSiteField.showChecklist')}
            </AppText>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} color={colors.teal} />
          </Pressable>
          {open ? <ChecklistList items={site.checklist} language={language} /> : null}
        </Card>
      ) : null}

      {materials.length > 0 ? (
        <Card>
          <SectionLabel>{t('uiSiteField.materialsSoFar')}</SectionLabel>
          {materials.map((m, i) => (
            <View key={`${m.name}-${m.unit}-${i}`} style={styles.between}>
              <AppText style={styles.flex}>
                {m.name} · {m.qty} {m.unit}
              </AppText>
              <AppText weight="semibold">₹{rupees(m.amount)}</AppText>
            </View>
          ))}
          <View style={styles.hr} />
          <View style={styles.between}>
            <AppText weight="semibold">{t('uiSiteField.total')}</AppText>
            <AppText weight="bold">₹{rupees(materialsTotal)}</AppText>
          </View>
        </Card>
      ) : null}
    </View>
  );
}

/** The steps by section, done ones ticked with who did them and the values typed. */
export function ChecklistList({ items, language }: { items: CheckItem[]; language: Language }) {
  const { t } = useTranslation();
  return (
    <View style={styles.list}>
      {bySection(items).map(([section, steps]) => (
        <View key={section} style={styles.list}>
          <SectionLabel>{section}</SectionLabel>
          {steps.map((c) => (
            <View key={c.id} style={styles.check}>
              <Icon name={c.done ? 'check-circle' : 'circle-outline'} size={20} color={c.done ? colors.ok : colors.line2} />
              <View style={styles.flex}>
                <AppText>{c.text}</AppText>
                <AppText variant="small" color={colors.muted}>
                  {c.done ? doneLine(c, language) : t('uiSiteField.notDoneYet')}
                </AppText>
              </View>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** "IDU-03 · Cassette" */
function unitTitle(t: TFunction, u: SiteUnit): string {
  return [u.unitNumber, t(`customers.acTypes.${u.type}`)].filter(Boolean).join(' · ');
}

/**
 * Units & serials: the site's units, each with an Edit action, and Add unit.
 * Saved as `job.unit` (seniors only; a helper sees no buttons).
 */
export function UnitsCard({
  units,
  canEdit,
  busy,
  onSave,
}: {
  units: SiteUnit[];
  canEdit: boolean;
  busy: boolean;
  onSave: (payload: UnitPayload) => void;
}) {
  const { t } = useTranslation();
  // null: closed; 'new': adding; otherwise the unit being edited.
  const [editing, setEditing] = useState<SiteUnit | 'new' | null>(null);
  return (
    <Card>
      <SectionLabel>{`${t('uiSiteField.units')} · ${units.length}`}</SectionLabel>
      {units.length === 0 ? <AppText color={colors.slate}>{t('uiSiteField.noUnits')}</AppText> : null}
      {units.map((u, i) => (
        <View key={u.id} style={[styles.unitRow, i < units.length - 1 && styles.divider]}>
          <View style={styles.flex}>
            <AppText weight="semibold">{unitTitle(t, u)}</AppText>
            {u.serialNumber ? <AppText variant="support">{t('uiSiteField.indoor', { sn: u.serialNumber })}</AppText> : null}
            {u.outdoorSerialNumber ? <AppText variant="support">{t('uiSiteField.outdoor', { sn: u.outdoorSerialNumber })}</AppText> : null}
            {u.locationLabel || u.model || u.brand ? (
              <AppText variant="support" color={colors.slate}>
                {[u.locationLabel, u.brand, u.model].filter(Boolean).join(' · ')}
              </AppText>
            ) : null}
          </View>
          {canEdit ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t('uiSiteField.edit')} ${unitTitle(t, u)}`}
              onPress={() => setEditing(u)}
              style={styles.editBtn}
            >
              <Icon name="pencil-outline" size={20} color={colors.tealTintText} />
            </Pressable>
          ) : null}
        </View>
      ))}
      {canEdit ? <Button variant="secondary" icon="plus" label={t('uiSiteField.addUnit')} onPress={() => setEditing('new')} /> : null}
      <UnitSheet
        unit={editing}
        busy={busy}
        onClose={() => setEditing(null)}
        onSave={(p) => {
          onSave(p);
          setEditing(null);
        }}
      />
    </Card>
  );
}

const trimTo = (v: string, max: number) => v.trim().slice(0, max);

/** Add or edit one unit: unit no., serials, model, location; type when adding. */
function UnitSheet({
  unit,
  busy,
  onClose,
  onSave,
}: {
  unit: SiteUnit | 'new' | null;
  busy: boolean;
  onClose: () => void;
  onSave: (payload: UnitPayload) => void;
}) {
  const { t } = useTranslation();
  const adding = unit === 'new';
  const start = unit && unit !== 'new' ? unit : null;
  const [key, setKey] = useState<string | null>(null);
  const [form, setForm] = useState({ unitNumber: '', serialNumber: '', outdoorSerialNumber: '', model: '', locationLabel: '' });
  const [type, setType] = useState<UnitType>('SPLIT');
  const [error, setError] = useState<string | null>(null);

  // Fill the boxes each time the sheet opens for another unit (state reset during render).
  const openKey = unit === null ? null : adding ? 'new' : (start?.id ?? null);
  if (openKey !== key) {
    setKey(openKey);
    setError(null);
    setType((start?.type as UnitType | undefined) ?? 'SPLIT');
    setForm({
      unitNumber: start?.unitNumber ?? '',
      serialNumber: start?.serialNumber ?? '',
      outdoorSerialNumber: start?.outdoorSerialNumber ?? '',
      model: start?.model ?? '',
      locationLabel: start?.locationLabel ?? '',
    });
  }

  const set = (k: keyof typeof form) => (v: string) => setForm({ ...form, [k]: v });
  const save = () => {
    const values: Omit<UnitPayload, 'equipmentId'> = {
      unitNumber: trimTo(form.unitNumber, 20),
      serialNumber: trimTo(form.serialNumber, 60),
      outdoorSerialNumber: trimTo(form.outdoorSerialNumber, 60),
      model: trimTo(form.model, 60),
      locationLabel: trimTo(form.locationLabel, 60),
    };
    // Send only what was typed (adding) or changed (editing).
    const payload: UnitPayload = { equipmentId: adding ? randomUUID() : (start?.id ?? '') };
    for (const k of Object.keys(values) as (keyof typeof values)[]) {
      const v = values[k] as string;
      const before = (start?.[k as keyof SiteUnit] as string | null | undefined) ?? '';
      if (adding ? v : v !== before) (payload as Record<string, string>)[k] = v;
    }
    if (adding) payload.type = type;
    if (Object.keys(payload).length <= (adding ? 2 : 1)) return setError(t('uiSiteField.unitEmpty'));
    onSave(payload);
  };

  return (
    <BottomSheet
      visible={unit !== null}
      onClose={onClose}
      title={adding ? t('uiSiteField.addUnit') : t('uiSiteField.editUnit')}
      subtitle={start ? [start.unitNumber, start.locationLabel].filter(Boolean).join(' · ') || undefined : undefined}
      footer={<Button label={t('uiSiteField.saveUnit')} icon="check" size="large" loading={busy} onPress={save} />}
    >
      {adding ? (
        <ChoiceChips
          label={t('uiSiteField.type')}
          options={UNIT_TYPES.map((u) => ({ value: u, label: t(`customers.acTypes.${u}`) }))}
          value={type}
          onChange={setType}
        />
      ) : null}
      <TextField
        label={t('uiSiteField.unitNumber')}
        placeholder={t('uiSiteField.unitNumberHint')}
        value={form.unitNumber}
        onChangeText={set('unitNumber')}
        maxLength={20}
        autoCapitalize="characters"
      />
      <TextField
        label={t('uiSiteField.indoorSerial')}
        value={form.serialNumber}
        onChangeText={set('serialNumber')}
        maxLength={60}
        autoCapitalize="characters"
      />
      <TextField
        label={t('uiSiteField.outdoorSerial')}
        value={form.outdoorSerialNumber}
        onChangeText={set('outdoorSerialNumber')}
        maxLength={60}
        autoCapitalize="characters"
      />
      <TextField label={t('uiSiteField.model')} value={form.model} onChangeText={set('model')} maxLength={60} />
      <TextField
        label={t('uiSiteField.location')}
        placeholder={t('uiSiteField.locationHint')}
        value={form.locationLabel}
        onChangeText={set('locationLabel')}
        maxLength={60}
      />
      {error ? (
        <AppText color={colors.bad} accessibilityLiveRegion="polite">
          {error}
        </AppText>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.lg },
  flex: { flex: 1 },
  list: { gap: space.sm },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  visit: { gap: 2, paddingVertical: space.sm },
  divider: { borderBottomWidth: 1, borderBottomColor: colors.rowLine },
  hr: { height: 1, backgroundColor: colors.rowLine },
  bar: { height: 8, borderRadius: radius.full, backgroundColor: colors.soft, overflow: 'hidden' },
  barFill: { height: 8, backgroundColor: colors.teal },
  toggle: { minHeight: touch.min, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  check: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: space.xs },
  unitRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  editBtn: {
    width: touch.min,
    height: touch.min,
    borderRadius: radius.md,
    backgroundColor: colors.tealTint,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
