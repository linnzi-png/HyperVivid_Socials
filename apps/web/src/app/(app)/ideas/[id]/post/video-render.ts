import { fillBackground } from "@/lib/slide-canvas";
import { SAFE, VIDEO_FPS, VIDEO_HEIGHT, VIDEO_WIDTH, easeOut, frameCount, lineMotion, sceneAt, type SceneLayout, type SceneTime } from "@/lib/video";
import { countText, pop, sceneIcon, sweep } from "@/lib/video-graphics";

/** Drawing and encoding an idea video. Browser only. */

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A soft round patch of color. */
function blob(ctx: Ctx, x: number, y: number, radius: number, color: string, strength: string): void {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, `${color}${strength}`);
  glow.addColorStop(1, `${color}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
}

/** What moves behind the words. Each kind is driven only by the time, so a frame always comes out the same. */
function paintBackdrop(ctx: Ctx, layout: SceneLayout, seconds: number): void {
  const { accent, second } = layout;
  const W = VIDEO_WIDTH;
  const H = VIDEO_HEIGHT;
  if (layout.backdrop === "glow") {
    blob(ctx, W * (0.78 + 0.16 * Math.sin(seconds * 0.5)), H * (0.2 + 0.07 * Math.cos(seconds * 0.37)), 780, accent, "47");
    blob(ctx, W * (0.2 + 0.14 * Math.cos(seconds * 0.41)), H * (0.8 + 0.06 * Math.sin(seconds * 0.33)), 700, second, "38");
  } else if (layout.backdrop === "grid") {
    blob(ctx, W * (0.5 + 0.3 * Math.sin(seconds * 0.3)), H * 0.16, 720, second, "33");
    blob(ctx, W * (0.5 - 0.3 * Math.sin(seconds * 0.3)), H * 0.86, 720, accent, "2e");
    // A field of dots that slides slowly down and to the right.
    const step = 72;
    const shift = (seconds * 14) % step;
    ctx.fillStyle = layout.ink;
    ctx.globalAlpha = 0.1;
    for (let y = -step + shift; y < H; y += step) for (let x = -step + shift; x < W; x += step) ctx.fillRect(x, y, 6, 6);
    ctx.globalAlpha = 1;
  } else if (layout.backdrop === "beams") {
    // Wide slanted bands of light that cross the picture one after another.
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-0.42);
    const span = H * 1.6;
    [accent, second, accent].forEach((color, i) => {
      const y = (((seconds * 46 + (i * span) / 3) % span) + span) % span - span / 2;
      const band = ctx.createLinearGradient(0, y - 190, 0, y + 190);
      band.addColorStop(0, `${color}00`);
      band.addColorStop(0.5, `${color}${i === 1 ? "2b" : "24"}`);
      band.addColorStop(1, `${color}00`);
      ctx.fillStyle = band;
      ctx.fillRect(-H, y - 190, H * 2, 380);
    });
    ctx.restore();
  } else {
    // Rings that widen from one spot and thin out as they go.
    const cx = W * 0.5;
    const cy = H * 0.36;
    blob(ctx, cx, cy, 820, second, "2b");
    ctx.lineWidth = 5;
    for (let i = 0; i < 5; i++) {
      const grown = (((seconds * 0.11 + i / 5) % 1) + 1) % 1;
      ctx.globalAlpha = 0.24 * (1 - grown);
      ctx.strokeStyle = i % 2 ? second : accent;
      ctx.beginPath();
      ctx.arc(cx, cy, 120 + grown * 1150, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

/** Small outlined shapes that float up the picture, each at its own pace. Their places come from their number alone, so a frame always comes out the same. */
function paintShapes(ctx: Ctx, layout: SceneLayout, seconds: number): void {
  const H = VIDEO_HEIGHT;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  for (let i = 0; i < 12; i++) {
    const seed = Math.sin((i + 1) * 12.9898) * 43758.5453;
    const spot = seed - Math.floor(seed);
    const size = 26 + ((i * 17) % 34);
    const x = 60 + spot * (VIDEO_WIDTH - 120) + Math.sin(seconds * 0.6 + i) * 22;
    const travel = H + 200;
    const y = H + 100 - ((((spot * travel + seconds * (26 + (i % 5) * 9)) % travel) + travel) % travel);
    ctx.globalAlpha = 0.2;
    ctx.strokeStyle = i % 3 === 0 ? layout.second : i % 3 === 1 ? layout.accent : layout.ink;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(seconds * (0.25 + (i % 4) * 0.1) + i);
    ctx.beginPath();
    if (i % 4 === 0) ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
    else if (i % 4 === 1) {
      ctx.moveTo(-size / 2, 0);
      ctx.lineTo(size / 2, 0);
      ctx.moveTo(0, -size / 2);
      ctx.lineTo(0, size / 2);
    } else if (i % 4 === 2) ctx.rect(-size / 2, -size / 2, size, size);
    else {
      ctx.moveTo(0, -size / 2);
      ctx.lineTo(size / 2, size / 2);
      ctx.lineTo(-size / 2, size / 2);
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

/** The scene's icon in its badge: it pops in, a ring draws itself around it, and it bobs gently while the scene is up. */
function paintIcon(ctx: Ctx, layout: SceneLayout, icon: NonNullable<SceneLayout["icon"]>, into: number, alpha: number, seconds: number): void {
  const arrived = Math.min(1, into / 0.55);
  const scale = pop(arrived);
  if (scale <= 0 || alpha <= 0) return;
  ctx.save();
  ctx.translate(icon.x, icon.y + Math.sin(seconds * 1.6) * 8);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha * 0.2;
  ctx.fillStyle = layout.accent;
  ctx.beginPath();
  ctx.arc(0, 0, icon.radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = layout.accent;
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  const turn = -Math.PI / 2 + seconds * 0.5;
  ctx.arc(0, 0, icon.radius, turn, turn + Math.PI * 2 * easeOut((into - 0.1) / 0.8) * 0.82);
  ctx.stroke();
  // The drawing is on a 24 by 24 grid: scaled to fill a little over half the badge.
  const unit = (icon.radius * 1.1) / 24;
  ctx.scale(unit, unit);
  ctx.translate(-12, -12);
  ctx.lineWidth = 1.9;
  ctx.strokeStyle = layout.ink;
  for (const path of sceneIcon(icon.id).paths) ctx.stroke(new Path2D(path));
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** The slanted sweep of color that closes one scene and opens the next. */
function paintSweep(ctx: Ctx, layout: SceneLayout, cover: { from: number; to: number }): void {
  const slant = 260;
  const span = VIDEO_WIDTH + slant * 2;
  const from = -slant + cover.from * span;
  const to = -slant + cover.to * span;
  const band = (start: number, end: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(start, 0);
    ctx.lineTo(end, 0);
    ctx.lineTo(end - slant, VIDEO_HEIGHT);
    ctx.lineTo(start - slant, VIDEO_HEIGHT);
    ctx.closePath();
    ctx.fill();
  };
  band(from, to, layout.accent);
  // A stripe of the second color rides the moving edge.
  if (cover.from > 0) band(from, Math.min(to, from + 70), layout.second);
  else band(Math.max(from, to - 70), to, layout.second);
}

/** One short bar per scene across the top, like a story: the scenes done are filled and the current one fills as it plays. */
function paintProgress(ctx: Ctx, layout: SceneLayout, times: readonly SceneTime[], seconds: number): void {
  const gap = 12;
  const left = SAFE.side;
  const width = (VIDEO_WIDTH - SAFE.side * 2 - gap * (times.length - 1)) / times.length;
  const y = SAFE.top - 34;
  times.forEach((time, i) => {
    const x = left + i * (width + gap);
    const done = Math.min(1, Math.max(0, (seconds - time.start) / Math.max(0.1, time.end - time.start)));
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = layout.ink;
    ctx.fillRect(x, y, width, 8);
    ctx.globalAlpha = 1;
    ctx.fillStyle = layout.accent;
    ctx.fillRect(x, y, width * done, 8);
  });
}

/** Draws the video as it looks at one moment. */
export function paintFrame(ctx: Ctx, layouts: readonly SceneLayout[], times: readonly SceneTime[], seconds: number): void {
  const now = sceneAt(times, seconds);
  const layout = now ? layouts[now.index] : undefined;
  ctx.globalAlpha = 1;
  if (!now || !layout) {
    ctx.fillStyle = "#0b0d12";
    ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
    return;
  }
  fillBackground(ctx, layout.background, VIDEO_WIDTH, VIDEO_HEIGHT);
  paintBackdrop(ctx, layout, seconds);
  if (layout.icon) paintShapes(ctx, layout, seconds);
  paintProgress(ctx, layout, times, seconds);

  const last = now.index === times.length - 1;
  // The words drift toward the viewer while a scene is up, and lift away as it ends.
  const through = now.into / Math.max(0.1, now.into + now.left);
  const leaving = last ? 0 : 1 - Math.min(1, now.left / 0.3);
  ctx.save();
  ctx.translate(VIDEO_WIDTH / 2, VIDEO_HEIGHT / 2 - leaving * 36);
  ctx.scale(1 + through * 0.025, 1 + through * 0.025);
  ctx.translate(-VIDEO_WIDTH / 2, -VIDEO_HEIGHT / 2);

  const lead = lineMotion(0, now.into, now.left, last);
  ctx.globalAlpha = lead.alpha;
  ctx.fillStyle = layout.accent;
  if (layout.bar) {
    const grown = layout.bar.width * (1 - lead.rise / 48);
    ctx.fillRect(layout.bar.x + (layout.bar.width - grown) / 2, layout.bar.y, grown, layout.bar.height);
  }
  if (layout.icon) paintIcon(ctx, layout, layout.icon, now.into, last ? 1 : Math.min(1, now.left / 0.3), seconds);

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  for (const line of layout.kicker ? [layout.kicker, ...layout.lines] : layout.lines) {
    const motion = lineMotion(line.order, now.into, now.left, last);
    if (motion.alpha <= 0) continue;
    // How far this piece is into its own entrance, for what follows the fade: the highlight and the count.
    const since = now.into - line.order * 0.09;
    if (line.strong) {
      // A highlighter stroke runs under the word from left to right just after it lands.
      const drawn = easeOut((since - 0.15) / 0.5);
      ctx.globalAlpha = motion.alpha * 0.28;
      ctx.fillStyle = line.color;
      ctx.fillRect(line.x - 6, line.y + motion.rise - line.strong.size * 0.3, (line.strong.width + 12) * drawn, line.strong.size * 0.42);
    }
    ctx.globalAlpha = motion.alpha;
    ctx.font = line.font;
    ctx.fillStyle = line.color;
    const text = line.strong ? countText(line.text, easeOut(since / 0.9)) : line.text;
    ctx.fillText(text, line.x, line.y + motion.rise);
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  const cover = layout.icon ? sweep(now.index, now.into, now.left, last) : null;
  if (cover) paintSweep(ctx, layout, cover);
  if (layout.footer) {
    ctx.font = layout.footer.font;
    ctx.fillStyle = layout.footer.color;
    ctx.textAlign = "left";
    ctx.fillText(layout.footer.text, layout.footer.x, layout.footer.y);
  }
}

export class VideoNotSupported extends Error {}
/** The browser can make the video but can't put sound in it. */
export class MusicNotSupported extends Error {}

/**
 * Makes the MP4: every frame is drawn and encoded in this browser. Nothing is
 * sent anywhere. When music is passed and this browser can't encode it, this
 * throws MusicNotSupported and never makes a silent video in its place.
 */
export async function encodeVideo(opts: {
  layouts: readonly SceneLayout[];
  times: readonly SceneTime[];
  seconds: number;
  music: AudioBuffer | null;
  onProgress: (fraction: number) => void;
}): Promise<{ file: Blob }> {
  if (typeof VideoEncoder === "undefined") throw new VideoNotSupported();
  // Loaded only when a video is made: it is a large library no other page needs.
  const { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec } =
    await import("mediabunny");

  const format = new Mp4OutputFormat({ fastStart: "in-memory" });
  // H.264 first: every network takes it. The others are for browsers without it.
  const wanted = (["avc", "hevc", "vp9"] as const).filter((codec) => format.getSupportedVideoCodecs().includes(codec));
  const videoCodec = await getFirstEncodableVideoCodec([...wanted], { width: VIDEO_WIDTH, height: VIDEO_HEIGHT, frameRate: VIDEO_FPS });
  if (!videoCodec) throw new VideoNotSupported();
  // AAC only: it is the one sound format every network accepts inside an MP4.
  const audioCodec = opts.music
    ? await getFirstEncodableAudioCodec(["aac"], { numberOfChannels: opts.music.numberOfChannels, sampleRate: opts.music.sampleRate })
    : null;
  if (opts.music && !audioCodec) throw new MusicNotSupported();

  const canvas = document.createElement("canvas");
  canvas.width = VIDEO_WIDTH;
  canvas.height = VIDEO_HEIGHT;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new VideoNotSupported();

  const target = new BufferTarget();
  const output = new Output({ format, target });
  const video = new CanvasSource(canvas, { codec: videoCodec, bitrate: QUALITY_HIGH });
  output.addVideoTrack(video, { frameRate: VIDEO_FPS });
  const audio = audioCodec ? new AudioBufferSource({ codec: audioCodec, bitrate: QUALITY_HIGH }) : null;
  if (audio) output.addAudioTrack(audio);

  try {
    await output.start();
    const frames = frameCount(opts.seconds);
    for (let frame = 0; frame < frames; frame++) {
      paintFrame(ctx, opts.layouts, opts.times, frame / VIDEO_FPS);
      await video.add(frame / VIDEO_FPS, 1 / VIDEO_FPS);
      if (frame % 10 === 0) opts.onProgress(frame / frames);
    }
    if (audio && opts.music) await audio.add(opts.music);
    await output.finalize();
  } catch (cause) {
    await output.cancel().catch(() => undefined);
    throw cause;
  }
  if (!target.buffer) throw new Error("The video came out empty.");
  opts.onProgress(1);
  return { file: new Blob([target.buffer], { type: "video/mp4" }) };
}
