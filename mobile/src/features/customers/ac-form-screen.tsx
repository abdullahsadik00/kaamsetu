import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/errors';
import { api } from '@/features/auth/session';
import { AppText } from '@/components/ui/app-text';
import { Button } from '@/components/ui/button';
import { Card, SectionLabel } from '@/components/ui/card';
import { ChoiceChips } from '@/components/ui/choice-chips';
import { Icon } from '@/components/ui/icon';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { isOffline, newId, saveOffline } from '@/features/sync/owner-offline';
import { colors, radius, space } from '@/theme/tokens';

import { addEquipment, CUSTOMERS_KEY, useCustomer, type AcType, type Customer, type Equipment } from './api';

const TYPES: AcType[] = ['SPLIT', 'WINDOW', 'CASSETTE', 'DUCTABLE', 'TOWER', 'OTHER'];
const BRANDS = ['Voltas', 'LG', 'Daikin', 'Blue Star', 'Samsung', 'Hitachi', 'Lloyd', 'Carrier'] as const;
const ROOMS = ['Bedroom', 'Hall', 'Kitchen', 'Office'] as const;
const TONS = ['0.75', '1', '1.5', '2', '2.5', '3', 'unknown'] as const;
const GASES = ['R32', 'R22', 'R410A', 'unknown'] as const;

/** Site diary fields (D-047); the customer page does not return them yet, the site view passes them in. */
type SiteFields = { unitNumber?: string | null; outdoorSerialNumber?: string | null };

/**
 * Add an AC (screen 47) at one of the customer's addresses; extra details hidden by default (T4.4).
 * With `acId` it edits that AC (opened from the site diary to fill in serials); `unitNumber` and
 * `outdoorSerial` params start those fields.
 */
export function AcFormScreen() {
  const { id, siteId, acId, unitNumber, outdoorSerial } = useLocalSearchParams<{
    id: string;
    siteId: string;
    acId?: string;
    unitNumber?: string;
    outdoorSerial?: string;
  }>();
  const customer = useQuery(useCustomer(id));
  if (!acId) return <AcForm id={id} siteId={siteId} />;
  if (customer.isPending) return null;
  const ac = customer.data?.sites.flatMap((s) => s.equipment).find((e) => e.id === acId);
  if (!ac) return <AcForm id={id} siteId={siteId} />;
  return <AcForm id={id} siteId={siteId} edit={{ ...ac, unitNumber: unitNumber ?? null, outdoorSerialNumber: outdoorSerial ?? null }} />;
}

const pick = <T extends string>(list: readonly T[], v: string | null | undefined, other: T): T =>
  v && (list as readonly string[]).includes(v) ? (v as T) : other;

function AcForm({ id, siteId, edit }: { id: string; siteId: string; edit?: Equipment & SiteFields }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const customer = useQuery(useCustomer(id));
  const site = customer.data?.sites.find((s) => s.id === siteId);
  const knownBrand = !edit?.brand || (BRANDS as readonly string[]).includes(edit.brand);
  const [type, setType] = useState<AcType>(edit?.type ?? 'SPLIT');
  const [brand, setBrand] = useState<string | null>(edit?.brand ? (knownBrand ? edit.brand : 'other') : null);
  const [otherBrand, setOtherBrand] = useState(edit?.brand && !knownBrand ? edit.brand : '');
  const [room, setRoom] = useState<string | null>(null);
  const [roomText, setRoomText] = useState(edit?.locationLabel ?? '');
  const [tons, setTons] = useState<(typeof TONS)[number]>(
    edit ? pick(TONS, edit.capacityTons === null ? null : String(edit.capacityTons), 'unknown') : '1.5',
  );
  const [more, setMore] = useState(!!edit);
  const [model, setModel] = useState(edit?.model ?? '');
  const [serial, setSerial] = useState(edit?.serialNumber ?? '');
  const [unitNo, setUnitNo] = useState(edit?.unitNumber ?? '');
  const [outdoor, setOutdoor] = useState(edit?.outdoorSerialNumber ?? '');
  const [gas, setGas] = useState<(typeof GASES)[number]>(edit ? pick(GASES, edit.refrigerant, 'unknown') : 'unknown');

  const save = useMutation({
    mutationFn: async () => {
      const b = brand === 'other' ? otherBrand.trim() : brand;
      const r = roomText.trim() || (room ? t(`customers.rooms.${room}`) : '');
      const body = {
        customerId: id,
        siteId,
        type,
        ...(b ? { brand: b } : {}),
        capacityTons: tons === 'unknown' ? null : Number(tons),
        ...(r ? { locationLabel: r } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(serial.trim() ? { serialNumber: serial.trim() } : {}),
        ...(outdoor.trim() ? { outdoorSerialNumber: outdoor.trim() } : {}),
        ...(unitNo.trim() ? { unitNumber: unitNo.trim() } : {}),
        ...(gas !== 'unknown' ? { refrigerant: gas } : {}),
      };
      if (edit) {
        // Editing needs the internet (no saved-on-phone edits yet). Blank fields clear the value.
        return api.request<Equipment>('PATCH', `/equipment/${edit.id}`, {
          body: {
            type,
            brand: b || null,
            capacityTons: body.capacityTons,
            locationLabel: r || null,
            model: model.trim() || null,
            serialNumber: serial.trim() || null,
            outdoorSerialNumber: outdoor.trim() || null,
            unitNumber: unitNo.trim() || null,
            refrigerant: gas !== 'unknown' ? gas : null,
          },
        });
      }
      if (!isOffline()) return addEquipment(body);
      // No internet (D-021): saved on the phone and shown on the customer page now.
      const acId = newId();
      await saveOffline(qc, 'equipment.create', acId, body, [{ type: 'Customer', id }]);
      const local: Equipment = {
        id: acId,
        siteId,
        type,
        brand: b || null,
        capacityTons: body.capacityTons,
        locationLabel: r || null,
        model: model.trim() || null,
        serialNumber: serial.trim() || null,
        refrigerant: gas !== 'unknown' ? gas : null,
        status: 'ACTIVE',
      };
      qc.setQueryData<Customer>([...CUSTOMERS_KEY, id], (c) =>
        c ? { ...c, sites: c.sites.map((s) => (s.id === siteId ? { ...s, equipment: [...s.equipment, local] } : s)) } : c,
      );
      return local;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: CUSTOMERS_KEY });
      // The site diary shows unit numbers and serials.
      if (edit) void qc.invalidateQueries({ queryKey: ['jobs'] });
      router.back();
    },
  });

  return (
    <Screen
      footer={<Button icon="content-save-outline" label={t('customers.saveAc')} onPress={() => save.mutate()} loading={save.isPending} />}
    >
      {edit ? <Stack.Screen options={{ title: t('uiSiteOwner.editAc') }} /> : null}
      {customer.data ? (
        <View style={styles.head}>
          <SectionLabel>{t('uiPeople.acFor')}</SectionLabel>
          <AppText weight="semibold">
            {[customer.data.name, site?.label || site?.addressLine1].filter(Boolean).join(' · ')}
          </AppText>
        </View>
      ) : null}
      <Card>
        <ChoiceChips
          label={t('customers.room')}
          options={ROOMS.map((r) => ({ value: r, label: t(`customers.rooms.${r}`) }))}
          value={room as (typeof ROOMS)[number] | null}
          onChange={(r) => {
            setRoom(r);
            setRoomText('');
          }}
        />
        <TextField
          label={t('customers.roomOther')}
          placeholder={t('customers.roomOtherHint')}
          value={roomText}
          onChangeText={setRoomText}
        />
      </Card>
      <Card>
        <ChoiceChips
          label={t('customers.acType')}
          options={TYPES.map((v) => ({ value: v, label: t(`customers.acTypes.${v}`) }))}
          value={type}
          onChange={setType}
        />
      </Card>
      <Card>
        <ChoiceChips
          label={t('customers.brand')}
          options={[
            ...BRANDS.map((b) => ({ value: b as string, label: b })),
            { value: 'other', label: t('customers.other') },
          ]}
          value={brand}
          onChange={setBrand}
        />
        {brand === 'other' ? (
          <TextField label={t('customers.brandName')} value={otherBrand} onChangeText={setOtherBrand} />
        ) : null}
      </Card>
      <Card>
        <ChoiceChips
          label={t('customers.capacity')}
          options={TONS.map((v) => ({
            value: v,
            label: v === 'unknown' ? t('customers.notSure') : `${v} ton`,
          }))}
          value={tons}
          onChange={setTons}
        />
      </Card>
      {more ? (
        <Card>
          <TextField label={t('customers.model')} value={model} onChangeText={setModel} />
          <TextField label={t('uiSiteOwner.unitNumber')} value={unitNo} onChangeText={setUnitNo} maxLength={20} placeholder="IDU-01" />
          <TextField label={t('uiSiteOwner.indoorSerial')} value={serial} onChangeText={setSerial} maxLength={60} />
          <TextField label={t('uiSiteOwner.outdoorSerial')} value={outdoor} onChangeText={setOutdoor} maxLength={60} />
          <ChoiceChips
            label={t('customers.gas')}
            options={GASES.map((g) => ({ value: g, label: g === 'unknown' ? t('customers.notSure') : g }))}
            value={gas}
            onChange={setGas}
          />
        </Card>
      ) : (
        <Button variant="secondary" icon="plus-circle-outline" label={t('customers.moreDetails')} onPress={() => setMore(true)} />
      )}
      <View style={styles.tip}>
        <Icon name="check-decagram-outline" size={20} color={colors.teal} />
        <AppText variant="support" color={colors.slate} style={{ flex: 1 }}>
          {t('uiPeople.acTip')}
        </AppText>
      </View>
      {save.error ? <AppText color={colors.bad}>{errorMessage(t, save.error)}</AppText> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { gap: 2 },
  tip: {
    flexDirection: 'row',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.soft,
  },
});
