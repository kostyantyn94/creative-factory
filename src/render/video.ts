// 9:16 video cut: the rendered vertical creative with a slow push-in, and the voiceover in the creative's language.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import type { Voiceover } from "../providers/tts.js";

const FPS = 30;

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(config.ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-400)}`))));
  });
}

/** Duration of an audio file in seconds, read from ffmpeg's own probe output. */
export async function audioSeconds(file: string): Promise<number | null> {
  const out = await run(["-hide_banner", "-i", file, "-f", "null", "-"]).catch((e: Error) => e.message);
  const m = out.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

export async function renderVideo(imageFile: string, voice: Voiceover, outFile: string): Promise<number> {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  let seconds = voice.seconds;
  const audioArgs: string[] = [];
  if (voice.audio) {
    const audioFile = outFile.replace(/\.mp4$/, `.${voice.ext}`);
    fs.writeFileSync(audioFile, voice.audio);
    seconds = (await audioSeconds(audioFile)) ?? seconds;
    audioArgs.push("-i", audioFile);
  } else {
    audioArgs.push("-f", "lavfi", "-t", String(seconds + 1), "-i", "anullsrc=r=44100:cl=stereo");
  }
  const total = Math.ceil((seconds + 0.8) * FPS);
  await run([
    "-hide_banner",
    "-y",
    "-i",
    imageFile,
    ...audioArgs,
    "-filter_complex",
    // Upscale before zoompan to avoid its integer-rounding jitter, then push in by 6% over the whole clip.
    `[0:v]scale=2160:3840,zoompan=z='1+0.06*on/${total}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${total}:s=1080x1920:fps=${FPS},format=yuv420p[v]`,
    "-map",
    "[v]",
    "-map",
    "1:a",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "24",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-t",
    (total / FPS).toFixed(2),
    "-movflags",
    "+faststart",
    outFile,
  ]);
  return total / FPS;
}
