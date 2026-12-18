import { fillBackground } from "@/lib/slide-canvas";
import { SAFE, VIDEO_FPS, VIDEO_HEIGHT, VIDEO_WIDTH, frameCount, lineMotion, sceneAt, type SceneLayout, type SceneTime } from "@/lib/video";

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
  const grown = layout.bar.width * (1 - lead.rise / 48);
  ctx.fillRect(layout.bar.x + (layout.bar.width - grown) / 2, layout.bar.y, grown, layout.bar.height);

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  for (const line of layout.kicker ? [layout.kicker, ...layout.lines] : layout.lines) {
    const motion = lineMotion(line.order, now.into, now.left, last);
    if (motion.alpha <= 0) continue;
    ctx.globalAlpha = motion.alpha;
    ctx.font = line.font;
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, line.x, line.y + motion.rise);
  }
  ctx.restore();
  ctx.globalAlpha = 1;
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
