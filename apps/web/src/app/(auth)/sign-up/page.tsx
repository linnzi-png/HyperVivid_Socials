import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "../auth-form";
import { AuthShell } from "../auth-shell";

export const metadata: Metadata = { title: "Create your account" };

export default function SignUpPage() {
  return (
    <AuthShell
      title="Create your account"
      footer={<>Already have an account? <Link href="/sign-in" className="text-cyan underline">Sign in</Link></>}
    >
      <AuthForm mode="sign-up" />
    </AuthShell>
  );
}
