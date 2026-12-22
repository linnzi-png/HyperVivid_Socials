"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { NEXT_COOKIE, safeNext } from "@/lib/safe-redirect";

export interface AuthFormState {
  error?: string;
  message?: string;
  email?: string;
}

const credentials = z.object({
  email: z.email("Enter a valid email address.").max(320),
  password: z.string().min(8, "Use at least 8 characters for your password.").max(200),
});

async function origin(): Promise<string> {
  const h = await headers();
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function signIn(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const parsed = credentials.safeParse({ email: form.get("email"), password: form.get("password") });
  const email = String(form.get("email") ?? "");
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    return {
      error: error.code === "email_not_confirmed"
        ? "Confirm your email first. We sent you a link when you signed up."
        : "That email and password don't match an account.",
      email,
    };
  }
  redirect(safeNext(String(form.get("next") ?? "")));
}

const signUpInput = credentials.extend({
  displayName: z.string().trim().min(1, "Tell us your name.").max(80),
  ageConfirmed: z.literal("on", { error: "You need to be 18 or older to use Amplivid." }),
});

export async function signUp(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const email = String(form.get("email") ?? "");
  const parsed = signUpInput.safeParse({
    email: form.get("email"),
    password: form.get("password"),
    displayName: form.get("displayName"),
    ageConfirmed: form.get("ageConfirmed"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, email };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: { display_name: parsed.data.displayName },
      emailRedirectTo: `${await origin()}/auth/callback?next=/home`,
    },
  });
  if (error) {
    return { error: error.code === "weak_password" ? "Pick a stronger password." : "We couldn't create that account. Try again.", email };
  }
  if (data.session) redirect("/home");
  return { message: `Check ${parsed.data.email} for a link to confirm your account.`, email };
}

export async function signInWithGoogle(form: FormData): Promise<void> {
  // Where to land afterwards is kept in a short-lived cookie, not in the address Google returns to,
  // so the return address stays the one Supabase already allows.
  const next = safeNext(String(form.get("next") ?? ""));
  const jar = await cookies();
  if (next !== "/home") {
    jar.set(NEXT_COOKIE, next, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 600, path: "/auth/callback" });
  } else {
    jar.delete({ name: NEXT_COOKIE, path: "/auth/callback" });
  }
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${await origin()}/auth/callback?next=/home` },
  });
  if (error || !data.url) redirect("/sign-in?error=google");
  redirect(data.url);
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/sign-in");
}
