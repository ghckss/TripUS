import { useEffect, useState } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

import { colors, radius, spacing } from "@/shared/design/tokens";
import { FieldIllustration } from "@/shared/ui/field-notes";
import { AppText } from "@/shared/ui/app-text";
import { Screen } from "@/shared/ui/screen";

const fullPlanStages = [
  { title: "여행을 살펴보고 있어요", detail: "여행에 어울리는 장소를 살펴보고 있어요." },
  { title: "하루의 흐름을 만들고 있어요", detail: "일정이 자연스럽게 이어지도록 정리하고 있어요." },
  { title: "여행을 편안하게 다듬고 있어요", detail: "부담 없이 즐길 수 있는 일정을 준비하고 있어요." },
  { title: "새로운 즐거움을 더하고 있어요", detail: "여행에서 만날 특별한 순간을 채우고 있어요." },
  { title: "마지막으로 확인하고 있어요", detail: "곧 완성된 일정을 보여드릴게요." },
] as const;

function loadingStages(dayLabel?: string) {
  if (!dayLabel) return fullPlanStages;
  return [
    { title: `${dayLabel} 일정을 살펴보고 있어요`, detail: "더 좋은 하루를 위해 일정을 확인하고 있어요." },
    { title: "하루의 흐름을 만들고 있어요", detail: "일정이 자연스럽게 이어지도록 정리하고 있어요." },
    { title: "여행을 편안하게 다듬고 있어요", detail: "부담 없이 즐길 수 있는 일정을 준비하고 있어요." },
    { title: "새로운 즐거움을 더하고 있어요", detail: "여행에서 만날 특별한 순간을 채우고 있어요." },
    { title: `${dayLabel} 일정을 확인하고 있어요`, detail: "곧 새 일정을 보여드릴게요." },
  ] as const;
}

export function AiPlanLoadingScreen({ dayLabel }: { dayLabel?: string }) {
  const [stageIndex, setStageIndex] = useState(0);
  const [rotation] = useState(() => new Animated.Value(0));
  const [pulse] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const rotationAnimation = Animated.loop(Animated.timing(rotation, {
      toValue: 1,
      duration: 1800,
      easing: Easing.linear,
      useNativeDriver: true,
    }));
    const pulseAnimation = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    rotationAnimation.start();
    pulseAnimation.start();
    const stages = loadingStages(dayLabel);
    const stageTimer = setInterval(() => {
      setStageIndex((current) => Math.min(current + 1, stages.length - 1));
    }, 3500);
    return () => {
      clearInterval(stageTimer);
      rotationAnimation.stop();
      pulseAnimation.stop();
    };
  }, [dayLabel, pulse, rotation]);

  const stages = loadingStages(dayLabel);
  const stage = stages[stageIndex];
  const rotate = rotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] });

  return <Screen
    contentStyle={styles.screenContent}
    scrollEnabled={false}
    testID="ai-plan-loading"
  >
    <View accessibilityLiveRegion="polite" style={styles.copy}>
      <AppText variant="title" style={styles.title}>{stage.title}</AppText>
      <AppText color={colors.muted} style={styles.detail}>{stage.detail}</AppText>
    </View>

    <View accessibilityLabel={dayLabel ? `AI가 ${dayLabel} 일정을 업데이트하는 중` : "AI가 여행 일정을 생성하는 중"} accessibilityRole="progressbar" style={styles.animationArea}>
      <Animated.View style={[styles.orbit, { transform: [{ rotate }] }]}>
        <View style={styles.orbitDot} />
      </Animated.View>
      <Animated.View style={[styles.centerBubble, { transform: [{ scale }] }]}>
        <FieldIllustration kind="park" />
      </Animated.View>
    </View>

    <AppText variant="caption" color={colors.muted} style={styles.waitMessage}>
      여행 기간과 장소 수에 따라 잠시 시간이 걸릴 수 있어요.
    </AppText>
  </Screen>;
}

const styles = StyleSheet.create({
  screenContent: { flexGrow: 1, justifyContent: "space-between", paddingTop: spacing.xxl, paddingBottom: spacing.xxl },
  copy: { gap: spacing.sm },
  title: { maxWidth: 300 },
  detail: { maxWidth: 320 },
  animationArea: { alignItems: "center", justifyContent: "center", alignSelf: "center", width: 220, height: 220 },
  orbit: { position: "absolute", width: 184, height: 184, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line },
  orbitDot: { position: "absolute", top: 14, right: 18, width: 14, height: 14, borderRadius: radius.pill, backgroundColor: colors.secondary },
  centerBubble: { width: 124, height: 124, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", backgroundColor: colors.primarySoft },
  emoji: { fontSize: 54, lineHeight: 66 },
  waitMessage: { textAlign: "center" },
});
