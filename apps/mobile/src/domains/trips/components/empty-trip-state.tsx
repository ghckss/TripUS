import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { colors, radius, spacing } from "@/shared/design/tokens";
import { AppText } from "@/shared/ui/app-text";
import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";

export const featuredDestinations = [
  { name: "서울", imageUrl: "https://images.unsplash.com/photo-1517154421773-0529f29ea451?auto=format&fit=crop&w=1200&q=82" },
  { name: "도쿄", imageUrl: "https://images.unsplash.com/photo-1503899036084-c55cdd92da26?auto=format&fit=crop&w=1200&q=82" },
  { name: "파리", imageUrl: "https://images.unsplash.com/photo-1502602898657-3e91760cbb34?auto=format&fit=crop&w=1200&q=82" },
  { name: "뉴욕", imageUrl: "https://images.unsplash.com/photo-1522083165195-3424ed129620?auto=format&fit=crop&w=1200&q=82" },
  { name: "런던", imageUrl: "https://images.unsplash.com/photo-1513635269975-59663e0ac1ad?auto=format&fit=crop&w=1200&q=82" },
  { name: "로마", imageUrl: "https://images.unsplash.com/photo-1552832230-c0197dd311b5?auto=format&fit=crop&w=1200&q=82" },
  { name: "바르셀로나", imageUrl: "https://images.unsplash.com/photo-1539037116277-4db20889f2d4?auto=format&fit=crop&w=1200&q=82" },
  { name: "시드니", imageUrl: "https://images.unsplash.com/photo-1506973035872-a4ec16b8e8d9?auto=format&fit=crop&w=1200&q=82" },
  { name: "싱가포르", imageUrl: "https://images.unsplash.com/photo-1525625293386-3f8f99389edd?auto=format&fit=crop&w=1200&q=82" },
  { name: "방콕", imageUrl: "https://images.unsplash.com/photo-1508009603885-50cf7c579365?auto=format&fit=crop&w=1200&q=82" },
] as const;

export function EmptyTripState({ hasTravelHistory, onCreate }: { hasTravelHistory: boolean; onCreate: () => void }) {
  const [destination] = useState(() => featuredDestinations[Math.floor(Math.random() * featuredDestinations.length)]);
  return <Card style={styles.card}>
    <View style={styles.imageFrame}>
      <Image accessibilityLabel={`${destination.name} 여행 풍경`} cachePolicy="memory-disk" contentFit="cover" source={{ uri: destination.imageUrl }} style={StyleSheet.absoluteFill} transition={180} />
      <View style={styles.scrim} />
      <AppText variant="label" color={colors.white} style={styles.destination}>{destination.name}</AppText>
    </View>
    <View style={styles.copy}>
      <AppText variant="title">{hasTravelHistory ? "다음 여행을 시작해 볼까요?" : "첫 여행을 시작해 볼까요?"}</AppText>
      <Button label={hasTravelHistory ? "새 여행 만들기" : "첫 여행 만들기"} onPress={onCreate} />
    </View>
  </Card>;
}

const styles = StyleSheet.create({
  card: { padding: 0, gap: 0, overflow: "hidden" },
  imageFrame: { width: "100%", aspectRatio: 16 / 9, backgroundColor: colors.line },
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: `${colors.ink}24` },
  destination: { position: "absolute", left: spacing.md, bottom: spacing.md, borderRadius: radius.pill, backgroundColor: `${colors.ink}99`, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  copy: { gap: spacing.md, padding: spacing.lg },
});
