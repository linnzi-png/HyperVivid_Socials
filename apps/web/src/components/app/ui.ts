/** Shared class names for the signed-in app, on the Amplivid dark theme. */
export const ui = {
  primary:
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-indigo px-4 text-sm font-semibold text-white hover:bg-indigo-hover disabled:cursor-not-allowed disabled:opacity-50",
  secondary:
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line-strong px-4 text-sm font-semibold text-ink hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50",
  danger:
    "inline-flex min-h-10 items-center justify-center rounded-xl border border-spectrum-red/50 px-3 text-sm font-semibold text-spectrum-red hover:bg-spectrum-red/10",
  input:
    "block w-full rounded-xl border border-line-strong bg-sunken px-3 py-2.5 text-ink placeholder:text-muted focus:border-cyan focus:outline-none",
  label: "mb-1.5 block text-sm font-semibold text-ink",
  card: "rounded-2xl border border-line bg-card p-5",
  h1: "font-display text-2xl font-semibold text-ink sm:text-3xl",
  h2: "font-display text-lg font-semibold text-ink",
  error: "rounded-xl border border-spectrum-red/40 bg-spectrum-red/10 px-3 py-2 text-sm text-ink",
  note: "rounded-xl border border-cyan/40 bg-cyan/10 px-3 py-2 text-sm text-ink",
} as const;
