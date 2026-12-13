import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChoiceChips, MultiChoiceChips } from '@/components/ui/choice-chips';
import { Icon } from '@/components/ui/icon';
import { TextField } from '@/components/ui/text-field';
import { useLanguage } from '@/localization/i18n';
import { colors, radius, space, touch } from '@/theme/tokens';

import { rupees, toPaise, type CheckItem, type FieldJob } from './data';
import { RadioList, Segmented, StepHeading } from './parts';
import { blankLabels, ChecklistList } from './site';

const WORK = ['CLEANED', 'GAS_FILLED', 'REPAIRED', 'PART_CHANGED', 'INSTALLED', 'CHECKED'] as const;
type Work = (typeof WORK)[number];
export type Outcome = 'COMPLETED' | 'NEEDS_FOLLOW_UP' | 'NOT_COMPLETED';
type Part = { name: string; qty: number };

export type FinishPayload = {
  outcome: Outcome;
  note?: string;
  work: { equipmentId: string; work: Work[] }[];
  parts: Part[];
  collected?: { amount: number; mode: 'CASH' | 'UPI' };
  /** Site jobs only (D-047): where this team stopped; the next team starts here. */
  stoppedAt?: string;
  /** Bought on site; rate in paise per unit actually paid. */
  materials?: Material[];
  /** Checklist steps done on this visit, one value per "___". */
  checks?: { itemId: string; values: string[] }[];
};

export type Material = { name: string; qty: number; unit: string; rate: number };
type MaterialRow = { key: number; name: string; qty: string; unit: string; rate: string };

/** Units the technician picks most; any other can be typed. */
export const MATERIAL_UNITS = ['m', 'ft', 'kg', 'pcs', 'roll', 'ltr'];

/** "12.5" → 12.5 (two decimals at most); empty, zero or invalid → null. */
export function toQty(typed: string): number | null {
  const n = Number(typed.replace(',', '.').trim());
  return typed.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** Rate typed in rupees → paise; empty is 0 (not known); invalid → null. */
function ratePaise(typed: string): number | null {
  if (!typed.trim()) return 0;
  if (Number(typed.replace(/[,\s₹]/g, '')) === 0) return 0;
  return toPaise(typed);
}

/** Parts the technician picks most (screen 29); any other name can be typed. */
export const COMMON_PARTS = ['Gas R32', 'Gas R22', 'Capacitor', 'Drain pipe', 'Copper pipe', 'Remote', 'PCB', 'Stand'];

/**
 * Finish work as numbered steps (screen 28, T4.8, D-032): work on each AC,
 * parts, note, money, result. Saved as job.complete.
 */
export function FinishForm({ job, busy, onSave }: { job: FieldJob; busy: boolean; onSave: (payload: FinishPayload) => void }) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<Outcome>('COMPLETED');
  const [work, setWork] = useState<Record<string, Work[]>>({});
  const [parts, setParts] = useState<Part[]>([]);
  const [partSheet, setPartSheet] = useState(false);
  const [money, setMoney] = useState(job.amountToCollect ? String(job.amountToCollect / 100) : '');
  const [mode, setMode] = useState<'CASH' | 'UPI'>('CASH');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const site = job.site ?? null;
  const [stoppedAt, setStoppedAt] = useState('');
  const [stoppedError, setStoppedError] = useState<string | null>(null);
  const [materials, setMaterials] = useState<MaterialRow[]>([]);
  const [nextKey, setNextKey] = useState(1);
  const [checks, setChecks] = useState<Record<string, string[]>>({});

  const filled = materials.filter((m) => m.name.trim());
  const materialTotal = filled.reduce((sum, m) => sum + Math.round((toQty(m.qty) ?? 0) * (ratePaise(m.rate) ?? 0)), 0);

  /** Site part of the payload, or an error to show. */
  const siteFields = (): { error: string } | Pick<FinishPayload, 'stoppedAt' | 'materials' | 'checks'> => {
    if (!site) return {};
    const out: Material[] = [];
    for (const m of filled) {
      const qty = toQty(m.qty);
      if (qty === null) return { error: t('uiSiteField.badQty', { name: m.name.trim() }) };
      const rate = ratePaise(m.rate);
      if (rate === null) return { error: t('uiSiteField.badRate', { name: m.name.trim() }) };
      out.push({ name: m.name.trim().slice(0, 60), qty, unit: (m.unit.trim() || 'pcs').slice(0, 12), rate });
    }
    const done: { itemId: string; values: string[] }[] = [];
    for (const item of site.checklist) {
      const values = checks[item.id];
      if (!values || item.done) continue;
      const typed = Array.from({ length: item.blanks }, (_, i) => (values[i] ?? '').trim().slice(0, 40));
      if (typed.some((v) => !v)) return { error: t('uiSiteField.fillBlanks', { step: item.text }) };
      done.push({ itemId: item.id, values: typed });
    }
    return { stoppedAt: stoppedAt.trim().slice(0, 300), materials: out, checks: done };
  };

  const submit = () => {
    if (site && !stoppedAt.trim()) {
      setStoppedError(t('uiSiteField.stoppedNeeded'));
      return setError(t('uiSiteField.stoppedNeeded'));
    }
    setStoppedError(null);
    if (outcome === 'NOT_COMPLETED' && !note.trim()) return setError(t('field.reasonNeeded'));
    const amount = toPaise(money);
    if (money.trim() && amount === null) return setError(t('field.badAmount'));
    const extra = siteFields();
    if ('error' in extra) return setError(extra.error ?? null);
    setError(null);
    onSave({
      outcome,
      ...(note.trim() ? { note: note.trim() } : {}),
      work: Object.entries(work)
        .filter(([, w]) => w.length > 0)
        .map(([equipmentId, w]) => ({ equipmentId, work: w })),
      parts: parts
        .filter((p) => p.name.trim())
        .map((p) => ({ name: p.name.trim(), qty: Math.min(99, Math.max(1, Math.round(p.qty) || 1)) })),
      ...(amount ? { collected: { amount, mode } } : {}),
      ...extra,
    });
  };

  const setRow = (key: number, change: Partial<MaterialRow>) => setMaterials(materials.map((m) => (m.key === key ? { ...m, ...change } : m)));
  const addRow = () => {
    setMaterials([...materials, { key: nextKey, name: '', qty: '', unit: 'pcs', rate: '' }]);
    setNextKey(nextKey + 1);
  };

  const addPart = (name: string, qty: number) => {
    const i = parts.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    setParts(i >= 0 ? parts.map((p, j) => (j === i ? { ...p, qty: Math.min(99, p.qty + qty) } : p)) : [...parts, { name, qty }]);
    setPartSheet(false);
  };
  const setQty = (i: number, qty: number) => setParts(parts.map((p, j) => (j === i ? { ...p, qty: Math.min(99, Math.max(1, qty)) } : p)));

  let step = 0;
  const equipment = job.equipment ?? [];

  return (
    <View style={styles.wrap}>
      {equipment.length > 0 ? (
        <View style={styles.section}>
          <StepHeading n={++step} title={t('uiField.stepWork')} />
          {equipment.map((e) => (
            <Card key={e.id}>
              <MultiChoiceChips
                label={[e.locationLabel, t(`customers.acTypes.${e.type}`), e.brand].filter(Boolean).join(' · ')}
                options={WORK.map((w) => ({ value: w, label: t(`field.work.${w}`) }))}
                value={work[e.id] ?? []}
                onChange={(v) => setWork({ ...work, [e.id]: v })}
              />
            </Card>
          ))}
        </View>
      ) : null}

      {site ? (
        <View style={styles.section}>
          <StepHeading n={++step} title={t('uiSiteField.stepMaterial')} hint={t('uiSiteField.materialHint')} />
          {materials.map((m) => (
            <MaterialCard key={m.key} row={m} onChange={(c) => setRow(m.key, c)} onRemove={() => setMaterials(materials.filter((x) => x.key !== m.key))} />
          ))}
          {filled.length > 0 ? (
            <View style={styles.between}>
              <AppText weight="semibold">{t('uiSiteField.total')}</AppText>
              <AppText variant="section" weight="bold">
                ₹{rupees(materialTotal)}
              </AppText>
            </View>
          ) : null}
          <Button variant="secondary" label={t('uiSiteField.addMaterial')} onPress={addRow} />
        </View>
      ) : null}

      <View style={styles.section}>
        <StepHeading n={++step} title={t('uiField.stepParts')} hint={t('uiField.ifAny')} />
        {parts.length > 0 ? (
          <Card>
            {parts.map((p, i) => (
              <View key={`${p.name}-${i}`} style={[styles.partRow, i < parts.length - 1 && styles.divider]}>
                <AppText weight="semibold" style={styles.flex}>
                  {p.name}
                </AppText>
                <Stepper label={p.name} value={p.qty} onChange={(q) => setQty(i, q)} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t('uiField.remove')} ${p.name}`}
                  onPress={() => setParts(parts.filter((_, j) => j !== i))}
                  style={styles.iconBtn}
                >
                  <Icon name="close" size={20} color={colors.muted} />
                </Pressable>
              </View>
            ))}
          </Card>
        ) : null}
        <Button variant="secondary" label={t('field.addPart')} onPress={() => setPartSheet(true)} />
      </View>

      {site && site.checklist.length > 0 ? (
        <View style={styles.section}>
          <StepHeading n={++step} title={t('uiSiteField.stepChecklist')} hint={t('uiField.ifAny')} />
          <ChecklistToday items={site.checklist} value={checks} onChange={setChecks} />
        </View>
      ) : null}

      <View style={styles.section}>
        <StepHeading n={++step} title={t('uiField.stepNote')} hint={outcome === 'NOT_COMPLETED' ? undefined : t('uiField.optional')} />
        <TextField label={outcome === 'NOT_COMPLETED' ? t('field.whyNot') : t('field.note')} value={note} onChangeText={setNote} multiline />
      </View>

      {site ? (
        <View style={styles.section}>
          <StepHeading n={++step} title={t('uiSiteField.stepStopped')} />
          <TextField
            label={t('uiSiteField.stoppedAt')}
            placeholder={t('uiSiteField.stoppedHint')}
            value={stoppedAt}
            onChangeText={(v) => {
              setStoppedAt(v);
              if (v.trim()) setStoppedError(null);
            }}
            maxLength={300}
            multiline
            error={stoppedError ?? undefined}
          />
          <AppText variant="small" color={colors.muted}>
            {t('uiSiteField.stoppedHint')}
          </AppText>
        </View>
      ) : null}

      <View style={styles.section}>
        <StepHeading n={++step} title={t('uiField.stepMoney')} />
        <Card>
          {job.amountToCollect ? (
            <View style={styles.between}>
              <AppText color={colors.slate}>{t('uiField.collectFromCustomer')}</AppText>
              <AppText variant="section" weight="bold">
                ₹{rupees(job.amountToCollect)}
              </AppText>
            </View>
          ) : null}
          <Segmented
            label={t('field.how')}
            options={[
              { value: 'CASH', label: t('field.cash') },
              { value: 'UPI', label: t('field.upi') },
            ]}
            value={mode}
            onChange={setMode}
          />
          <TextField label={t('field.moneyTaken')} prefix="₹" keyboardType="decimal-pad" value={money} onChangeText={setMoney} />
        </Card>
      </View>

      <View style={styles.section}>
        <StepHeading n={++step} title={t('uiField.stepResult')} />
        <RadioList
          label={t('field.result')}
          options={[
            { value: 'COMPLETED', label: t('field.done') },
            { value: 'NEEDS_FOLLOW_UP', label: t('field.again') },
            { value: 'NOT_COMPLETED', label: t('field.couldnt') },
          ]}
          value={outcome}
          onChange={setOutcome}
        />
      </View>

      {error ? (
        <AppText color={colors.bad} accessibilityLiveRegion="polite">
          {error}
        </AppText>
      ) : null}
      <Button label={t('field.saveFinish')} icon="check" size="large" onPress={submit} loading={busy} />

      <AddPartSheet visible={partSheet} onClose={() => setPartSheet(false)} onAdd={addPart} />
    </View>
  );
}

/** One material bought on site: name, qty, unit, rate paid per unit, and its amount. */
function MaterialCard({ row, onChange, onRemove }: { row: MaterialRow; onChange: (c: Partial<MaterialRow>) => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const known = MATERIAL_UNITS.includes(row.unit);
  const qty = toQty(row.qty);
  const rate = ratePaise(row.rate);
  return (
    <Card>
      <View style={styles.row}>
        <View style={styles.flex}>
          <TextField label={t('uiSiteField.materialName')} value={row.name} onChangeText={(name) => onChange({ name })} maxLength={60} />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t('uiSiteField.removeMaterial')} ${row.name}`.trim()}
          onPress={onRemove}
          style={styles.removeBtn}
        >
          <Icon name="close" size={20} color={colors.muted} />
        </Pressable>
      </View>
      <View style={styles.row}>
        <View style={styles.flex}>
          <TextField label={t('uiSiteField.qty')} value={row.qty} keyboardType="decimal-pad" onChangeText={(v) => onChange({ qty: v })} />
        </View>
        <View style={styles.flex}>
          <TextField label={t('uiSiteField.rate')} prefix="₹" value={row.rate} keyboardType="decimal-pad" onChangeText={(v) => onChange({ rate: v })} />
        </View>
      </View>
      <ChoiceChips
        label={t('uiSiteField.unit')}
        options={MATERIAL_UNITS.map((u) => ({ value: u, label: u }))}
        value={known ? row.unit : null}
        onChange={(unit) => onChange({ unit })}
      />
      <TextField
        label={t('uiSiteField.otherUnit')}
        value={known ? '' : row.unit}
        onChangeText={(unit) => onChange({ unit })}
        maxLength={12}
        autoCapitalize="none"
      />
      {qty !== null && rate ? (
        <AppText weight="semibold" color={colors.slate} style={styles.right}>
          {t('uiSiteField.rowAmount', { amount: rupees(Math.round(qty * rate)) })}
        </AppText>
      ) : null}
    </Card>
  );
}

/**
 * Checklist steps done on this visit: the steps still open, each ticked with
 * one small box per "___"; steps done before are folded under "Already done".
 */
function ChecklistToday({
  items,
  value,
  onChange,
}: {
  items: CheckItem[];
  value: Record<string, string[]>;
  onChange: (v: Record<string, string[]>) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [showDone, setShowDone] = useState(false);
  const open = items.filter((i) => !i.done);
  const done = items.filter((i) => i.done);
  const toggle = (item: CheckItem) => {
    const next = { ...value };
    if (next[item.id]) delete next[item.id];
    else next[item.id] = Array.from({ length: item.blanks }, () => '');
    onChange(next);
  };
  const setValue = (item: CheckItem, i: number, v: string) =>
    onChange({ ...value, [item.id]: (value[item.id] ?? []).map((x, j) => (j === i ? v : x)) });

  return (
    <View style={styles.section}>
      {open.length === 0 ? <AppText color={colors.slate}>{t('uiSiteField.noStepsLeft')}</AppText> : null}
      {open.length > 0 ? (
        <Card>
          {open.map((item, n) => {
            const on = !!value[item.id];
            return (
              <View key={item.id} style={[styles.checkItem, n < open.length - 1 && styles.divider]}>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(item)}
                  style={styles.checkRow}
                >
                  <Icon name={on ? 'checkbox-marked' : 'checkbox-blank-outline'} color={on ? colors.teal : colors.line2} />
                  <View style={styles.flex}>
                    <AppText variant="small" color={colors.muted}>
                      {item.section}
                    </AppText>
                    <AppText weight={on ? 'semibold' : 'regular'}>{item.text}</AppText>
                  </View>
                </Pressable>
                {on && item.blanks > 0 ? (
                  <View style={styles.blanks}>
                    {blankLabels(item.text, item.blanks, (k) => t('uiSiteField.blank', { n: k })).map((label, i) => (
                      <View key={`${item.id}-${i}`} style={styles.blank}>
                        <TextField label={label} value={value[item.id]?.[i] ?? ''} onChangeText={(v) => setValue(item, i, v)} maxLength={40} />
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        </Card>
      ) : null}
      {done.length > 0 ? (
        <Card tone="recessed">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showDone }}
            onPress={() => setShowDone(!showDone)}
            style={styles.toggle}
          >
            <AppText weight="semibold" style={styles.flex}>
              {t('uiSiteField.alreadyDone', { n: done.length })}
            </AppText>
            <Icon name={showDone ? 'chevron-up' : 'chevron-down'} color={colors.slate} />
          </Pressable>
          {showDone ? <ChecklistList items={done} language={language} /> : null}
        </Card>
      ) : null}
    </View>
  );
}

export function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <View style={styles.stepper}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label} −`} onPress={() => onChange(value - 1)} style={styles.stepBtn}>
        <Icon name="minus" size={18} color={colors.tealTintText} />
      </Pressable>
      <AppText weight="semibold" style={styles.qty}>
        {value}
      </AppText>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label} +`} onPress={() => onChange(value + 1)} style={styles.stepBtn}>
        <Icon name="plus" size={18} color={colors.tealTintText} />
      </Pressable>
    </View>
  );
}

/** Add part (screen 29): tap a common part, or type another with its quantity. */
function AddPartSheet({ visible, onClose, onAdd }: { visible: boolean; onClose: () => void; onAdd: (name: string, qty: number) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [qty, setQty] = useState('1');
  const addTyped = () => {
    if (!name.trim()) return;
    onAdd(name.trim(), Math.min(99, Math.max(1, Number(qty) || 1)));
    setName('');
    setQty('1');
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('uiField.addPart')}>
      <View>
        {COMMON_PARTS.map((p, i) => (
          <Pressable
            key={p}
            accessibilityRole="button"
            accessibilityLabel={`${t('uiField.add')} ${p}`}
            onPress={() => onAdd(p, 1)}
            style={[styles.partRow, i < COMMON_PARTS.length - 1 && styles.divider]}
          >
            <AppText weight="semibold" style={styles.flex}>
              {p}
            </AppText>
            <View style={styles.plus}>
              <Icon name="plus" color={colors.tealTintText} />
            </View>
          </Pressable>
        ))}
      </View>
      <View style={styles.row}>
        <View style={{ flex: 3 }}>
          <TextField label={t('field.part')} placeholder={t('uiField.otherPart')} value={name} onChangeText={setName} />
        </View>
        <View style={{ flex: 1 }}>
          <TextField label={t('field.qty')} value={qty} keyboardType="number-pad" onChangeText={setQty} />
        </View>
      </View>
      <Button variant="secondary" label={t('uiField.add')} onPress={addTyped} disabled={!name.trim()} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.xl },
  section: { gap: space.md },
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: space.sm },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  partRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  divider: { borderBottomWidth: 1, borderBottomColor: colors.rowLine },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  stepBtn: { width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.tealTint, alignItems: 'center', justifyContent: 'center' },
  qty: { minWidth: 24, textAlign: 'center' },
  right: { textAlign: 'right' },
  removeBtn: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center', marginTop: space.lg },
  checkItem: { paddingVertical: space.xs, gap: space.sm },
  checkRow: { minHeight: touch.min, flexDirection: 'row', alignItems: 'center', gap: space.md },
  blanks: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingLeft: space.xxl },
  blank: { minWidth: 120, flexGrow: 1, flexBasis: 120 },
  toggle: { minHeight: touch.min, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  plus: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: colors.tealTint, alignItems: 'center', justifyContent: 'center' },
});
