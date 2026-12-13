import { fireEvent, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { api } from '@/features/auth/session';
import { renderScreen, setupI18n } from '@/testing/render';

import { SiteScreen, type Site } from './site-screen';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories cannot use imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'job-2' }),
  Stack: { Screen: () => null },
}));

const site: Site = {
  rootJobId: 'job-1',
  jobType: 'INSTALLATION',
  customerId: 'cust-1',
  siteId: 'site-1',
  customer: { id: 'cust-1', name: 'Shah Towers', phone: '+919822012345' },
  address: 'Plot 4, Baner, Pune',
  bill: null,
  visits: [
    {
      jobId: 'job-1',
      jobNumber: 40,
      status: 'COMPLETED',
      date: '2026-12-01',
      team: 'Team A',
      outcome: 'NEEDS_FOLLOW_UP',
      note: 'Indoor units hung',
      stoppedAt: 'Copper piping 2nd floor',
      materials: [{ name: 'Copper pipe 1/2"', qty: 20, unit: 'ft', rate: 15000 }],
      parts: [],
    },
    {
      jobId: 'job-2',
      jobNumber: 41,
      status: 'COMPLETED',
      date: '2026-12-03',
      team: 'Team B',
      outcome: 'NEEDS_FOLLOW_UP',
      note: 'Piping done',
      stoppedAt: 'Vacuum and gas charge',
      materials: [{ name: 'Copper pipe 1/2"', qty: 10.5, unit: 'ft', rate: 15000 }],
      parts: [],
    },
    {
      jobId: 'job-3',
      jobNumber: 42,
      status: 'ASSIGNED',
      date: '2026-12-15',
      team: 'Team A',
      outcome: null,
      note: null,
      stoppedAt: null,
      materials: [],
      parts: [],
    },
  ],
  stoppedAt: 'Vacuum and gas charge',
  materials: [
    { name: 'Copper pipe 1/2"', unit: 'ft', rate: 15000, qty: 30.5, amount: 457500 },
    { name: 'Insulation', unit: 'm', rate: 4000, qty: 30, amount: 120000 },
  ],
  units: [
    {
      id: 'u1',
      type: 'CASSETTE',
      brand: 'Daikin',
      model: null,
      locationLabel: 'Hall',
      unitNumber: 'IDU-01',
      serialNumber: 'SN123',
      outdoorSerialNumber: 'OD999',
    },
    {
      id: 'u2',
      type: 'CASSETTE',
      brand: 'Daikin',
      model: null,
      locationLabel: 'Cabin',
      unitNumber: 'IDU-02',
      serialNumber: null,
      outdoorSerialNumber: null,
    },
  ],
  checklist: [
    {
      id: 'vrf-01',
      section: 'Before starting',
      text: 'Site drawing marked',
      blanks: 0,
      done: { date: '2026-12-01', team: 'Team A', jobNumber: 40, values: [] },
    },
    {
      id: 'vrf-02',
      section: 'Gas',
      text: 'Nitrogen pressure ___ psi held',
      blanks: 1,
      done: { date: '2026-12-03', team: 'Team B', jobNumber: 41, values: ['550'] },
    },
    { id: 'vrf-03', section: 'Gas', text: 'Gas charged ___ kg', blanks: 1, done: null },
  ],
};

beforeAll(setupI18n);
afterEach(() => {
  jest.restoreAllMocks();
  (router.push as jest.Mock).mockReset();
});

describe('Site diary, owner (D-047)', () => {
  it('adds up every visit: stopped-at, visits, material totals in ₹, units and checklist progress', async () => {
    const get = jest.spyOn(api, 'get').mockResolvedValue(site as never);
    await renderScreen(<SiteScreen />);
    expect(await screen.findByText('Shah Towers')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/jobs/job-2/site');

    expect(screen.getByText('Installation · 3 visits')).toBeTruthy();
    expect(screen.getByTestId('last-stopped').props.children).toBe('Vacuum and gas charge');
    // Each visit, oldest first, with where it stopped.
    expect(screen.getByText('Indoor units hung')).toBeTruthy();
    expect(screen.getByText('Stopped at: Copper piping 2nd floor')).toBeTruthy();

    // Materials: qty + unit, rate, amount, grand total in Indian format.
    expect(screen.getByText('30.5 ft')).toBeTruthy();
    expect(screen.getByText('₹4,575')).toBeTruthy();
    expect(screen.getByText('₹1,200')).toBeTruthy();
    expect(screen.getByTestId('materials-total').props.children).toBe('₹5,775');

    // Units and serials, with the one missing.
    expect(screen.getByText('SN123')).toBeTruthy();
    expect(screen.getByText('OD999')).toBeTruthy();
    expect(screen.getByText('1 unit has no serial')).toBeTruthy();

    // Checklist: 2 of 3, a value filled, one pending.
    expect(screen.getByText('2 of 3 done')).toBeTruthy();
    expect(screen.getByText(/550/)).toBeTruthy();
    expect(screen.getByText('Not done yet')).toBeTruthy();
  });

  it('"Make bill from site" opens the bill form for the latest completed visit', async () => {
    jest.spyOn(api, 'get').mockResolvedValue(site as never);
    await renderScreen(<SiteScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Make bill from site' }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/bills/new', params: { jobId: 'job-2' } });
  });

  it('opens the bill when the site already has one', async () => {
    jest.spyOn(api, 'get').mockResolvedValue({ ...site, bill: { id: 'bill-7', number: 'INV-007' } } as never);
    await renderScreen(<SiteScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open bill INV-007' }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/bills/[id]', params: { id: 'bill-7' } });
  });

  it('cannot make the bill before any visit is done, and says why', async () => {
    const open = { ...site, visits: site.visits.map((v) => ({ ...v, status: 'ASSIGNED', outcome: null })) };
    jest.spyOn(api, 'get').mockResolvedValue(open as never);
    await renderScreen(<SiteScreen />);
    expect(await screen.findByText('You can make the bill after a visit is done.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Make bill from site' }));
    expect(router.push).not.toHaveBeenCalled();
  });
});
