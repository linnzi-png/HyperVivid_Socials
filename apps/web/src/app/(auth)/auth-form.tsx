"use client";

import Link from "next/link";
import { useActionState } from "react";
import { ui } from "@/components/app/ui";
import { type AuthFormState, signIn, signUp } from "./actions";

export function AuthForm({ mode, next }: { mode: "sign-in" | "sign-up"; next?: string }) {
  const [state, action, pending] = useActionState<AuthFormState, FormData>(mode === "sign-in" ? signIn : signUp, {});
  const signingUp = mode === "sign-up";

  if (state.message) {
    return (
      <p role="status" className={ui.note}>
        {state.message}
      </p>
    );
  }

  return (
    <form action={action} className="space-y-4" noValidate>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      {signingUp ? (
        <div>
          <label htmlFor="displayName" className={ui.label}>Your name</label>
          <input id="displayName" name="displayName" autoComplete="name" required maxLength={80} className={ui.input} />
        </div>
      ) : null}
      <div>
        <label htmlFor="email" className={ui.label}>Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required defaultValue={state.email} className={ui.input} />
      </div>
      <div>
        <label htmlFor="password" className={ui.label}>Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete={signingUp ? "new-password" : "current-password"}
          required
          minLength={8}
          className={ui.input}
        />
        {signingUp ? <p className="mt-1 text-xs text-muted">At least 8 characters.</p> : null}
      </div>
      {signingUp ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="ageConfirmed" required className="mt-1" />
          <span>
            I&apos;m 18 or older and agree to the <Link href="/terms" className="text-cyan underline">Terms</Link> and{" "}
            <Link href="/privacy" className="text-cyan underline">Privacy Policy</Link>.
          </span>
        </label>
      ) : null}
      {state.error ? <p role="alert" className={ui.error}>{state.error}</p> : null}
      <button type="submit" disabled={pending} className={`${ui.primary} w-full`}>
        {pending ? "One moment…" : signingUp ? "Create account" : "Sign in"}
      </button>
    </form>
  );
}
