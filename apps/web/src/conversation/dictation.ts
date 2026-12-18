/**
 * Recording for the composer's Talk button. The browser records in its own format, which is
 * then decoded and resampled to the 16 kHz mono WAV whisper-server on the core's PC reads.
 * Nothing is sent until the owner stops, and nothing is kept.
 */

export const DICTATION_RATE = 16_000;
/** Matches the core's two-minute limit. */
export const DICTATION_MAX_MS = 2 * 60_000;

/** Mono float samples in [-1, 1] at 16 kHz to a 16-bit PCM WAV. */
export function encodeWav(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, DICTATION_RATE, true);
  view.setUint32(28, DICTATION_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => {
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  });
  return buffer;
}

/** Start recording the microphone. The returned stop() resolves to a WAV ready to send. */
export async function startDictation(): Promise<{ stop: () => Promise<Blob>; cancel: () => void }> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
  const release = () => stream.getTracks().forEach((track) => track.stop());
  recorder.start();
  const limit = setTimeout(
    () => recorder.state === "recording" && recorder.stop(),
    DICTATION_MAX_MS,
  );

  return {
    async stop() {
      clearTimeout(limit);
      if (recorder.state === "recording") recorder.stop();
      await stopped;
      release();
      const encoded = await new Blob(chunks).arrayBuffer();
      // Closed after decoding: a browser allows only a few open audio contexts per page.
      const context = new AudioContext();
      const decoded = await context.decodeAudioData(encoded).finally(() => void context.close());
      const frames = Math.max(1, Math.ceil(decoded.duration * DICTATION_RATE));
      const offline = new OfflineAudioContext(1, frames, DICTATION_RATE);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start();
      const mono = await offline.startRendering();
      return new Blob([encodeWav(mono.getChannelData(0))], { type: "audio/wav" });
    },
    cancel() {
      clearTimeout(limit);
      if (recorder.state === "recording") recorder.stop();
      release();
    },
  };
}
