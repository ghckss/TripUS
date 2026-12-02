import { Pressable, View } from 'react-native';
import { AppText } from '@/shared/ui/app-text';
import { colors, spacing } from '@/shared/design/tokens';
import { useAppDialog } from '@/shared/ui/app-dialog';
import type { ItineraryItem } from '../../api/itineraries.api';
import type { SavedPlace } from '@/domains/places/api/places.api';
import { isLodgingPlace } from './itinerary-lodging-endpoints';

export function verificationInfo(item: Pick<ItineraryItem, 'verification'>) {
  const value = item.verification;
  if (!value || value.schemaVersion !== 1 || value.identityStatus === 'not_assessed') return { label: '검증 정보 없음', details: '이 방문의 장소명과 방문 목적에 대한 검증 정보가 없어요. 운영시간과 이동시간의 검증 여부를 뜻하지 않아요.', needsCheck: false, assessed: false };
  if (value.provenance === 'user_saved' || value.identityStatus === 'user_selected') return { label: '사용자가 선택한 장소', details: `저장된 장소를 사용한 방문이에요. 서버가 실제 장소의 모든 정보를 확인했다는 뜻은 아니에요.${value.purposeStatus === 'unknown' ? ' 방문 목적에 맞는 시설인지도 확인이 필요해요.' : value.purposeStatus === 'not_assessed' ? ' 방문 목적 적합성은 평가하지 않았어요.' : ''}`, needsCheck: value.purposeStatus === 'unknown', assessed: true };
  const reasons = [value.identityStatus === 'unconfirmed' ? '장소명 또는 지점 정보' : null, value.purposeStatus === 'unknown' ? '방문 목적에 맞는 시설인지 여부' : null].filter(Boolean);
  return { label: reasons.length ? '장소 정보 확인 필요' : '장소명 일치 근거 확보', details: reasons.length
    ? `${reasons.join(', ')}가 완전히 확인되지 않았어요. 방문 전 장소 정보를 확인해 주세요. 운영시간과 이동시간을 보증하는 표시는 아니에요.`
    : '현재 서버 기준에서 장소명 일치 근거를 확보했어요. 실제 운영시간, 이동시간과 모든 시설 정보를 확인했다는 뜻은 아니에요.', needsCheck: reasons.length > 0, assessed: true };
}

export function verificationSummary(items: ItineraryItem[], places: SavedPlace[]) {
  const lodgings = new Set(places.filter(isLodgingPlace).map((p) => p.id));
  const visits = items.filter((i) => !i.boundaryType && !lodgings.has(i.savedPlaceId));
  const needsCheck = visits.filter((i) => verificationInfo(i).needsCheck);
  return { total: visits.length, unconfirmed: needsCheck.length, legacy: visits.filter((i) => !verificationInfo(i).assessed).length };
}

export function VisitVerificationInfo({ item, onOpenPlace, compact = false }: { item: ItineraryItem; onOpenPlace: () => void; compact?: boolean }) {
  const { showDialog } = useAppDialog();
  const info = verificationInfo(item);
  // No certification marks; confirmed and user-selected details remain available.
  return <Pressable accessibilityRole="button" accessibilityLabel={`${item.placeName}: ${info.label}`} hitSlop={4} style={compact ? { minWidth: 36, minHeight: 44, alignItems: "center", justifyContent: "center" } : undefined}
    onPress={() => showDialog({ title: info.label, message: info.details, actions: [
      { label: '닫기', variant: 'ghost' }, { label: '지도에서 장소 확인', onPress: onOpenPlace },
    ] })}>
    <AppText variant="caption" color={colors.muted}>{compact ? "ⓘ" : `ⓘ ${info.label}`}</AppText>
  </Pressable>;
}

export function VisitVerificationSummary({ items, places }: { items: ItineraryItem[]; places: SavedPlace[] }) {
  const summary = verificationSummary(items, places);
  if (!summary.total || (!summary.unconfirmed && !summary.legacy)) return null;
  return <View style={{ gap: spacing.xs, paddingVertical: spacing.sm }} testID="visit-verification-summary">
    {summary.unconfirmed > 0 && <AppText variant="caption" color={colors.muted}>일부 장소 정보 확인이 필요해요 · 방문 {summary.total}곳 중 {summary.unconfirmed}곳</AppText>}
    {summary.legacy > 0 && <AppText variant="caption" color={colors.muted}>검증 정보가 없는 방문이 {summary.legacy}곳 있어요.</AppText>}
  </View>;
}
