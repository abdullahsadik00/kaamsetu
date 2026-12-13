import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { migrate } from '@/db/migrations';
import { openNodeDatabase, type NodeSqlDatabase } from '@/db/node-sqlite.testing';
import { useSession } from '@/features/auth/session';
import { JobStore } from '@/features/sync/job-store';
import { Outbox } from '@/features/sync/outbox';
import { renderScreen, setupI18n } from '@/testing/render';

import { siteUnits, type FieldJob, type Site } from './data';
import { JobScreen, TodayScreen } from './field';
import { blankLabels } from './site';

let mockDb: NodeSqlDatabase;
let mockOutbox: Outbox;
let mockStore: JobStore<FieldJob>;
const mockNotify = jest.fn();
jest.mock('@/features/sync/sync-engine', () => ({
  currentDb: () => mockDb,
  currentOutbox: () => mockOutbox,
  currentJobStore: () => mockStore,
  notifyLocalSave: () => mockNotify(),
  syncNow: jest.fn(async () => ({ ok: true })),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories cannot use imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({ router: { push: jest.fn(), dismissTo: jest.fn(), back: jest.fn() } }));
let mockUuid = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `7f1d6f0e-0000-4000-8000-${String(++mockUuid).padStart(12, '0')}` }));

const scope = { organizationId: 'o1', memberId: 'm1', role: 'SENIOR_TECHNICIAN' as const };

const site: Site = {
  rootJobId: 'job-0',
  jobType: 'INSTALLATION',
  customerId: 'c1',
  siteId: null,
  stoppedAt: 'Piping done till 3rd floor, gas test left',
  visits: [
    {
      jobId: 'job-0',
      jobNumber: 1000,
      status: 'COMPLETED',
      date: '2026-11-20',
      team: 'Team A',
      outcome: 'NEEDS_FOLLOW_UP',
      note: null,
      stoppedAt: 'Piping done till 3rd floor, gas test left',
    },
    { jobId: 'job-1', jobNumber: 1001, status: 'IN_PROGRESS', date: '2026-11-21', team: 'Team B', outcome: null, note: null, stoppedAt: null },
  ],
  materials: [{ name: 'Copper pipe', unit: 'm', rate: 45000, qty: 10, amount: 450000 }],
  units: [
    {
      id: 'ac-1',
      type: 'CASSETTE',
      brand: 'Daikin',
      model: null,
      locationLabel: 'Hall',
      unitNumber: 'IDU-01',
      serialNumber: 'SN-IN-1',
      outdoorSerialNumber: null,
    },
  ],
  checklist: [
    { id: 'k1', section: 'Piping', text: 'Copper piping laid', blanks: 0, done: { date: '2026-11-20', team: 'Team A', jobNumber: 1000, values: [] } },
    { id: 'k2', section: 'Testing', text: 'Pressure test at ___ psi', blanks: 1, done: null },
    { id: 'k3', section: 'Testing', text: 'Vacuum done', blanks: 0, done: null },
  ],
};

const job: FieldJob = {
  id: 'job-1',
  jobNumber: 1001,
  type: 'INSTALLATION',
  status: 'IN_PROGRESS',
  version: 3,
  scheduledDate: '2026-11-21',
  timeSlot: 'MORNING',
  customer: { name: 'Meera', phone: '+919822011111' },
  locality: 'Kothrud',
  senior: { name: 'Rakesh', phone: '+919000000001' },
  completedAt: null,
  address: 'Office, Kothrud',
  landmark: null,
  complaint: null,
  amountToCollect: null,
  equipment: [{ id: 'ac-1', type: 'CASSETTE', brand: 'Daikin', capacityTons: 2, locationLabel: 'Hall', unitNumber: 'IDU-01', serialNumber: 'SN-IN-1' }],
  site,
};

async function synced(jobs: FieldJob[], role: 'SENIOR_TECHNICIAN' | 'HELPER' = 'SENIOR_TECHNICIAN') {
  useSession.setState({
    status: 'signedIn',
    profile: { user: { id: 'u1', phone: null, email: null, name: 'T', preferredLanguage: 'en' }, membership: { ...scope, role } },
  });
  await mockStore.setScope({ ...scope, role });
  await mockStore.replaceAll(jobs);
  await mockStore.setCursor('10');
}

const saved = async () => {
  await waitFor(() => expect(mockNotify).toHaveBeenCalled());
  const [op] = await mockOutbox.unsentFor('ServiceJob', 'job-1');
  return op;
};

beforeAll(setupI18n);
beforeEach(async () => {
  mockDb = openNodeDatabase(':memory:');
  await migrate(mockDb);
  mockOutbox = new Outbox(mockDb);
  mockStore = new JobStore<FieldJob>(mockDb);
  mockNotify.mockClear();
});
afterEach(() => mockDb.close());

describe('Site card (D-047)', () => {
  it('shows where the last team stopped, the visits and checklist progress', async () => {
    await synced([job]);
    await renderScreen(<JobScreen id="job-1" />);
    expect(await screen.findByText('Last team stopped at')).toBeTruthy();
    expect(screen.getAllByText('Piping done till 3rd floor, gas test left').length).toBeGreaterThan(0);
    expect(screen.getByText('1 of 3 steps done')).toBeTruthy();
    expect(screen.getByText('This visit')).toBeTruthy();
    expect(screen.getAllByText('₹4,500')).toHaveLength(2); // material so far and its total, for the senior

    await fireEvent.press(screen.getByText('Show checklist'));
    expect(screen.getByText('Pressure test at ___ psi')).toBeTruthy();
    expect(screen.getAllByText('Not done yet')).toHaveLength(2);
  });

  it('a helper sees where the last team stopped but no unit buttons and no prices', async () => {
    const { materials: _m, ...helperSite } = site;
    await synced([{ ...job, site: { ...helperSite, units: [] } }], 'HELPER');
    await renderScreen(<TodayScreen />);
    expect(await screen.findByTestId('site-stopped-at')).toHaveTextContent('Piping done till 3rd floor, gas test left');
    expect(screen.queryByText('Add unit')).toBeNull();
    expect(screen.queryByText('Units & serials · 0')).toBeNull();
    expect(screen.queryByText(/₹/)).toBeNull();
  });

  it('a helper opening the job page sees the site card but cannot edit units', async () => {
    await synced([job], 'HELPER');
    await renderScreen(<JobScreen id="job-1" />);
    expect(await screen.findByTestId('site-stopped-at')).toBeTruthy();
    expect(screen.queryByText('Add unit')).toBeNull();
    expect(screen.queryByLabelText(/^Edit /)).toBeNull();
  });
});

describe('Units & serials (job.unit)', () => {
  it('editing a unit saves only what changed, and shows it before sending', async () => {
    await synced([job]);
    await renderScreen(<JobScreen id="job-1" />);
    await fireEvent.press(await screen.findByLabelText('Edit IDU-01 · Cassette'));
    await fireEvent.changeText(screen.getByLabelText('Outdoor serial no.'), ' SN-OUT-9 ');
    await fireEvent.press(screen.getByText('Save unit'));

    const op = await saved();
    expect(op.operation).toBe('job.unit');
    expect(op.payload).toEqual({ equipmentId: 'ac-1', outdoorSerialNumber: 'SN-OUT-9' });
    expect(await screen.findByText('Outdoor SN-OUT-9')).toBeTruthy(); // from the phone, offline
    expect(screen.getByText('In progress')).toBeTruthy(); // status unchanged
  });

  it('adding a unit found on site uses a new id and the chosen type', async () => {
    await synced([job]);
    await renderScreen(<JobScreen id="job-1" />);
    await fireEvent.press(await screen.findByText('Add unit'));
    await fireEvent.press(screen.getByText('Ductable'));
    await fireEvent.changeText(screen.getByLabelText('Unit number'), 'IDU-03');
    await fireEvent.changeText(screen.getByLabelText('Indoor serial no.'), 'SN-IN-3');
    await fireEvent.press(screen.getByText('Save unit'));

    const op = await saved();
    expect(op.operation).toBe('job.unit');
    const p = op.payload as { equipmentId: string };
    expect(p).toEqual({ equipmentId: expect.stringMatching(/^7f1d6f0e-/), type: 'DUCTABLE', unitNumber: 'IDU-03', serialNumber: 'SN-IN-3' });
    expect(p.equipmentId).not.toBe('ac-1');
    expect(p.equipmentId).not.toBe(op.id);
    expect(await screen.findByText('IDU-03 · Ductable')).toBeTruthy();
    expect(screen.getByText('Units & serials · 2')).toBeTruthy();
  });

  it('an empty new unit is refused', async () => {
    await synced([job]);
    await renderScreen(<JobScreen id="job-1" />);
    await fireEvent.press(await screen.findByText('Add unit'));
    await fireEvent.press(screen.getByText('Save unit'));
    expect(await screen.findByText('Fill at least one box.')).toBeTruthy();
    expect(await mockOutbox.unsentFor('ServiceJob', 'job-1')).toEqual([]);
  });

  it('a refused job.unit shows Needs attention', async () => {
    await synced([job]);
    await mockDb.runAsync(
      `INSERT INTO outbox (id, entity_type, entity_id, operation, payload, created_at, updated_at, state, last_error_code)
       VALUES ('op-1', 'ServiceJob', 'job-1', 'job.unit', '{"equipmentId":"ac-1","unitNumber":"X"}', '2026-11-22', '2026-11-22', 'NEEDS_ATTENTION', 'VALIDATION_FAILED')`,
      [],
    );
    await renderScreen(<JobScreen id="job-1" />);
    expect(await screen.findByText('Needs attention · Please call the owner')).toBeTruthy();
    expect(screen.getByText('IDU-01 · Cassette')).toBeTruthy(); // the refused change is not shown as done
  });

  it('lays unsent edits over the site units', () => {
    const out = siteUnits(site.units, [
      { equipmentId: 'ac-1', unitNumber: 'IDU-09' },
      { equipmentId: 'new-1', type: 'TOWER', serialNumber: 'T1' },
    ]);
    expect(out.map((u) => [u.id, u.unitNumber, u.type, u.serialNumber])).toEqual([
      ['ac-1', 'IDU-09', 'CASSETTE', 'SN-IN-1'],
      ['new-1', null, 'TOWER', 'T1'],
    ]);
  });
});

describe('Finish page on a site job (D-047)', () => {
  it('needs where the team stopped, then sends stoppedAt, materials and checks', async () => {
    await synced([job]);
    await renderScreen(<JobScreen id="job-1" />);
    await fireEvent.press(await screen.findByText('Finish work'));

    await fireEvent.press(screen.getByText('Save and finish'));
    expect((await screen.findAllByText('Please write where you stopped, for the next team.')).length).toBeGreaterThan(0);
    expect(await mockOutbox.unsentFor('ServiceJob', 'job-1')).toEqual([]);

    // Material bought on site: 12.5 m at ₹450.
    await fireEvent.press(screen.getByText('+ Add material'));
    await fireEvent.changeText(screen.getByLabelText('Material'), 'Copper pipe');
    await fireEvent.changeText(screen.getByLabelText('Qty'), '12.5');
    await fireEvent.press(screen.getByText('m'));
    await fireEvent.changeText(screen.getByLabelText('Rate paid per unit'), '450');
    expect(screen.getAllByText('₹5,625').length).toBeGreaterThan(0);

    // Checklist: done steps folded; tick one with a blank.
    expect(screen.getByText('Already done (1)')).toBeTruthy();
    await fireEvent.press(screen.getByText('Pressure test at ___ psi'));
    await fireEvent.changeText(screen.getByLabelText('test at ___ psi'), '550');
    await fireEvent.press(screen.getByText('Vacuum done'));

    await fireEvent.changeText(screen.getByLabelText('Stopped at (next team starts here)'), 'Gas test done, units left to fix');
    await fireEvent.press(screen.getByText('Save and finish'));

    const op = await saved();
    expect(op.operation).toBe('job.complete');
    expect(op.payload).toEqual({
      outcome: 'COMPLETED',
      work: [],
      parts: [],
      stoppedAt: 'Gas test done, units left to fix',
      materials: [{ name: 'Copper pipe', qty: 12.5, unit: 'm', rate: 45000 }],
      checks: [
        { itemId: 'k2', values: ['550'] },
        { itemId: 'k3', values: [] },
      ],
    });
  });

  it('a ticked step needs its blanks filled', async () => {
    await synced([job]);
    await renderScreen(<JobScreen id="job-1" />);
    await fireEvent.press(await screen.findByText('Finish work'));
    await fireEvent.press(screen.getByText('Pressure test at ___ psi'));
    await fireEvent.changeText(screen.getByLabelText('Stopped at (next team starts here)'), 'Here');
    await fireEvent.press(screen.getByText('Save and finish'));
    expect(await screen.findByText('Fill the boxes for: Pressure test at ___ psi')).toBeTruthy();
    expect(await mockOutbox.unsentFor('ServiceJob', 'job-1')).toEqual([]);
  });

  it('labels each blank from the words around it', () => {
    expect(blankLabels('Pressure test at ___ psi for ___ hours', 2, (n) => `Value ${n}`)).toEqual(['test at ___ psi for', 'psi for ___ hours']);
    expect(blankLabels('___', 1, (n) => `Value ${n}`)).toEqual(['Value 1']);
  });
});
