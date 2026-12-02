import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ui } from "@/components/app/ui";
import { safeNext } from "@/lib/safe-redirect";
import { AuthForm } from "../auth-form";
import { AuthShell } from "../auth-shell";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  link: "That sign-in link has expired or was already used. Sign in again.",
  google: "Google sign-in didn't work. Try again or use your email.",
};

async function Form({ searchParams }: PageProps<"/sign-in">) {
  const params = await searchParams;
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;
  const next = typeof params.next === "string" ? safeNext(params.next) : undefined;
  return (
    <>
      {error ? <p role="alert" className={`${ui.error} mb-4`}>{error}</p> : null}
      <AuthForm mode="sign-in" next={next} />
    </>
  );
}

export default function SignInPage(props: PageProps<"/sign-in">) {
  return (
    <AuthShell
      title="Welcome back"
      footer={<>New to Amplivid? <Link href="/sign-up" className="text-cyan underline">Create an account</Link></>}
    >
      <Suspense>
        <Form {...props} />
      </Suspense>
    </AuthShell>
  );
}
