import type { SlideFonts, SlideStyle } from "./carousel";

/** Canvas helpers shared by the carousel and video makers. Browser only. */

/** The app's own fonts, by the names the browser knows them under. */
export function pageFonts(): SlideFonts {
  const root = getComputedStyle(document.documentElement);
  const family = (name: string) => root.getPropertyValue(name).trim();
  return {
    display: [family("--font-unbounded"), "system-ui", "sans-serif"].filter(Boolean).join(", "),
    sans: [family("--font-hanken"), "system-ui", "sans-serif"].filter(Boolean).join(", "),
  };
}

/** Waits for the fonts to be ready. Without this the first drawing can come out in a fallback font. */
export async function loadFonts(fonts: SlideFonts): Promise<void> {
  await Promise.all([document.fonts.load(`700 72px ${fonts.display}`), document.fonts.load(`400 44px ${fonts.sans}`), document.fonts.load(`600 30px ${fonts.sans}`)]).catch(() => undefined);
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Fills the whole picture with a design's color, or its top-left to bottom-right gradient. */
export function fillBackground(ctx: Ctx, background: SlideStyle["background"], width: number, height: number): void {
  const [from, to] = background;
  if (to) {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, from);
    gradient.addColorStop(1, to);
    ctx.fillStyle = gradient;
  } else ctx.fillStyle = from;
  ctx.fillRect(0, 0, width, height);
}
