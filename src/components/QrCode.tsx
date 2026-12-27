import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { generateQrMatrix } from "../lib/qr";
import { colors } from "../theme";

interface QrCodeProps {
  value?: string;
  size?: number;
  fgColor?: string;
  bgColor?: string;
}

const FALLBACK_VALUE = "https://stampies.fintex.au";

export function QrCode({
  value = FALLBACK_VALUE,
  size = 160,
  fgColor = colors.darkText,
  bgColor = colors.white,
}: QrCodeProps) {
  const safeValue = value.trim().length > 0 ? value.trim() : FALLBACK_VALUE;
  const matrix = useMemo(() => generateQrMatrix(safeValue, "M"), [safeValue]);
  const cell = size / matrix.size;
  const quiet = Math.max(10, Math.round(size * 0.08));

  return (
    <View
      accessible
      accessibilityLabel="QR code"
      style={[
        styles.wrap,
        {
          backgroundColor: bgColor,
          padding: quiet,
          borderRadius: Math.min(20, Math.max(12, Math.round(size * 0.1))),
        },
      ]}
    >
      <View style={{ width: size, height: size }}>
        {matrix.cells.map((row, r) => (
          <View key={`qr-r-${r}`} style={styles.row}>
            {row.map((on, c) => (
              <View
                key={`qr-c-${r}-${c}`}
                style={{
                  width: cell,
                  height: cell,
                  backgroundColor: on ? fgColor : "transparent",
                }}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
  },
  wrap: {
    alignSelf: "center",
  },
});
