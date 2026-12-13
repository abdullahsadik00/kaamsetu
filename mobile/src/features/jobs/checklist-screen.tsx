import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/errors';
import { AppText } from '@/components/ui/app-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon, type IconName } from '@/components/ui/icon';
import { ListRow } from '@/components/ui/list-row';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { api } from '@/features/auth/session';
import { colors, radius, space, touch } from '@/theme/tokens';

import { JOB_TYPES, jobTypeIcon, type JobType } from './job-type';
import { bySection } from './site-screen';

// ---------- API (D-047) ----------

export type ChecklistItem = { id: string; section: string; text: string };

const CHECKLISTS_KEY = ['checklists'] as const;
const useChecklists = () =>
  queryOptions({ queryKey: CHECKLISTS_KEY, queryFn: () => api.get<Partial<Record<JobType, ChecklistItem[]>>>('/checklists') });
const useChecklist = (jobType: JobType) =>
  queryOptions({
    queryKey: [...CHECKLISTS_KEY, jobType],
    queryFn: () => api.get<{ jobType: JobType; items: ChecklistItem[] }>(`/checklists/${jobType}`),
  });

const MAX_STEPS = 100;
const newStepId = () => randomUUID().slice(0, 8);

// ---------- Pick a job type ----------

/** Checklists from More: one row per job type with its step count. */
export function ChecklistsScreen() {
  const { t } = useTranslation();
  const lists = useQuery(useChecklists());
  return (
    <Screen>
      <AppText variant="support" color={colors.slate}>
        {t('uiSiteOwner.checklistsHint')}
      </AppText>
      {lists.isPending ? <ActivityIndicator color={colors.teal} /> : null}
      {lists.isError ? <AppText color={colors.bad}>{errorMessage(t, lists.error)}</AppText> : null}
      {lists.data ? (
        <Card style={styles.listCard}>
          {JOB_TYPES.map((type, i) => {
            const n = lists.data[type]?.length ?? 0;
            return (
              <ListRow
                key={type}
                icon={jobTypeIcon(type)}
                title={t(`jobs.types.${type}`)}
                subtitle={n ? t('uiSiteOwner.steps', { count: n }) : t('uiSiteOwner.off')}
                onPress={() => router.push({ pathname: '/checklists/[type]', params: { type } })}
                divider={i < JOB_TYPES.length - 1}
              />
            );
          })}
        </Card>
      ) : null}
    </Screen>
  );
}

// ---------- Edit one job type's list ----------

type Section = { key: string; name: string; steps: { id: string; text: string }[] };

const toSections = (items: ChecklistItem[]): Section[] =>
  bySection(items).map(([name, steps]) => ({ key: newStepId(), name, steps: steps.map(({ id, text }) => ({ id, text })) }));

/** Back to the flat list the server keeps; empty steps are dropped. */
export const toItems = (sections: Section[]): ChecklistItem[] =>
  sections.flatMap((s) =>
    s.steps.filter((st) => st.text.trim()).map((st) => ({ id: st.id, section: s.name.trim(), text: st.text.trim() })),
  );

export function ChecklistEditScreen() {
  const { type } = useLocalSearchParams<{ type: JobType }>();
  const { t } = useTranslation();
  const list = useQuery(useChecklist(type));
  if (list.isPending) return <ActivityIndicator style={styles.flex} color={colors.teal} />;
  if (list.isError) {
    return (
      <Screen>
        <AppText color={colors.bad}>{errorMessage(t, list.error)}</AppText>
      </Screen>
    );
  }
  return <ChecklistEditor jobType={type} items={list.data.items} />;
}

function ChecklistEditor({ jobType, items }: { jobType: JobType; items: ChecklistItem[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [sections, setSections] = useState<Section[]>(() => toSections(items));
  const [dirty, setDirty] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // The built-in list's ids all start with "vrf-" (backend DEFAULT_CHECKLISTS).
  const builtIn = !dirty && items.length > 0 && items.every((i) => i.id.startsWith('vrf-'));

  const change = (next: Section[]) => {
    setSections(next);
    setDirty(true);
    setSaved(false);
    setProblem(null);
  };
  const editSection = (key: string, fn: (s: Section) => Section) => change(sections.map((s) => (s.key === key ? fn(s) : s)));
  const moveStep = (key: string, i: number, by: -1 | 1) =>
    editSection(key, (s) => {
      const steps = [...s.steps];
      [steps[i], steps[i + by]] = [steps[i + by], steps[i]];
      return { ...s, steps };
    });

  const save = useMutation({
    mutationFn: (body: { items: ChecklistItem[] }) =>
      api.request<{ jobType: JobType; items: ChecklistItem[] }>('PUT', `/checklists/${jobType}`, { body }),
    onSuccess: (res) => {
      qc.setQueryData([...CHECKLISTS_KEY, jobType], res);
      void qc.invalidateQueries({ queryKey: CHECKLISTS_KEY });
      setSaved(true);
      setDirty(false);
    },
  });
  const onSave = () => {
    const out = toItems(sections);
    const used = sections.filter((s) => s.steps.some((st) => st.text.trim()));
    if (used.some((s) => !s.name.trim())) return setProblem(t('uiSiteOwner.needNames'));
    if (out.length > MAX_STEPS) return setProblem(t('uiSiteOwner.tooMany'));
    save.mutate({ items: out });
  };

  // Steps are numbered across sections: where each section's numbering starts.
  const firstNo = sections.map((_, i) => sections.slice(0, i).reduce((n, x) => n + x.steps.length, 0));
  return (
    <>
      <Stack.Screen options={{ title: t(`jobs.types.${jobType}`) }} />
      <Screen
        footer={
          <>
            {problem || save.error ? (
              <AppText color={colors.bad} accessibilityLiveRegion="polite">
                {problem ?? errorMessage(t, save.error)}
              </AppText>
            ) : null}
            {saved ? (
              <AppText color={colors.ok} accessibilityLiveRegion="polite">
                {t('uiSiteOwner.saved')}
              </AppText>
            ) : null}
            <Button size="large" icon="content-save-outline" label={t('uiSiteOwner.save')} onPress={onSave} loading={save.isPending} />
          </>
        }
      >
        <View style={styles.hint}>
          <Icon name="information-outline" size={20} color={colors.teal} />
          <AppText variant="support" color={colors.slate} style={styles.flex}>
            {t('uiSiteOwner.blankHint')}
          </AppText>
        </View>
        {builtIn ? (
          <AppText variant="support" weight="semibold" color={colors.tealTintText}>
            {t('uiSiteOwner.builtIn')}
          </AppText>
        ) : null}
        {sections.length === 0 ? (
          <AppText variant="support" color={colors.slate}>
            {t('uiSiteOwner.emptyList')}
          </AppText>
        ) : null}
        {sections.map((s, si) => (
          <Card key={s.key}>
            <TextField
              label={t('uiSiteOwner.sectionName')}
              value={s.name}
              maxLength={60}
              onChangeText={(name) => editSection(s.key, (x) => ({ ...x, name }))}
            />
            {s.steps.map((st, i) => {
              const label = t('uiSiteOwner.step', { n: firstNo[si] + i + 1 });
              return (
                <View key={st.id} style={styles.step}>
                  <TextField
                    label={label}
                    value={st.text}
                    multiline
                    maxLength={200}
                    onChangeText={(text) =>
                      editSection(s.key, (x) => ({ ...x, steps: x.steps.map((y) => (y.id === st.id ? { ...y, text } : y)) }))
                    }
                  />
                  <View style={styles.tools}>
                    <Tool icon="arrow-up" label={`${t('uiSiteOwner.moveUp')}, ${label}`} disabled={i === 0} onPress={() => moveStep(s.key, i, -1)} />
                    <Tool
                      icon="arrow-down"
                      label={`${t('uiSiteOwner.moveDown')}, ${label}`}
                      disabled={i === s.steps.length - 1}
                      onPress={() => moveStep(s.key, i, 1)}
                    />
                    <Tool
                      icon="delete-outline"
                      danger
                      label={`${t('uiSiteOwner.deleteStep')}, ${label}`}
                      onPress={() =>
                        change(
                          sections
                            .map((x) => (x.key === s.key ? { ...x, steps: x.steps.filter((y) => y.id !== st.id) } : x))
                            .filter((x) => x.steps.length || x.key !== s.key || x.name.trim()),
                        )
                      }
                    />
                  </View>
                </View>
              );
            })}
            <Button
              variant="text"
              icon="plus"
              label={t('uiSiteOwner.addStep')}
              onPress={() => editSection(s.key, (x) => ({ ...x, steps: [...x.steps, { id: newStepId(), text: '' }] }))}
            />
          </Card>
        ))}
        <Button
          variant="secondary"
          icon="playlist-plus"
          label={t('uiSiteOwner.addSection')}
          onPress={() => change([...sections, { key: newStepId(), name: '', steps: [{ id: newStepId(), text: '' }] }])}
        />
        {sections.length === 0 && items.length > 0 ? (
          <AppText variant="small" color={colors.muted}>
            {t('uiSiteOwner.emptySave')}
          </AppText>
        ) : null}
      </Screen>
    </>
  );
}

function Tool({
  icon,
  label,
  onPress,
  disabled,
  danger,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.tool, pressed && styles.toolPressed]}
    >
      <Icon name={icon} size={22} color={disabled ? colors.line2 : danger ? colors.bad : colors.slate} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  listCard: { paddingVertical: space.xs },
  hint: { flexDirection: 'row', gap: space.sm, padding: space.md, borderRadius: radius.md, backgroundColor: colors.soft },
  step: { gap: space.xs },
  tools: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.xs },
  tool: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  toolPressed: { backgroundColor: colors.tealTint },
});
