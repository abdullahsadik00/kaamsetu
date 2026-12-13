import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { api } from '@/features/auth/session';
import { renderScreen, setupI18n } from '@/testing/render';

import { ChecklistEditScreen } from './checklist-screen';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories cannot use imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ type: 'INSTALLATION' }),
  Stack: { Screen: () => null },
}));
let mockIds = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `new${++mockIds}-0000-0000` }));

const items = [
  { id: 'vrf-01', section: 'Before starting', text: 'Site drawing marked' },
  { id: 'vrf-02', section: 'Before starting', text: 'Materials checked' },
  { id: 'vrf-03', section: 'Gas', text: 'Gas charged ___ kg' },
];

beforeAll(setupI18n);
afterEach(() => jest.restoreAllMocks());

describe('Checklist editor (D-047)', () => {
  it('edit a step, add one, save: the PUT keeps the old ids', async () => {
    jest.spyOn(api, 'get').mockResolvedValue({ jobType: 'INSTALLATION', items } as never);
    const put = jest.spyOn(api, 'request').mockImplementation(((_m: string, _p: string, o: { body: unknown }) =>
      Promise.resolve({ jobType: 'INSTALLATION', ...(o.body as object) })) as never);
    await renderScreen(<ChecklistEditScreen />);

    expect(await screen.findByText('Built-in VRF list. Change it to fit your work.')).toBeTruthy();
    expect(screen.getByText(/Write ___ where the technician/)).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Step 2'), 'Materials checked against list');
    // "Add step" of the Gas section (the second one).
    await fireEvent.press(screen.getAllByRole('button', { name: 'Add step' })[1]);
    await fireEvent.changeText(screen.getByLabelText('Step 4'), 'Leak test ___ psi');
    // Move the new step above the gas charge.
    await fireEvent.press(screen.getByRole('button', { name: 'Move up, Step 4' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save checklist' }));

    await waitFor(() => expect(put).toHaveBeenCalled());
    const [method, path, { body }] = put.mock.calls[0] as unknown as [string, string, { body: { items: typeof items } }];
    expect(method).toBe('PUT');
    expect(path).toBe('/checklists/INSTALLATION');
    expect(body.items).toEqual([
      { id: 'vrf-01', section: 'Before starting', text: 'Site drawing marked' },
      { id: 'vrf-02', section: 'Before starting', text: 'Materials checked against list' },
      { id: expect.stringMatching(/^new\d+-0*$/), section: 'Gas', text: 'Leak test ___ psi' },
      { id: 'vrf-03', section: 'Gas', text: 'Gas charged ___ kg' },
    ]);
    expect(body.items[2].id.length).toBeLessThanOrEqual(8);
    expect(await screen.findByText('Checklist saved.')).toBeTruthy();
  });

  it('delete a step and add a section', async () => {
    jest.spyOn(api, 'get').mockResolvedValue({ jobType: 'INSTALLATION', items } as never);
    const put = jest.spyOn(api, 'request').mockResolvedValue({ jobType: 'INSTALLATION', items: [] } as never);
    await renderScreen(<ChecklistEditScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete step, Step 1' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add section' }));
    const names = screen.getAllByLabelText('Section name');
    await fireEvent.changeText(screen.getByLabelText('Step 3'), 'Handover done');
    // No name yet: not sent.
    await fireEvent.press(screen.getByRole('button', { name: 'Save checklist' }));
    expect(await screen.findByText('Every section needs a name.')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();

    await fireEvent.changeText(names[names.length - 1], 'Handover');
    await fireEvent.press(screen.getByRole('button', { name: 'Save checklist' }));
    await waitFor(() => expect(put).toHaveBeenCalled());
    const { body } = (put.mock.calls[0] as unknown as [string, string, { body: { items: typeof items } }])[2];
    expect(body.items.map((i) => i.id)).toEqual(['vrf-02', 'vrf-03', expect.any(String)]);
    expect(body.items[2]).toMatchObject({ section: 'Handover', text: 'Handover done' });
  });
});
