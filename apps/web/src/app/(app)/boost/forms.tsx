"use client";

import { useState, useTransition } from "react";
import { ui } from "@/components/app/ui";
import { ACTION_LABELS, BOOST_ACTIONS, BOOST_METRICS, METRIC_LABELS, type BoostAction, type BoostMetric } from "@/lib/boost";
import { addRule, answerBoost, checkNow, removeRule, setRuleEnabled } from "./actions";

interface Account {
  id: string;
  name: string;
  label: string;
  comment: "yes" | "reconnect" | "no";
}

export function RuleForm({ accounts }: { accounts: Account[] }) {
  const [connectionId, setConnectionId] = useState(accounts[0]?.id ?? "");
  const [metric, setMetric] = useState<BoostMetric>("likes");
  const [threshold, setThreshold] = useState("100");
  const [action, setAction] = useState<BoostAction>("reply_link");
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const [automatic, setAutomatic] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const account = accounts.find((a) => a.id === connectionId) ?? accounts[0];
  const canComment = account?.comment === "yes";
  const chosen: BoostAction = canComment ? action : "repost";

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        setSaved(false);
        start(async () => {
          const result = await addRule({ connectionId, metric, threshold: Number(threshold), action: chosen, message, link, automatic });
          if (!result.ok) return setError(result.error);
          setSaved(true);
          setMessage("");
          setLink("");
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="boost-account" className={ui.label}>On this account</label>
          <select id="boost-account" className={ui.input} value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.name} ({a.label})</option>
            ))}
          </select>
        </div>
        <div className="flex gap-3">
          <div className="flex-1">
            <label htmlFor="boost-threshold" className={ui.label}>When a post reaches</label>
            <input
              id="boost-threshold"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              required
              className={ui.input}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
            />
          </div>
          <div className="flex-1">
            <label htmlFor="boost-metric" className={ui.label}>of these</label>
            <select id="boost-metric" className={ui.input} value={metric} onChange={(e) => setMetric(e.target.value as BoostMetric)}>
              {BOOST_METRICS.map((m) => <option key={m} value={m}>{METRIC_LABELS[m]}</option>)}
            </select>
          </div>
        </div>
      </div>

      <fieldset>
        <legend className={ui.label}>Amplivid should</legend>
        <div className="space-y-2">
          {BOOST_ACTIONS.map((a) => {
            const off = a === "reply_link" && !canComment;
            return (
              <label key={a} className={`flex items-start gap-2 text-sm ${off ? "text-muted" : "text-ink"}`}>
                <input type="radio" name="boost-action" className="mt-1" checked={chosen === a} disabled={off} onChange={() => setAction(a)} />
                <span>
                  {ACTION_LABELS[a]}
                  {a === "reply_link" && account?.comment === "no" ? ` (${account.label} doesn't let apps comment)` : null}
                  {a === "reply_link" && account?.comment === "reconnect" ? " (connect this account again on the Accounts page to allow it)" : null}
                  {a === "repost" ? " (only posts you published through Amplivid, because it needs the file)" : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {chosen === "reply_link" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="boost-link" className={ui.label}>Your link</label>
            <input
              id="boost-link"
              type="url"
              required
              placeholder="https://"
              className={ui.input}
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="boost-message" className={ui.label}>Words before the link (optional)</label>
            <input
              id="boost-message"
              type="text"
              maxLength={500}
              placeholder="Want the full guide? It's here:"
              className={ui.input}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>
        </div>
      ) : null}

      <fieldset>
        <legend className={ui.label}>How</legend>
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm text-ink">
            <input type="radio" name="boost-how" className="mt-1" checked={!automatic} onChange={() => setAutomatic(false)} />
            <span>Ask me first. It waits on this page until you say OK.</span>
          </label>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input type="radio" name="boost-how" className="mt-1" checked={automatic} onChange={() => setAutomatic(true)} />
            <span>Do it by itself, as soon as the number is reached.</span>
          </label>
        </div>
      </fieldset>

      <button type="submit" disabled={pending || !connectionId} className={ui.primary}>{pending ? "Saving…" : "Add rule"}</button>
      <div aria-live="polite">
        {error ? <p role="alert" className={ui.error}>{error}</p> : null}
        {saved ? <p className={ui.note}>Rule added. Amplivid checks about every half hour.</p> : null}
      </div>
    </form>
  );
}

export function RuleSwitch({ ruleId, enabled }: { ruleId: string; enabled: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (work: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const result = await work();
      setError(result.ok ? null : (result.error ?? "Couldn't save that."));
    });
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <button type="button" disabled={pending} className={`${ui.secondary} min-h-10`} onClick={() => run(() => setRuleEnabled(ruleId, !enabled))}>
          {enabled ? "Pause" : "Turn on"}
        </button>
        <button type="button" disabled={pending} className={ui.danger} onClick={() => run(() => removeRule(ruleId))}>Remove</button>
      </div>
      <p className="text-sm text-muted" aria-live="polite">{error ?? (enabled ? "On" : "Paused")}</p>
    </div>
  );
}

export function AnswerButtons({ actionId, status }: { actionId: string; status: "waiting" | "failed" }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const answer = (decision: "approve" | "skip" | "retry") =>
    start(async () => {
      const result = await answerBoost(actionId, decision);
      setError(result.ok ? null : result.error);
    });
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        {status === "waiting" ? (
          <>
            <button type="button" disabled={pending} className={`${ui.primary} min-h-10`} onClick={() => answer("approve")}>{pending ? "Working…" : "OK, do it"}</button>
            <button type="button" disabled={pending} className={`${ui.secondary} min-h-10`} onClick={() => answer("skip")}>Skip</button>
          </>
        ) : (
          <button type="button" disabled={pending} className={`${ui.secondary} min-h-10`} onClick={() => answer("retry")}>{pending ? "Working…" : "Try again"}</button>
        )}
      </div>
      {error ? <p role="alert" className="max-w-xs text-right text-sm text-body">{error}</p> : null}
    </div>
  );
}

export function CheckNowButton() {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-3">
      <p className="text-sm text-muted" aria-live="polite">{note}</p>
      <button
        type="button"
        disabled={pending}
        className={`${ui.secondary} min-h-10`}
        onClick={() =>
          start(async () => {
            const result = await checkNow();
            setNote(result.ok ? (result.note ?? null) : result.error);
          })
        }
      >
        {pending ? "Checking…" : "Check now"}
      </button>
    </div>
  );
}
