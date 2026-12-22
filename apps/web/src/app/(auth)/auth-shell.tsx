import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Lockup } from "@/components/brand-mark";
import { ui } from "@/components/app/ui";
import { signInWithGoogle } from "./actions";
import { NextField } from "./next-field";

export function AuthShell({ title, children, footer }: { title: string; children: ReactNode; footer: ReactNode }) {
  const google = process.env.NEXT_PUBLIC_GOOGLE_SIGN_IN === "1";
  return (
    <main className="flex min-h-full flex-1 items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <Link href="/" aria-label="Amplivid home" className="mb-8 inline-block">
          <Lockup size={28} />
        </Link>
        <h1 className={`${ui.h1} mb-6`}>{title}</h1>
        {google ? (
          <>
            <form action={signInWithGoogle}>
              <Suspense>
                <NextField />
              </Suspense>
              <button type="submit" className={`${ui.secondary} w-full`}>Continue with Google</button>
            </form>
            <p className="my-4 text-center text-xs uppercase tracking-wide text-muted">or with email</p>
          </>
        ) : null}
        {children}
        <p className="mt-6 text-sm text-muted">{footer}</p>
      </div>
    </main>
  );
}
