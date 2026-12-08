// Voiceover for the 9:16 video cut. ElevenLabs multilingual voices read every locale with the same voice.
import { config } from "../config.js";
import type { Locale } from "../types.js";

export interface Voiceover {
  audio: Buffer | null; // null: no audio provider, the video gets a silent track
  ext: "mp3";
  seconds: number; // estimate, used for the silent track and as a lower bound for the video length
}

export interface TTS {
  readonly name: string;
  synthesize(text: string, locale: Locale): Promise<Voiceover>;
}

/** About 15 characters per second for ad-style read speech. */
export const estimateSeconds = (text: string) => Math.max(4, Math.round(([...text].length / 15) * 10) / 10);

class ElevenLabsTTS implements TTS {
  readonly name = `elevenlabs (${config.tts.model})`;
  async synthesize(text: string, locale: Locale): Promise<Voiceover> {
    const body: Record<string, unknown> = { text, model_id: config.tts.model };
    // Only the v2.5 Flash/Turbo models accept an enforced language; multilingual v2 detects it from the text.
    if (/v2_5/.test(config.tts.model)) body.language_code = locale.code.slice(0, 2);
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${config.tts.voiceId}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "xi-api-key": config.tts.apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { audio: Buffer.from(await res.arrayBuffer()), ext: "mp3", seconds: estimateSeconds(text) };
  }
}

class MockTTS implements TTS {
  readonly name = "mock (silent)";
  async synthesize(text: string): Promise<Voiceover> {
    return { audio: null, ext: "mp3", seconds: estimateSeconds(text) };
  }
}

export function createTTS(): TTS {
  return config.tts.provider === "elevenlabs" ? new ElevenLabsTTS() : new MockTTS();
}
