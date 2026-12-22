"use client";

import { CaseManagementApp } from "@/components/case-management-app";
import {
  getCurrentAccount,
  getLoginOptions,
  loginAccount,
  loginDemoAccount,
  logoutAccount,
  registerAccount,
  type Account,
} from "@/lib/casepilot-api";
import type { CasePilotRoute } from "@/lib/casepilot-route";
import { I18nProvider, LanguageSwitcher, useI18n } from "@/lib/i18n";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  LoaderCircle,
} from "lucide-react";
import { useEffect, useState } from "react";

type AuthMode = "login" | "register";
const defaultUsername = process.env.NEXT_PUBLIC_CASEPILOT_DEFAULT_USERNAME?.trim() ?? "";

export function AuthenticatedApp({ route }: { route: CasePilotRoute }) {
  return (
    <I18nProvider>
      <AuthenticatedAppContent route={route} />
    </I18nProvider>
  );
}

function AuthenticatedAppContent({ route }: { route: CasePilotRoute }) {
  const { t } = useI18n();
  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [mode, setMode] = useState<AuthMode>("login");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void getCurrentAccount()
      .then((result) => active && setAccount(result))
      .catch(() => undefined)
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loading || account) return;
    const controller = new AbortController();
    void getLoginOptions(controller.signal)
      .then((options) => {
        if (!controller.signal.aborted) setDemoEnabled(options.demo_enabled === true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDemoEnabled(false);
      });
    return () => controller.abort();
  }, [loading, account]);

  const submit = async (formData?: FormData) => {
    setSubmitting(true);
    setError("");
    try {
      if (!formData) {
        setAccount(await loginDemoAccount());
        return;
      }
      const email = String(formData.get("email") ?? "").trim();
      const password = String(formData.get("password") ?? "");
      setAccount(mode === "login"
        ? await loginAccount({ email, password })
        : await registerAccount({
            display_name: String(formData.get("display_name") ?? ""),
            email,
            password,
          }));
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : "";
      if (!formData) {
        setDemoEnabled(false);
        setError(t("auth.error.demo"));
        return;
      }
      if (code === "invalid_auth_input") {
        setError(t("auth.error.format"));
        return;
      }
      setError(
        code === "invalid_credentials"
          ? t("auth.error.invalid")
          : code === "email_already_registered"
            ? t("auth.error.exists")
            : t("auth.error.offline"),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const logout = async () => {
    await logoutAccount().catch(() => undefined);
    setDemoEnabled(false);
    setAccount(null);
    setMode("login");
  };

  if (loading) {
    return (
      <main className="auth-loading">
        <LanguageSwitcher />
        <LoaderCircle size={24} className="auth-spinner" />
        <span>{t("auth.loading")}</span>
      </main>
    );
  }

  if (account) {
    return (
      <CaseManagementApp account={account} onLogout={logout} route={route} />
    );
  }

  return (
    <main className="auth-shell">
      <LanguageSwitcher />
      <section className="auth-story">
        <div className="auth-brand"><ClipboardCheck size={18} />CasePilot</div>
        <div>
          <span className="eyebrow">{t("auth.eyebrow")}</span>
          <h1>{t("auth.title.line1")}<br />{t("auth.title.line2")}</h1>
          <p>{t("auth.description")}</p>
        </div>
        <div className="auth-flow">
          <span><b>01</b>{t("auth.step.login")}</span>
          <span><b>02</b>{t("auth.step.manage")}</span>
          <span><b>03</b>{t("auth.step.execute")}</span>
        </div>
      </section>

      <section className="auth-card" aria-labelledby="auth-title">
        <AnimatePresence mode="wait">
          <motion.div
            key={mode}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
          >
            <div className="auth-card__head">
              <span className="auth-card__mark"><CheckCircle2 size={20} /></span>
              <h2 id="auth-title">{mode === "login" ? t("auth.welcome") : t("auth.createAccount")}</h2>
              <p>{mode === "login" ? t("auth.loginHint") : t("auth.registerHint")}</p>
            </div>
            <form className="auth-form" onSubmit={(event) => {
              event.preventDefault();
              void submit(new FormData(event.currentTarget));
            }}>
              {mode === "register" && (
                <label>
                  {t("auth.displayName")}
                  <input
                    name="display_name"
                    minLength={2}
                    maxLength={120}
                    autoComplete="name"
                    required
                  />
                </label>
              )}
              <label>
                {t("auth.identifier")}
                <input
                  name="email"
                  type="text"
                  defaultValue={mode === "login" ? defaultUsername : ""}
                  maxLength={320}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              </label>
              <label>
                {t("auth.password")}
                <input
                  name="password"
                  type="password"
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  placeholder={mode === "register" ? t("auth.passwordHint") : undefined}
                  minLength={mode === "register" ? 10 : 1}
                  maxLength={128}
                  required
                />
              </label>
              {error && <div className="auth-error" role="alert">{error}</div>}
              <button className="auth-submit" type="submit" disabled={submitting}>
                {submitting ? <LoaderCircle size={16} className="auth-spinner" /> : null}
                {mode === "login" ? t("auth.loginSubmit") : t("auth.registerSubmit")}
                {!submitting && <ArrowRight size={16} />}
              </button>
            </form>
            <button
              className="auth-switch"
              type="button"
              disabled={submitting}
              onClick={() => {
                setMode(mode === "login" ? "register" : "login");
                setError("");
              }}
            >
              {mode === "login" ? t("auth.createPrompt") : t("auth.loginPrompt")}
            </button>
            {mode === "login" && demoEnabled && (
              <div className="auth-demo-note">
                <button type="button" disabled={submitting} onClick={() => void submit()}>
                  {t("auth.demo")}
                </button>
                <span>{t("auth.demoHint")}</span>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </section>
    </main>
  );
}
