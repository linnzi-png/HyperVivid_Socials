import { fillBackground } from "@/lib/slide-canvas";
import { VIDEO_FPS, VIDEO_HEIGHT, VIDEO_WIDTH, frameCount, lineMotion, sceneAt, type SceneLayout, type SceneTime } from "@/lib/video";

/** Drawing and encoding an idea video. Browser only. */

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draws the video as it looks at one moment. */
export function paintFrame(ctx: Ctx, layouts: readonly SceneLayout[], times: readonly SceneTime[], seconds: number, total: number): void {
  const now = sceneAt(times, seconds);
  const layout = now ? layouts[now.index] : undefined;
  ctx.globalAlpha = 1;
  if (!now || !layout) {
    ctx.fillStyle = "#0b0d12";
    ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
    return;
  }
  fillBackground(ctx, layout.background, VIDEO_WIDTH, VIDEO_HEIGHT);

  // A soft glow in the accent color that drifts slowly, so the picture is never still.
  const glowX = VIDEO_WIDTH * (0.75 + 0.18 * Math.sin(seconds * 0.5));
  const glowY = VIDEO_HEIGHT * (0.2 + 0.08 * Math.cos(seconds * 0.37));
  const glow = ctx.createRadialGradient(glowX, glowY, 0, glowX, glowY, 760);
  glow.addColorStop(0, `${layout.accent}3d`);
  glow.addColorStop(1, `${layout.accent}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);

  // How far through the video the viewer is.
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = layout.accent;
  ctx.fillRect(0, 0, VIDEO_WIDTH, 12);
  ctx.globalAlpha = 1;
  ctx.fillRect(0, 0, total > 0 ? VIDEO_WIDTH * Math.min(1, seconds / total) : 0, 12);

  const last = now.index === times.length - 1;
  const bar = lineMotion(0, now.into, now.left, last);
  ctx.globalAlpha = bar.alpha;
  ctx.fillRect(layout.bar.x, layout.bar.y, Math.round(layout.bar.width * (1 - bar.rise / 48)), layout.bar.height);

  ctx.textBaseline = "alphabetic";
  for (const line of layout.lines) {
    const motion = lineMotion(line.order, now.into, now.left, last);
    if (motion.alpha <= 0) continue;
    ctx.globalAlpha = motion.alpha;
    ctx.font = line.font;
    ctx.fillStyle = line.color;
    ctx.textAlign = line.align;
    ctx.fillText(line.text, line.x, line.y + motion.rise);
  }
  ctx.globalAlpha = 1;
  if (layout.footer) {
    ctx.font = layout.footer.font;
    ctx.fillStyle = layout.footer.color;
    ctx.textAlign = layout.footer.align;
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
      paintFrame(ctx, opts.layouts, opts.times, frame / VIDEO_FPS, opts.seconds);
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
