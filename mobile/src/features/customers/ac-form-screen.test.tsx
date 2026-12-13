import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { api } from '@/features/auth/session';
import { renderScreen, setupI18n } from '@/testing/render';

import { AcFormScreen } from './ac-form-screen';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories cannot use imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: jest.fn(() => ({ id: 'c1', siteId: 's1' })),
  Stack: { Screen: () => null },
}));

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };

const customer = {
  id: 'c1',
  name: 'Shah Towers',
  phone: '+919822012345',
  sites: [
    {
      id: 's1',
      label: null,
      addressLine1: 'Plot 4',
      equipment: [
        {
          id: 'ac-1',
          siteId: 's1',
          type: 'CASSETTE',
          brand: 'Daikin',
          capacityTons: 2,
          locationLabel: 'Hall',
          model: null,
          serialNumber: null,
          refrigerant: 'R410A',
          status: 'ACTIVE',
        },
      ],
    },
  ],
};

beforeAll(setupI18n);
afterEach(() => jest.restoreAllMocks());

describe('AC form: unit number and outdoor serial (D-047)', () => {
  it('sends them when adding an AC', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'c1', siteId: 's1' });
    jest.spyOn(api, 'get').mockResolvedValue(customer as never);
    const post = jest.spyOn(api, 'post').mockResolvedValue({} as never);
    await renderScreen(<AcFormScreen />);
    await fireEvent.press(screen.getByText('More details (model, serial, gas)'));
    await fireEvent.changeText(screen.getByLabelText('Unit number (on drawing)'), ' IDU-03 ');
    await fireEvent.changeText(screen.getByLabelText('Indoor serial'), 'IN-555');
    await fireEvent.changeText(screen.getByLabelText('Outdoor serial'), 'OUT-777');
    await fireEvent.press(screen.getByText('Save AC'));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][0]).toBe('/equipment');
    expect(post.mock.calls[0][1]).toMatchObject({
      customerId: 'c1',
      siteId: 's1',
      unitNumber: 'IDU-03',
      serialNumber: 'IN-555',
      outdoorSerialNumber: 'OUT-777',
    });
  });

  it('edits an AC from the site diary: starts from its values and PATCHes the serials', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'c1', siteId: 's1', acId: 'ac-1', unitNumber: 'IDU-01' });
    jest.spyOn(api, 'get').mockResolvedValue(customer as never);
    const request = jest.spyOn(api, 'request').mockResolvedValue({} as never);
    await renderScreen(<AcFormScreen />);
    const unitNo = await screen.findByLabelText('Unit number (on drawing)');
    expect(unitNo.props.value).toBe('IDU-01');
    await fireEvent.changeText(screen.getByLabelText('Indoor serial'), 'IN-1');
    await fireEvent.changeText(screen.getByLabelText('Outdoor serial'), 'OUT-1');
    await fireEvent.press(screen.getByText('Save AC'));
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(request.mock.calls[0].slice(0, 2)).toEqual(['PATCH', '/equipment/ac-1']);
    expect(request.mock.calls[0][2]).toEqual({
      body: {
        type: 'CASSETTE',
        brand: 'Daikin',
        capacityTons: 2,
        locationLabel: 'Hall',
        model: null,
        serialNumber: 'IN-1',
        outdoorSerialNumber: 'OUT-1',
        unitNumber: 'IDU-01',
        refrigerant: 'R410A',
      },
    });
  });
});
