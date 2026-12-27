import { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import {
  ApiError,
  apiClient,
  resolveApiOrigin,
  saveApiOriginOverride,
} from "../lib/api";
import type { MerchantSummary, UserProfile } from "../lib/contracts";
import { spacing, type, useTheme } from "../theme";
import type { LegalPage } from "./LegalScreen";

type AuthMode = "signin" | "signup" | "invite";

interface AuthScreenProps {
  onAuthenticated: (payload: {
    user: UserProfile | null;
    merchants: MerchantSummary[];
  }) => void;
  onOpenLegal: (page: LegalPage) => void;
}

export function AuthScreen({ onAuthenticated, onOpenLegal }: AuthScreenProps) {
  const { theme } = useTheme();
  const [mode, setMode] = useState<AuthMode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  // Staff invite fields (M04)
  const [inviteToken, setInviteToken] = useState("");
  const [invitePin, setInvitePin] = useState("");

  // Forgot password modal (M04)
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [forgotStep, setForgotStep] = useState<"request" | "reset">("request");
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  const [forgotBusy, setForgotBusy] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Optional collapsible Server settings (runtime API origin override)
  const [serverOpen, setServerOpen] = useState(false);
  const [serverInput, setServerInput] = useState(apiClient.getBaseUrl());
  const [serverNotice, setServerNotice] = useState<string | null>(null);

  async function handleSaveServer() {
    setServerNotice(null);
    try {
      const next = await saveApiOriginOverride(serverInput);
      setServerInput(next);
      setServerNotice(`Using ${next}`);
    } catch (err) {
      setServerNotice(
        err instanceof Error ? err.message : "Enter a valid https:// server URL.",
      );
    }
  }

  async function handleResetServer() {
    setServerNotice(null);
    const next = await saveApiOriginOverride(null);
    setServerInput(next);
    setServerNotice(`Reset to default (${resolveApiOrigin()})`);
  }

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
  }

  async function handleSignIn() {
    setError(null);
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !password) {
      setError("Enter both your email address and password.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiClient.login({ email: trimmedEmail, password });
      onAuthenticated({ user: res.user, merchants: res.merchants ?? [] });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sign in failed. Check your credentials and connection.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSignUp() {
    setError(null);
    const trimmedName = name.trim();
    const trimmedEmail = email.trim().toLowerCase();
    if (trimmedName.length < 2) {
      setError("Enter your full name.");
      return;
    }
    if (!trimmedEmail.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (!acceptedTerms) {
      setError("You must accept the Terms of Use and Privacy Policy to continue.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiClient.signup({
        name: trimmedName,
        email: trimmedEmail,
        password,
        acceptedTerms: true,
      });
      onAuthenticated({ user: res.user, merchants: [] });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not create account. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAcceptInvite() {
    setError(null);
    const cleanToken = inviteToken.trim();
    const trimmedName = name.trim();
    const trimmedEmail = email.trim().toLowerCase();
    if (!cleanToken) {
      setError("Enter your staff invite code or token.");
      return;
    }
    if (trimmedName.length < 2 || !trimmedEmail.includes("@") || password.length < 8) {
      setError("Enter your name, email, and a password of at least 8 characters.");
      return;
    }
    if (invitePin.trim().length > 0 && !/^\d{4,6}$/.test(invitePin.trim())) {
      setError("Counter PIN must be 4 to 6 digits.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiClient.acceptInvite(cleanToken, {
        name: trimmedName,
        email: trimmedEmail,
        password,
        pin: invitePin.trim() || undefined,
      });
      const me = await apiClient.getMe();
      onAuthenticated({
        user: me.user,
        merchants: me.merchants.length > 0 ? me.merchants : [res.merchant],
      });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not accept invite. Verify the code with your manager.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotSubmit() {
    setForgotMessage(null);
    if (forgotStep === "request") {
      const target = forgotEmail.trim().toLowerCase();
      if (!target.includes("@")) {
        setForgotMessage("Enter the email address on your Stampies account.");
        return;
      }
      setForgotBusy(true);
      try {
        await apiClient.forgotPassword(target);
        setForgotMessage(
          "If an account exists for that email, a reset token has been sent.",
        );
        setForgotStep("reset");
      } catch (err) {
        setForgotMessage(
          err instanceof ApiError ? err.message : "Could not send reset email.",
        );
      } finally {
        setForgotBusy(false);
      }
      return;
    }

    if (!resetToken.trim() || newPassword.length < 8) {
      setForgotMessage("Enter the reset token and a new password (8+ chars).");
      return;
    }
    setForgotBusy(true);
    try {
      await apiClient.resetPassword(resetToken.trim(), newPassword);
      setForgotMessage("Password updated. You can sign in now.");
      setTimeout(() => {
        setForgotOpen(false);
        setForgotStep("request");
        setResetToken("");
        setNewPassword("");
      }, 900);
    } catch (err) {
      setForgotMessage(
        err instanceof ApiError ? err.message : "Could not reset password.",
      );
    } finally {
      setForgotBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={[styles.root, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <LinearGradient
          colors={theme.gradientHero}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.heroCard}
        >
          <Text style={styles.brandTag}>STAMPIES FOR MERCHANTS</Text>
          <Text style={styles.heroTitle}>
            Digital wallet loyalty, ready in minutes.
          </Text>
          <Text style={styles.heroSub}>
            Apple Wallet, Google Wallet, and live counter stamping in one app.
          </Text>
        </LinearGradient>

        <View
          style={[
            styles.modeRow,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          {(
            [
              { key: "signin", label: "Sign In" },
              { key: "signup", label: "Sign Up" },
              { key: "invite", label: "Staff Invite" },
            ] as const
          ).map((item) => {
            const active = mode === item.key;
            return (
              <TouchableOpacity
                key={item.key}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => switchMode(item.key)}
                style={[
                  styles.modeBtn,
                  active && { backgroundColor: theme.colors.lavender },
                ]}
              >
                <Text
                  style={[
                    styles.modeBtnText,
                    {
                      color: active
                        ? theme.colors.darkText
                        : theme.colors.muted,
                    },
                  ]}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          {mode === "invite" ? (
            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.colors.muted }]}>
                INVITE CODE OR TOKEN
              </Text>
              <TextInput
                value={inviteToken}
                onChangeText={setInviteToken}
                placeholder="Paste invite token from your manager"
                placeholderTextColor={theme.colors.faint}
                autoCapitalize="none"
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            </View>
          ) : null}

          {mode !== "signin" ? (
            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.colors.muted }]}>
                FULL NAME
              </Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Alex Morgan"
                placeholderTextColor={theme.colors.faint}
                autoCapitalize="words"
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            </View>
          ) : null}

          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.colors.muted }]}>
              EMAIL ADDRESS
            </Text>
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="owner@yourbusiness.com"
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />
          </View>

          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.colors.muted }]}>
              PASSWORD
            </Text>
            <View style={styles.passwordWrap}>
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder={
                  mode === "signin" ? "Enter your password" : "Minimum 8 characters"
                }
                placeholderTextColor={theme.colors.faint}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                style={[
                  styles.input,
                  styles.passwordInput,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
              <TouchableOpacity
                accessibilityLabel={showPassword ? "Hide password" : "Show password"}
                accessibilityRole="button"
                onPress={() => setShowPassword((v) => !v)}
                style={styles.eyeBtn}
              >
                <Ionicons
                  name={showPassword ? "eye-off-outline" : "eye-outline"}
                  size={20}
                  color={theme.colors.muted}
                />
              </TouchableOpacity>
            </View>
          </View>

          {mode === "invite" ? (
            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.colors.muted }]}>
                COUNTER PIN (OPTIONAL, 4-6 DIGITS)
              </Text>
              <TextInput
                value={invitePin}
                onChangeText={(v) => setInvitePin(v.replace(/[^0-9]/g, "").slice(0, 6))}
                placeholder="e.g. 2468"
                placeholderTextColor={theme.colors.faint}
                keyboardType="number-pad"
                secureTextEntry
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            </View>
          ) : null}

          {mode === "signup" ? (
            <TouchableOpacity
              accessibilityRole="checkbox"
              accessibilityState={{ checked: acceptedTerms }}
              onPress={() => setAcceptedTerms((v) => !v)}
              style={styles.checkboxRow}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    borderColor: acceptedTerms
                      ? theme.colors.lavenderDeep
                      : theme.colors.border,
                    backgroundColor: acceptedTerms
                      ? theme.colors.lavender
                      : "transparent",
                  },
                ]}
              >
                {acceptedTerms ? (
                  <Ionicons
                    name="checkmark"
                    size={16}
                    color={theme.colors.darkText}
                  />
                ) : null}
              </View>
              <Text style={[styles.termsText, { color: theme.colors.muted }]}>
                I agree to the{" "}
                <Text
                  onPress={() => onOpenLegal("terms")}
                  style={{ color: theme.colors.lavenderDeep, fontWeight: "600" }}
                >
                  Terms of Use
                </Text>{" "}
                and{" "}
                <Text
                  onPress={() => onOpenLegal("privacy")}
                  style={{ color: theme.colors.lavenderDeep, fontWeight: "600" }}
                >
                  Privacy Policy
                </Text>
                .
              </Text>
            </TouchableOpacity>
          ) : null}

          {error ? (
            <View
              style={[
                styles.errorBox,
                { borderColor: theme.colors.red, backgroundColor: "rgba(255,122,122,0.12)" },
              ]}
            >
              <Ionicons name="alert-circle" size={18} color={theme.colors.red} />
              <Text style={[styles.errorText, { color: theme.colors.red }]}>
                {error}
              </Text>
            </View>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            disabled={busy}
            onPress={
              mode === "signin"
                ? handleSignIn
                : mode === "signup"
                  ? handleSignUp
                  : handleAcceptInvite
            }
            style={[
              styles.primaryBtn,
              { backgroundColor: theme.colors.lavender },
              busy && styles.disabledBtn,
            ]}
          >
            {busy ? (
              <ActivityIndicator color={theme.colors.darkText} />
            ) : (
              <Text style={[styles.primaryBtnText, { color: theme.colors.darkText }]}>
                {mode === "signin"
                  ? "Sign In"
                  : mode === "signup"
                    ? "Create Merchant Account"
                    : "Join Team"}
              </Text>
            )}
          </TouchableOpacity>

          {mode === "signin" ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => {
                setForgotEmail(email);
                setForgotMessage(null);
                setForgotStep("request");
                setForgotOpen(true);
              }}
              style={styles.linkBtn}
            >
              <Text style={[styles.linkText, { color: theme.colors.lavenderDeep }]}>
                Forgot password?
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.footerLinks}>
          <TouchableOpacity onPress={() => onOpenLegal("privacy")}>
            <Text style={[styles.footerLink, { color: theme.colors.muted }]}>
              Privacy
            </Text>
          </TouchableOpacity>
          <Text style={{ color: theme.colors.faint }}>-</Text>
          <TouchableOpacity onPress={() => onOpenLegal("terms")}>
            <Text style={[styles.footerLink, { color: theme.colors.muted }]}>
              Terms
            </Text>
          </TouchableOpacity>
          <Text style={{ color: theme.colors.faint }}>-</Text>
          <TouchableOpacity onPress={() => onOpenLegal("support")}>
            <Text style={[styles.footerLink, { color: theme.colors.muted }]}>
              Support
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.serverWrap}>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => {
              setServerOpen((v) => !v);
              setServerInput(apiClient.getBaseUrl());
              setServerNotice(null);
            }}
            style={styles.serverToggle}
          >
            <Ionicons
              name={serverOpen ? "chevron-up" : "server-outline"}
              size={15}
              color={theme.colors.faint}
            />
            <Text style={[styles.serverToggleText, { color: theme.colors.faint }]}>
              Server settings
            </Text>
          </TouchableOpacity>

          {serverOpen ? (
            <View
              style={[
                styles.serverCard,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.label, { color: theme.colors.muted }]}>
                API SERVER ORIGIN
              </Text>
              <TextInput
                value={serverInput}
                onChangeText={setServerInput}
                placeholder={resolveApiOrigin()}
                placeholderTextColor={theme.colors.faint}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
              {serverNotice ? (
                <Text style={[styles.serverNotice, { color: theme.colors.muted }]}>
                  {serverNotice}
                </Text>
              ) : null}
              <View style={styles.serverActions}>
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={handleSaveServer}
                  style={[
                    styles.serverBtn,
                    { backgroundColor: theme.colors.lavender },
                  ]}
                >
                  <Text style={[styles.serverBtnText, { color: theme.colors.darkText }]}>
                    Save Origin
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={handleResetServer}
                  style={[
                    styles.serverBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <Text style={[styles.serverBtnText, { color: theme.colors.text }]}>
                    Reset Default
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
        </View>
      </ScrollView>

      <Modal
        visible={forgotOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setForgotOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.colors.text }]}>
                {forgotStep === "request" ? "Reset Password" : "Enter Reset Token"}
              </Text>
              <TouchableOpacity
                accessibilityLabel="Close reset password"
                onPress={() => setForgotOpen(false)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>

            {forgotStep === "request" ? (
              <TextInput
                value={forgotEmail}
                onChangeText={setForgotEmail}
                placeholder="owner@yourbusiness.com"
                placeholderTextColor={theme.colors.faint}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            ) : (
              <View style={{ gap: 10 }}>
                <TextInput
                  value={resetToken}
                  onChangeText={setResetToken}
                  placeholder="Reset token from email"
                  placeholderTextColor={theme.colors.faint}
                  autoCapitalize="none"
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      color: theme.colors.text,
                    },
                  ]}
                />
                <TextInput
                  value={newPassword}
                  onChangeText={setNewPassword}
                  placeholder="New password (8+ characters)"
                  placeholderTextColor={theme.colors.faint}
                  secureTextEntry
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      color: theme.colors.text,
                    },
                  ]}
                />
              </View>
            )}

            {forgotMessage ? (
              <Text style={[styles.modalMsg, { color: theme.colors.muted }]}>
                {forgotMessage}
              </Text>
            ) : null}

            <TouchableOpacity
              disabled={forgotBusy}
              onPress={handleForgotSubmit}
              style={[
                styles.primaryBtn,
                { backgroundColor: theme.colors.lavender, marginTop: 14 },
              ]}
            >
              {forgotBusy ? (
                <ActivityIndicator color={theme.colors.darkText} />
              ) : (
                <Text
                  style={[styles.primaryBtnText, { color: theme.colors.darkText }]}
                >
                  {forgotStep === "request" ? "Send Reset Email" : "Update Password"}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  brandTag: {
    color: "#17171E",
    ...type.label,
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 14,
    marginTop: 14,
    padding: 18,
  },
  checkbox: {
    alignItems: "center",
    borderRadius: 7,
    borderWidth: 1.5,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  checkboxRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: spacing.touchMin,
  },
  closeIcon: {
    alignItems: "center",
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  disabledBtn: {
    opacity: 0.6,
  },
  errorBox: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    padding: 12,
  },
  errorText: {
    flex: 1,
    ...type.caption,
  },
  eyeBtn: {
    alignItems: "center",
    height: spacing.touchMin,
    justifyContent: "center",
    position: "absolute",
    right: 4,
    top: 2,
    width: spacing.touchMin,
  },
  field: {
    gap: 6,
  },
  footerLink: {
    ...type.caption,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  footerLinks: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    marginTop: 20,
  },
  heroCard: {
    borderRadius: spacing.radiusCard,
    gap: 8,
    padding: 22,
  },
  heroSub: {
    color: "#17171E",
    opacity: 0.82,
    ...type.body,
  },
  heroTitle: {
    color: "#17171E",
    ...type.title,
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    fontSize: 15,
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  label: {
    ...type.label,
  },
  linkBtn: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: spacing.touchMin,
  },
  linkText: {
    ...type.bodyStrong,
  },
  modalBackdrop: {
    backgroundColor: "rgba(0,0,0,0.65)",
    flex: 1,
    justifyContent: "center",
    padding: spacing.screen,
  },
  modalCard: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    padding: 20,
  },
  modalHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  modalMsg: {
    marginTop: 10,
    ...type.caption,
  },
  modalTitle: {
    ...type.section,
  },
  modeBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flex: 1,
    justifyContent: "center",
    minHeight: spacing.touchMin,
  },
  modeBtnText: {
    fontSize: 13,
    fontWeight: "700",
  },
  modeRow: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    marginTop: 16,
    padding: 4,
  },
  passwordInput: {
    paddingRight: 52,
  },
  passwordWrap: {
    position: "relative",
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 52,
    paddingHorizontal: 18,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
  root: {
    flex: 1,
  },
  scroll: {
    paddingBottom: 48,
    paddingHorizontal: spacing.screen,
    paddingTop: 16,
  },
  serverActions: {
    flexDirection: "row",
    gap: 10,
  },
  serverBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flex: 1,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    paddingHorizontal: 14,
  },
  serverBtnText: {
    fontSize: 13,
    fontWeight: "700",
  },
  serverCard: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 10,
    marginTop: 8,
    padding: 14,
  },
  serverNotice: {
    ...type.caption,
  },
  serverToggle: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: spacing.touchMin,
  },
  serverToggleText: {
    ...type.caption,
  },
  serverWrap: {
    marginTop: 8,
  },
  termsText: {
    flex: 1,
    ...type.caption,
  },
});
