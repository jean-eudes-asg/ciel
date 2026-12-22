// Preview only. Sound must never start because an image was restored or a
// monitor woke up. Closing the editor stops and releases the whole graph.
export function playSound(track: number): AudioContext {
  const audio = new AudioContext();
  const out = audio.createGain();
  out.gain.setValueAtTime(0, audio.currentTime);
  out.gain.linearRampToValueAtTime(.32, audio.currentTime + .35);
  out.connect(audio.destination);
  if (track === 1) {
    for (const hz of [110, 164.8, 220.42, 277.18, 330]) {
      const tone = audio.createOscillator();
      const level = audio.createGain();
      tone.frequency.value = hz;
      level.gain.value = 12 / hz;
      tone.connect(level).connect(out);
      tone.start();
    }
  } else {
    const noise = audio.createBuffer(1, audio.sampleRate * 5, audio.sampleRate);
    const samples = noise.getChannelData(0);
    let last = 0;
    for (let i = 0; i < samples.length; i++) {
      last = (last + .035 * (Math.random() * 2 - 1)) / 1.018;
      samples[i] = track === 0 ? (Math.random() - .5) * .58 + last : last * 1.8;
    }
    const source = audio.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    const filter = audio.createBiquadFilter();
    filter.frequency.value = track === 0 ? 2700 : 1170;
    const gain = audio.createGain();
    const swell = audio.createOscillator();
    const depth = audio.createGain();
    gain.gain.value = .65;
    depth.gain.value = track === 0 ? .06 : .45;
    swell.frequency.value = track === 0 ? .21 : .107;
    swell.connect(depth).connect(gain.gain);
    source.connect(filter).connect(gain).connect(out);
    swell.start();
    source.start();
  }
  return audio;
}
