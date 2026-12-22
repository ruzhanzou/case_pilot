"use client";

import { ArrowUpRight, Check, Copy, KeyRound, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  createAccessToken, listAccessTokens, openApiOrigin, revokeAccessToken,
  type Account, type SpaceAccessToken,
} from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./access-token-settings.module.css";

type Space = Account["spaces"][number];

export function AccessTokenSettings({ displayName, space }: { displayName: string; space?: Space }) {
  const { pick } = useI18n();
  const [open, setOpen] = useState(false);
  const label = pick(`Current user: ${displayName} · API access`, `当前用户：${displayName} · 开放接口`);
  useEffect(() => {
    if (!open) return;
    // Don't restore a one-time credential from the browser's back/forward cache.
    const dismiss = () => setOpen(false);
    window.addEventListener("pagehide", dismiss);
    return () => window.removeEventListener("pagehide", dismiss);
  }, [open]);

  return <>
    <button type="button" className={`management-avatar ${styles.avatar}`} disabled={!space}
      aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      {displayName.slice(0, 1).toUpperCase()}
      {space && <span aria-hidden="true">API</span>}
    </button>
    {open && space && <AccessTokenDialog space={space} onClose={() => setOpen(false)} />}
  </>;
}

function AccessTokenDialog({ space, onClose }: { space: Space; onClose: () => void }) {
  const { pick, locale } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [tokens, setTokens] = useState<SpaceAccessToken[]>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<"load" | "issue" | "revoke">();
  const [pending, setPending] = useState(false);
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState("");
  const origin = openApiOrigin();
  const formatTime = (date: string) => new Date(date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listAccessTokens(space.id, controller.signal).then(items => {
      if (!controller.signal.aborted) setTokens(items);
    }).catch(() => {
      if (!controller.signal.aborted) setError("load");
    });
    return () => controller.abort();
  }, [space.id, attempt]);

  const issue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !tokens || error || secret || confirm) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    if (!name) return;
    setPending(true);
    try {
      const { token, ...metadata } = await createAccessToken(space.id, {
        name, expires_in_days: Number(data.get("days")),
        scopes: data.has("generate") ? ["assets:read", "cases:generate"] : ["assets:read"],
      });
      setTokens([metadata, ...tokens]);
      setSecret(token);
    } catch {
      // A lost response may mean a token exists but its value cannot be recovered.
      setError("issue");
    } finally {
      setPending(false);
    }
  };

  const revoke = async (id: string) => {
    if (pending || !tokens || confirm !== id) return;
    setPending(true);
    try {
      await revokeAccessToken(space.id, id);
      setTokens(tokens.filter(item => item.id !== id));
    } catch {
      setError("revoke");
    } finally {
      setConfirm("");
      setPending(false);
    }
  };

  return <dialog className={styles.dialog} ref={ref} aria-labelledby="access-token-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header>
      <div>
        <h2 id="access-token-title"><KeyRound size={19} />{pick("API access", "开放接口")}</h2>
        <p>{space.name}</p>
      </div>
      <button type="button" className="management-icon-button" aria-label={pick("Close", "关闭")} onClick={onClose}>
        <X size={18} />
      </button>
    </header>
    <div className={styles.body}>
      <p>{pick("A token can read cases, collections, playlists and tasks in this space. It cannot change saved cases.",
        "令牌可读取当前空间的正式用例、用例集、Playlist 和执行任务，不能写入正式库。")}</p>
      {secret ? <OneTimeToken secret={secret} onDismiss={() => setSecret("")} /> : (
        <form className={styles.form} onSubmit={issue} autoComplete="off">
          <label>{pick("Token name", "令牌名称")}
            <input name="name" placeholder={pick("e.g. QA assistant", "例如测试助手")} required maxLength={80}
              pattern=".*\S.*" disabled={pending} />
          </label>
          <label>{pick("Valid for (days)", "有效期（天）")}
            <input name="days" type="number" min={1} max={365} defaultValue={30} required disabled={pending} />
          </label>
          <label className={styles.toggle}>
            <input name="generate" type="checkbox" disabled={pending} />
            {pick("Also allow draft generation", "额外允许生成草稿")}
          </label>
          <button className="management-button management-button--primary" type="submit"
            disabled={!tokens || !!error || pending || !!confirm}>
            {pick("Create token", "创建令牌")}
          </button>
        </form>
      )}
      {error && <div role="alert" className={styles.error}>
        {error === "issue" ? pick("Creation was not confirmed. Check the list and revoke any unusable token before trying again.",
          "未能确认创建结果。请刷新列表核对，若已创建但未获得令牌，请撤销后重新创建。")
          : error === "revoke" ? pick("Revocation was not confirmed. Refresh to check.", "未能确认撤销结果，请刷新核对。")
          : pick("Could not load tokens.", "暂时无法读取令牌列表。")}
        <button className="management-button" type="button"
          onClick={() => { setTokens(undefined); setError(undefined); setAttempt(value => value + 1); }}>
          {pick("Refresh list", "刷新列表")}
        </button>
      </div>}
      <details className={styles.guide}>
        <summary>{pick("Connect via API or MCP", "接入 API 或 MCP")}</summary>
        <a href={`${origin}/docs`} target="_blank" rel="noopener noreferrer">
          {pick("Open API docs", "打开 API 文档")} <ArrowUpRight size={14} />
        </a>
        <p>{pick("Store the token in the client's CASEPILOT_OPEN_TOKEN environment variable.", "在客户端用环境变量 CASEPILOT_OPEN_TOKEN 保存令牌。")}</p>
        <code>{`curl -H "Authorization: Bearer $CASEPILOT_OPEN_TOKEN" "${origin}/api/open/v1/catalog?kind=cases"`}</code>
        <p>{pick("For MCP over stdio, run the following in the CasePilot Python environment.",
          "使用 MCP 标准输入输出模式时，在 CasePilot 的 Python 环境运行以下命令。")}</p>
        <code>{`CASEPILOT_OPEN_API_URL=${origin} python -m casepilot_api.asset_mcp`}</code>
        <p>{pick("To generate drafts, grant that permission and set CASEPILOT_MCP_ENABLE_GENERATION=true.",
          "通过 MCP 生成草稿需勾选生成权限，并设置 CASEPILOT_MCP_ENABLE_GENERATION=true。")}</p>
      </details>
      <section aria-label={pick("Your tokens", "我的令牌")}>
        <h3>{pick("Your tokens", "我的令牌")}</h3>
        {!tokens && !error && <p role="status">{pick("Loading…", "正在加载…")}</p>}
        {tokens?.length === 0 && <p>{pick("No tokens in this space.", "当前空间暂无令牌。")}</p>}
        {tokens?.map(item => <div key={item.id} className={styles.item}>
          <div>
            <strong>{item.name}</strong>
            <small>{item.scopes.includes("cases:generate") ? pick("Read and generate drafts", "读取及生成草稿") : pick("Read only", "只读")}
              {" · "}{pick(`Expires ${formatTime(item.expires_at)}`, `到期时间 ${formatTime(item.expires_at)}`)}</small>
            <small>{item.last_used_at ? pick(`Last used ${formatTime(item.last_used_at)}`, `上次使用 ${formatTime(item.last_used_at)}`)
              : pick("Never used", "尚未使用")}</small>
          </div>
          {confirm === item.id ? <div className={styles.confirm}>
            <span>{pick("Clients using this token will lose access.", "撤销后，使用此令牌的客户端将无法继续访问。")}</span>
            <button type="button" className="management-button" disabled={pending} onClick={() => setConfirm("")}>
              {pick("Cancel", "取消")}
            </button>
            <button type="button" className={styles.revoke} disabled={pending} onClick={() => void revoke(item.id)}>
              {pick("Confirm revocation", "确认撤销")}
            </button>
          </div> : (
            <button type="button" className={styles.revoke} disabled={pending || !!secret || !!error}
              aria-label={pick(`Revoke ${item.name}`, `撤销 ${item.name}`)} onClick={() => setConfirm(item.id)}>
              {pick("Revoke", "撤销")}
            </button>
          )}
        </div>)}
      </section>
    </div>
  </dialog>;
}

function OneTimeToken({ secret, onDismiss }: { secret: string; onDismiss: () => void }) {
  const { pick } = useI18n();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState<"copied" | "manual">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setResult("copied");
    } catch {
      ref.current?.select();
      setResult("manual");
    }
  };
  return <div className={styles.issued}>
    <strong role="status">{pick("Save this token now. It is shown only once.", "令牌仅显示一次，请立即妥善保存。")}</strong>
    <textarea ref={ref} readOnly spellCheck={false} autoComplete="off" aria-label={pick("New token", "新令牌")} value={secret}
      onFocus={event => event.currentTarget.select()} />
    <div>
      <button type="button" className="management-button management-button--primary" onClick={() => void copy()}>
        {result === "copied" ? <><Check size={15} />{pick("Copied", "已复制")}</> : <><Copy size={15} />{pick("Copy token", "复制令牌")}</>}
      </button>
      <button type="button" className="management-button" onClick={onDismiss}>{pick("Saved", "我已保存")}</button>
      {result === "manual" && <span role="status">{pick("Copy the selected token manually.", "请手动复制选中的令牌。")}</span>}
    </div>
  </div>;
}
