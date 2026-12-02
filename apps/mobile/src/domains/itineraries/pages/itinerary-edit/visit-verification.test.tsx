import { fireEvent, render, screen } from '@testing-library/react-native';
import recorded from './fixtures/verification-b.json';
import { VisitVerificationInfo, VisitVerificationSummary, verificationInfo, verificationSummary } from './visit-verification';
import { AppDialogProvider } from '@/shared/ui/app-dialog';
import type { ItineraryItem } from '../../api/itineraries.api';
const visits = recorded as ItineraryItem[];
it('counts the recorded 13 identity and two other purpose unknown visits once each, excluding hotel and boundary', () => {
  expect(visits.filter((i) => i.verification?.identityStatus === 'unconfirmed')).toHaveLength(13);
  const items = [...visits, { ...visits[0], id: 'hotel', savedPlaceId: 'hotel' }, { ...visits[0], id: 'boundary', boundaryType: 'start_point' }] as ItineraryItem[];
  expect(verificationSummary(items, [{ id: 'hotel', tag: 'lodging' }] as never)).toEqual({ total: 20, unconfirmed: 15, legacy: 0 });
  const double = { ...visits[0], verification: { ...visits[0].verification, purposeStatus: 'unknown' } } as ItineraryItem;
  expect(verificationSummary([double], []).unconfirmed).toBe(1);
});
it('shows summary and details with an accessible existing map action, without claiming a wrong place', async () => {
  const open = jest.fn();
  await render(<AppDialogProvider><VisitVerificationSummary items={visits} places={[]} /><VisitVerificationInfo item={visits[0]} compact onOpenPlace={open} /></AppDialogProvider>);
  expect(screen.getByText(/방문 20곳 중 15곳/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: `${visits[0].placeName}: 장소 정보 확인 필요` }));
  expect(screen.getByText(/운영시간과 이동시간을 보증하는 표시는 아니에요/)).toBeTruthy();
  await fireEvent.press(screen.getByText('지도에서 장소 확인'));
  expect(open).toHaveBeenCalledTimes(1);
});
it('treats absent, legacy, unsupported and not-assessed snapshots as not assessed', () => {
  for (const verification of [undefined, null, { schemaVersion: 2 }, { ...visits[0].verification, identityStatus: 'not_assessed' }]) {
    expect(verificationInfo({ verification } as never)).toMatchObject({ label: '검증 정보 없음', assessed: false });
  }
});
it('distinguishes user selection from evidence and does not certify a confirmed venue', () => {
  const user = { ...visits[0], verification: { ...visits[0].verification, identityStatus: 'user_selected', provenance: 'user_saved' } } as ItineraryItem;
  expect(verificationInfo(user).label).toBe('사용자가 선택한 장소');
  const confirmed = visits.find((i) => i.verification?.identityStatus === 'confirmed' && i.verification.purposeStatus === 'compatible')!;
  expect(verificationInfo(confirmed).label).toBe('장소명 일치 근거 확보');
  expect(verificationInfo(confirmed).details).toContain('모든 시설 정보를 확인했다는 뜻은 아니에요');
});
it('uses identical snapshots after JSON refresh, while keeping legacy visible as missing information', async () => {
  const refreshed = JSON.parse(JSON.stringify(visits)) as ItineraryItem[];
  expect(verificationSummary(refreshed, [])).toEqual(verificationSummary(visits, []));
  await render(<VisitVerificationSummary items={[{ ...visits[0], verification: null }]} places={[]} />);
  expect(screen.getByText('검증 정보가 없는 방문이 1곳 있어요.')).toBeTruthy();
});
