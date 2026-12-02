import { VisitVerificationInfo } from './visit-verification';
import type { ItineraryItem } from '../../api/itineraries.api';
import { Pressable, StyleSheet, View } from "react-native";
import { SortableItem } from "react-native-reanimated-dnd";

import { colors, spacing } from "@/shared/design/tokens";
import { AppText } from "@/shared/ui/app-text";

type Props = {
  verificationItem?: ItineraryItem;
  index: number;
  itemCount: number;
  maxIndex?: number;
  minIndex?: number;
  placeName: string;
  description?: string | null;
  scheduledTime?: string | null;
  timePrefix?: "도착" | "출발";
  fixed?: boolean;
  fixedLabel?: string;
  onEdit?: () => void;
  onPress: () => void;
  onRemove: () => void;
  onReorder: (targetIndex: number) => void;
};

export function DraggableItineraryItem({
  verificationItem,
  description,
  fixed = false,
  fixedLabel = "숙소",
  index,
  itemCount,
  maxIndex = itemCount - 1,
  minIndex = 0,
  onPress,
  onEdit,
  onRemove,
  onReorder,
  placeName,
  scheduledTime,
  timePrefix = "도착",
}: Props) {
  const movableCount = Math.max(1, maxIndex - minIndex + 1);
  const movablePosition = Math.min(movableCount, Math.max(1, index - minIndex + 1));
  const accessibilityActions = [
    ...(index > minIndex ? [{ name: "decrement" as const, label: "앞 순서로 이동" }] : []),
    ...(index < maxIndex ? [{ name: "increment" as const, label: "뒤 순서로 이동" }] : []),
  ];

  return <View style={styles.card}>
    <View style={styles.header}>
      {!fixed ? <>
        <SortableItem.Handle>
          <Pressable
            accessibilityActions={accessibilityActions}
            accessibilityHint="누른 채 위아래로 끌어 순서를 변경합니다"
            accessibilityLabel={`${placeName} 순서 이동`}
            accessibilityRole="adjustable"
            accessibilityValue={{ text: `${movablePosition}번째, 총 ${movableCount}곳` }}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "decrement") onReorder(index - 1);
              if (event.nativeEvent.actionName === "increment") onReorder(index + 1);
            }}
            style={styles.dragHandle}
            testID={`itinerary-drag-area-${placeName}`}
          >
            <AppText variant="heading" color={colors.primary}>⠿</AppText>
          </Pressable>
        </SortableItem.Handle>
        <Pressable accessibilityLabel={`${placeName} 지도에서 보기`} accessibilityRole="button" onPress={onPress} style={styles.placeContent}>
          <View style={styles.order}><AppText variant="caption" color={colors.primary}>{index + 1}</AppText></View>
          <View style={styles.placeText}>
            <AppText numberOfLines={description ? 1 : 2} variant="label" style={styles.name}>{placeName}</AppText>
            <AppText variant="caption" color={colors.muted}>{scheduledTime ? `${timePrefix} ${scheduledTime}` : `${timePrefix} 시간 미정`}</AppText>
            {Boolean(description) && <AppText numberOfLines={1} variant="caption" color={colors.muted}>{description}</AppText>}
          </View>
        </Pressable>
      </> : <>
        <View style={styles.fixedHandleSpacer} />
        <Pressable accessibilityLabel={`${placeName} 지도에서 보기`} accessibilityRole="button" onPress={onPress} style={styles.placeSummary}>
        <View style={styles.order}><AppText variant="caption" color={colors.primary}>{index + 1}</AppText></View>
        <View style={styles.placeText}>
          <AppText numberOfLines={description ? 1 : 2} variant="label" style={styles.name}>{placeName}</AppText>
          <AppText variant="caption" color={colors.muted}>{scheduledTime ? `${timePrefix} ${scheduledTime}` : `${timePrefix} 시간 미정`}</AppText>
            {Boolean(description) && <AppText numberOfLines={1} variant="caption" color={colors.muted}>{description}</AppText>}
        </View>
        </Pressable>
      </>}
      {!fixed && verificationItem && <VisitVerificationInfo item={verificationItem} onOpenPlace={onPress} compact />}
      {fixed && onEdit && <Pressable accessibilityLabel={`${placeName} ${fixedLabel} 수정`} hitSlop={8} onPress={onEdit} style={styles.edit}>
        <AppText variant="label" color={colors.primary}>수정</AppText>
      </Pressable>}
      {!fixed && <Pressable accessibilityLabel={`${placeName} 일정에서 제외`} hitSlop={8} onPress={onRemove} style={styles.remove}>
        <AppText variant="heading" color={colors.muted}>×</AppText>
      </Pressable>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  card: { height: 80, paddingHorizontal: spacing.md, borderBottomWidth: 1, borderColor: colors.line, borderRadius: 0, backgroundColor: colors.canvas },
  header: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dragHandle: { width: 32, minHeight: 44, alignItems: "center", justifyContent: "center" },
  fixedHandleSpacer: { width: 32 },
  placeContent: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  placeSummary: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  order: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.primarySoft },
  placeText: { flex: 1, justifyContent: "center" },
  name: { flexShrink: 1 },
  remove: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  edit: { minWidth: 44, minHeight: 40, alignItems: "center", justifyContent: "center" },
  travelRow: { marginTop: -spacing.xs, paddingLeft: 44 },
  details: { gap: 2, paddingLeft: 44 },
});
