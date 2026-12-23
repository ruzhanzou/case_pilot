const rate = 16_000;

/** Decode the browser's native container in memory and write mono signed PCM16. */
export async function speechWav(recording: Blob): Promise<Blob> {
  const decoder = new OfflineAudioContext(1, 1, rate);
  // decodeAudioData resamples to the context's rate while retaining all channels.
  const audio = await decoder.decodeAudioData(await recording.arrayBuffer());
  const length = Math.min(audio.length, rate * 120);
  if (!length || !audio.numberOfChannels) throw new Error("dictation_empty");
  const channels = Array.from({length: audio.numberOfChannels}, (_, i) => audio.getChannelData(i));
  const pcmBytes = length * 2;
  const wav = new DataView(new ArrayBuffer(44 + pcmBytes));
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) wav.setUint8(offset + i, value.charCodeAt(i));
  };
  tag(0, "RIFF");
  wav.setUint32(4, 36 + pcmBytes, true);
  tag(8, "WAVEfmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, 1, true); // mono
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  tag(36, "data");
  wav.setUint32(40, pcmBytes, true);
  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (const channel of channels) sample += channel[i];
    sample = Math.max(-1, Math.min(1, sample / channels.length));
    wav.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([wav.buffer], {type: "audio/wav"});
}
