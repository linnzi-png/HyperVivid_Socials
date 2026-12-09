import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { routes, site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Account deleted",
  robots: { index: false },
};

export default function AccountDeletedPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-16 sm:px-6">
        <h1 className="font-display text-3xl font-extrabold leading-tight text-ink sm:text-4xl">Your account is deleted</h1>
        <p className="mt-4">
          Your {site.name} account, posts, drafts and uploaded files have been deleted, and {site.name} no longer has access to your
          social accounts. Posts you already published stay on the networks.
        </p>
        <p className="mt-4">
          <Link href={routes.dataDeletion} className="text-cyan underline">What gets deleted, and when</Link>
        </p>
        <p className="mt-8">
          <Link href={routes.home} className="text-cyan underline">Back to the homepage</Link>
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
