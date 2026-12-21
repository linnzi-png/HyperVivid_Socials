import Link from "next/link";
import { Suspense } from "react";
import { Lockup } from "@/components/brand-mark";
import { getUser } from "@/lib/auth";
import { signOut } from "../(auth)/actions";

const nav = [
  { href: "/home", label: "Home" },
  { href: "/compose", label: "Create" },
  { href: "/carousel", label: "Carousel" },
  { href: "/shipped", label: "Shipped" },
  { href: "/posts", label: "Posts" },
  { href: "/queue", label: "Queue" },
  { href: "/analysis", label: "Analysis" },
  { href: "/boost", label: "Boost" },
  { href: "/campaigns", label: "Campaigns" },
  { href: "/ideas", label: "Ideas" },
  { href: "/accounts", label: "Accounts" },
  { href: "/settings", label: "Settings" },
] as const;

async function Account() {
  const user = await getUser();
  return <span className="hidden max-w-48 truncate text-sm text-muted xl:inline">{user?.email}</span>;
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-canvas/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6">
          <Link href="/home" aria-label="Amplivid home" className="shrink-0">
            <Lockup size={24} />
          </Link>
          <nav aria-label="App" className="flex flex-1 items-center gap-1 overflow-x-auto text-sm font-semibold">
            {nav.map((item) => (
              <Link key={item.href} href={item.href} className="shrink-0 rounded-lg px-2.5 py-2 text-body hover:bg-raised hover:text-ink">
                {item.label}
              </Link>
            ))}
          </nav>
          <Suspense>
            <Account />
          </Suspense>
          <form action={signOut}>
            <button type="submit" className="rounded-lg px-3 py-2 text-sm font-semibold text-body hover:bg-raised hover:text-ink">
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
