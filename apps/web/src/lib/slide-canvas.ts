import { SLIDE_HEIGHT, SLIDE_WIDTH, type SlideFonts, type SlideLayout, type SlideStyle } from "./carousel";
import { sceneIcon } from "./video-graphics";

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

/** The soft corner circle, the scattered shapes and the icon badge of a slide with graphics. */
function paintGraphics(ctx: Ctx, layout: SlideLayout) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (layout.glow) {
    const { x, y, radius, color } = layout.glow;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.14;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, radius + 56, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 0.3;
  ctx.lineWidth = 5;
  for (const shape of layout.shapes) {
    const half = shape.size / 2;
    ctx.strokeStyle = shape.color;
    ctx.save();
    ctx.translate(shape.x, shape.y);
    ctx.rotate(shape.turn);
    ctx.beginPath();
    if (shape.kind === "circle") ctx.arc(0, 0, half, 0, Math.PI * 2);
    else if (shape.kind === "plus") {
      ctx.moveTo(-half, 0);
      ctx.lineTo(half, 0);
      ctx.moveTo(0, -half);
      ctx.lineTo(0, half);
    } else if (shape.kind === "square") ctx.rect(-half, -half, shape.size, shape.size);
    else {
      ctx.moveTo(0, -half);
      ctx.lineTo(half, half);
      ctx.lineTo(-half, half);
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  }
  if (layout.icon) {
    const { id, x, y, radius, color, ink } = layout.icon;
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
    // The drawing is on a 24 by 24 grid: scaled to fill a little over half the badge.
    const unit = (radius * 1.1) / 24;
    ctx.scale(unit, unit);
    ctx.translate(-12, -12);
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = ink;
    for (const path of sceneIcon(id).paths) ctx.stroke(new Path2D(path));
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

/** Draws a whole carousel slide from its layout. */
export function paintSlide(ctx: Ctx, layout: SlideLayout): void {
  fillBackground(ctx, layout.background, SLIDE_WIDTH, SLIDE_HEIGHT);
  paintGraphics(ctx, layout);
  if (layout.bar) {
    ctx.fillStyle = layout.bar.color;
    ctx.fillRect(layout.bar.x, layout.bar.y, layout.bar.width, layout.bar.height);
  }
  for (const op of layout.text) {
    ctx.font = op.font;
    ctx.fillStyle = op.color;
    ctx.textAlign = op.align;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(op.text, op.x, op.y);
  }
}
