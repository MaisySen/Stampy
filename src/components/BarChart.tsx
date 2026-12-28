import { ScrollView, StyleSheet, Text, View } from "react-native";
import { gradientChart, type, useTheme } from "../theme";

export interface ChartBarPoint {
  label: string;
  stamps: number;
}

interface BarChartProps {
  data: ChartBarPoint[];
  subtitle?: string;
}

export function BarChart({ data, subtitle }: BarChartProps) {
  const { theme } = useTheme();
  const max = Math.max(1, ...data.map((d) => d.stamps));
  const barPalette = theme.isDark
    ? ["#2E8B67", "#3AA27A", "#4EC492"]
    : ["#2D7A5B", "#1F5E45", "#154734"];
  const scrollable = data.length > 7;

  const bars = data.map((d, i) => {
    const isPeak = d.stamps > 0 && d.stamps === max;
    const barColor = isPeak
      ? theme.colors.lavender
      : barPalette[i % barPalette.length];
    return (
      <View
        key={`${d.label}-${i}`}
        style={scrollable ? styles.columnScroll : styles.column}
      >
        <View style={styles.barWrap}>
          <View
            style={[
              styles.bar,
              {
                backgroundColor: barColor,
                height: d.stamps === 0 ? 4 : Math.max(8, (d.stamps / max) * 116),
                opacity: d.stamps === 0 ? 0.3 : 1,
              },
            ]}
          />
        </View>
        <Text
          numberOfLines={1}
          style={[styles.day, { color: theme.colors.muted }]}
        >
          {d.label}
        </Text>
        <Text style={[styles.value, { color: theme.colors.text }]}>
          {d.stamps}
        </Text>
      </View>
    );
  });

  return (
    <View>
      {scrollable ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.barsScroll}
        >
          {bars}
        </ScrollView>
      ) : (
        <View style={styles.bars}>{bars}</View>
      )}
      {subtitle ? (
        <Text style={[styles.note, { color: theme.colors.faint }]}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

export function ChartLegend() {
  const { theme } = useTheme();
  return (
    <View style={styles.legend}>
      {gradientChart.map((c) => (
        <View key={c} style={[styles.swatch, { backgroundColor: c }]} />
      ))}
      <Text style={[styles.legendText, { color: theme.colors.muted }]}>
        Stamps recorded
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    borderRadius: 8,
    width: "100%",
  },
  barWrap: {
    alignItems: "flex-end",
    flex: 1,
    justifyContent: "flex-end",
    width: "100%",
  },
  bars: {
    flexDirection: "row",
    gap: 6,
    height: 164,
  },
  barsScroll: {
    flexDirection: "row",
    gap: 8,
    height: 164,
    paddingRight: 4,
  },
  column: {
    alignItems: "center",
    flex: 1,
  },
  columnScroll: {
    alignItems: "center",
    minWidth: 38,
    width: 38,
  },
  day: {
    marginTop: 8,
    ...type.caption,
  },
  legend: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    marginTop: 10,
  },
  legendText: {
    ...type.caption,
  },
  note: {
    marginTop: 10,
    ...type.caption,
  },
  swatch: {
    borderRadius: 999,
    height: 10,
    width: 10,
  },
  value: {
    fontSize: 12,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    marginTop: 2,
  },
});
