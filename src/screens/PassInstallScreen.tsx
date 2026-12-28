import { useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as WebBrowser from "expo-web-browser";
import { ApiError, apiClient } from "../lib/api";
import type { ProgramRecord } from "../lib/contracts";
import { QrCode } from "../components/QrCode";
import { spacing, type, useTheme } from "../theme";

interface PassInstallScreenProps {
  program: ProgramRecord;
  onClose: () => void;
}

export function PassInstallScreen({ program, onClose }: PassInstallScreenProps) {
  const { theme } = useTheme();
  const [busy, setBusy] = useState(false);
  const [issuedMemberCode, setIssuedMemberCode] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function openExternalUrl(url: string) {
    if (Platform.OS === "web") {
      await Linking.openURL(url);
      return;
    }
    await WebBrowser.openBrowserAsync(url);
  }

  async function handleInstall(target: "apple" | "google" | "web") {
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const enrolled = await apiClient.enrollPublicProgram(program.publicCode, {
        customerName: "Preview Card",
        marketingOptIn: false,
        isTest: true,
      });

      const rawMemberCode = (enrolled as { memberCode?: string | null })
        .memberCode;
      const formattedMemberCode =
        typeof rawMemberCode === "string" && rawMemberCode.trim() !== ""
          ? `#${rawMemberCode.trim().replace(/^#/, "")}`
          : null;
      setIssuedMemberCode(formattedMemberCode);

      if (target === "apple") {
        if (enrolled.appleGrant?.token) {
          const pkpassUrl = `${apiClient.getBaseUrl()}/api/v1/public/wallet/apple/${encodeURIComponent(enrolled.appleGrant.token)}`;
          await openExternalUrl(pkpassUrl);
          setStatusMessage(
            "Opened Apple Wallet preview card handoff in Safari. Tap Add in the sheet to save.",
          );
        } else {
          await openExternalUrl(enrolled.cardUrl);
          setStatusMessage("Opened your live web preview card.");
        }
        return;
      }

      if (target === "google") {
        if (enrolled.googleGrant?.token) {
          const { saveUrl } = await apiClient.requestGoogleWalletSaveUrl(
            enrolled.googleGrant.token,
          );
          await openExternalUrl(saveUrl);
          setStatusMessage("Opened Google Wallet Save URL for preview card.");
        } else {
          await openExternalUrl(enrolled.cardUrl);
          setStatusMessage(
            "Opened your live Digital Web Pass preview card (Google Wallet issuer is not configured on this server).",
          );
        }
        return;
      }

      await openExternalUrl(enrolled.cardUrl);
      setStatusMessage("Opened live Web Pass preview card in browser.");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not issue preview card. Verify the program is published and server is reachable.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleShare() {
    try {
      await Share.share({
        message: `Join ${program.businessName} on Stampies: ${program.shareUrl}`,
        url: program.shareUrl,
      });
    } catch {
      // Dismissed
    }
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <View style={styles.header}>
        <TouchableOpacity
          accessibilityLabel="Close preview card install"
          accessibilityRole="button"
          onPress={onClose}
          style={[
            styles.iconBtn,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
          Preview & Add My Card
        </Text>
        <View style={{ width: spacing.touchMin }} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.kicker, { color: theme.colors.muted }]}>
            MERCHANT PREVIEW CARD
          </Text>
          <Text style={[styles.title, { color: theme.colors.text }]}>
            {program.businessName}
          </Text>
          <Text style={[styles.body, { color: theme.colors.muted }]}>
            {program.target} stamps for {program.rewardText}. Preview cards are
            excluded from live customer lists and analytics so you can safely
            try your Wallet card on your own phone.
          </Text>

          <View style={styles.qrCenter}>
            <QrCode value={program.shareUrl} size={172} />
            <Text style={[styles.caption, { color: theme.colors.muted }]}>
              Scan from another phone to preview customer enrollment
            </Text>
          </View>

          {Platform.OS === "ios" || Platform.OS === "web" ? (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void handleInstall("apple")}
              style={[
                styles.primaryBtn,
                { backgroundColor: theme.colors.lavender },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={theme.colors.darkText} />
              ) : (
                <>
                  <Ionicons
                    name="wallet-outline"
                    size={20}
                    color={theme.colors.darkText}
                  />
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText },
                    ]}
                  >
                    Add to Apple Wallet
                  </Text>
                </>
              )}
            </TouchableOpacity>
          ) : null}

          {Platform.OS === "android" || Platform.OS === "web" ? (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void handleInstall("google")}
              style={[
                styles.primaryBtn,
                { backgroundColor: theme.colors.green },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={theme.colors.darkText} />
              ) : (
                <>
                  <Ionicons
                    name="card-outline"
                    size={20}
                    color={theme.colors.darkText}
                  />
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText },
                    ]}
                  >
                    Open Wallet / Digital Pass
                  </Text>
                </>
              )}
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void handleInstall("web")}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons name="globe-outline" size={18} color={theme.colors.text} />
            <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
              Open Web Pass Card
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void handleShare()}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons name="share-outline" size={18} color={theme.colors.text} />
            <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
              Share Enrollment Link
            </Text>
          </TouchableOpacity>

          {issuedMemberCode ? (
            <View
              style={[
                styles.memberBadge,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.kicker, { color: theme.colors.muted }]}>
                PREVIEW MEMBER CODE
              </Text>
              <Text style={[styles.memberCodeText, { color: theme.colors.text }]}>
                {issuedMemberCode}
              </Text>
            </View>
          ) : null}

          {statusMessage ? (
            <Text style={[styles.statusText, { color: theme.colors.green }]}>
              {statusMessage}
            </Text>
          ) : null}

          {error ? (
            <Text style={[styles.statusText, { color: theme.colors.red }]}>
              {error}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    ...type.body,
  },
  caption: {
    ...type.caption,
    textAlign: "center",
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 12,
    padding: spacing.card,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: spacing.screen,
    paddingVertical: 10,
  },
  headerTitle: {
    ...type.section,
  },
  iconBtn: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  kicker: {
    ...type.label,
  },
  memberBadge: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  memberCodeText: {
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: 1,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 52,
    paddingHorizontal: 18,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
  qrCenter: {
    alignItems: "center",
    gap: 10,
    marginVertical: 6,
  },
  root: {
    flex: 1,
  },
  scroll: {
    paddingBottom: 48,
    paddingHorizontal: spacing.screen,
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  statusText: {
    ...type.caption,
    fontWeight: "600",
  },
  title: {
    ...type.title,
  },
});
