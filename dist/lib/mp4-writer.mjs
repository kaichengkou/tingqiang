// Puts encoded H.264 video and AAC sound (from WebCodecs) into an MP4 that phones, WeChat and 抖音 play.
// The index (moov) comes first, so a player can start before the whole file has arrived; each track's samples are one
// chunk. Only what such a short clip needs: no B-frames (Baseline profile), no edit lists, no fragments.

function box(type, ...parts) {
  const bytes = parts.map(part => part instanceof Uint8Array ? part : Uint8Array.from(part));
  const size = 8 + bytes.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const part of bytes) { out.set(part, at); at += part.length; }
  return out;
}
const u8 = n => [n & 255], u16 = n => [n >>> 8 & 255, n & 255], u32 = n => [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const tag = text => [...text].map(c => c.charCodeAt(0));
const table32 = values => { const out = new Uint8Array(values.length * 4), view = new DataView(out.buffer); values.forEach((v, i) => view.setUint32(i * 4, v)); return out; };
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);
// An MPEG-4 descriptor: tag, length (one byte is plenty here), body.
const descriptor = (id, ...body) => { const flat = body.flat(); return [id, flat.length, ...flat]; };

/** The AudioSpecificConfig for AAC-LC, for when the encoder does not hand one over. */
export function aacConfig(sampleRate, channels) {
  const index = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350].indexOf(sampleRate);
  if (index < 0) throw new Error(`AAC cannot describe ${sampleRate} Hz`);
  return Uint8Array.from([2 << 3 | index >> 1, (index & 1) << 7 | channels << 3]);
}

function track({id, handler, timescale, duration, movieDuration, width = 0, height = 0, entry, samples, offset, sync}) {
  const header = box('tkhd', u32(3), u32(0), u32(0), u32(id), u32(0), u32(movieDuration), new Uint8Array(8), u16(0), u16(0), u16(handler === 'soun' ? 0x0100 : 0), u16(0), MATRIX, u32(width << 16), u32(height << 16));
  const deltas = [];
  for (const sample of samples) { if (deltas.length && deltas.at(-1)[1] === sample.duration) deltas.at(-1)[0]++; else deltas.push([1, sample.duration]); }
  const stbl = box('stbl', box('stsd', u32(0), u32(1), entry), box('stts', u32(0), u32(deltas.length), table32(deltas.flat())),
    ...(sync ? [box('stss', u32(0), u32(sync.length), table32(sync))] : []),
    box('stsc', u32(0), u32(1), u32(1), u32(samples.length), u32(1)), box('stsz', u32(0), u32(0), u32(samples.length), table32(samples.map(s => s.data.length))),
    box('stco', u32(0), u32(1), u32(offset)));
  const media = box('minf', handler === 'vide' ? box('vmhd', u32(1), new Uint8Array(8)) : box('smhd', u32(0), u32(0)), box('dinf', box('dref', u32(0), u32(1), box('url ', u32(1)))), stbl);
  return box('trak', header, box('mdia', box('mdhd', u32(0), u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0)),
    box('hdlr', u32(0), u32(0), tag(handler), new Uint8Array(12), tag(handler === 'vide' ? 'VideoHandler' : 'SoundHandler'), [0]), media));
}

/**
 * video: {width, height, fps, description (avcC), chunks: [{data, key}]}; audio: {sampleRate, channels, description
 * (AudioSpecificConfig), chunks: [{data}]} with 1024 samples each. Returns a Blob of type video/mp4.
 */
export function writeMp4({video, audio}) {
  const fps = video.fps, videoScale = fps * 1000, frameDelta = 1000;
  const videoSamples = video.chunks.map(chunk => ({data: chunk.data, duration: frameDelta}));
  const audioSamples = audio.chunks.map(chunk => ({data: chunk.data, duration: 1024}));
  const videoDuration = videoSamples.length * frameDelta, audioDuration = audioSamples.length * 1024;
  const movieDuration = Math.ceil(Math.max(videoDuration / videoScale, audioDuration / audio.sampleRate) * 1000);
  const sync = video.chunks.flatMap((chunk, i) => chunk.key ? [i + 1] : []);
  // The compressor name is a Pascal string in 32 bytes.
  const compressor = new Uint8Array(32); compressor.set([9, ...tag('TingQiang')]);
  const avc1 = box('avc1', new Uint8Array(6), u16(1), u16(0), u16(0), new Uint8Array(12), u16(video.width), u16(video.height), u32(0x00480000), u32(0x00480000), u32(0),
    u16(1), compressor, u16(0x18), u16(0xffff), box('avcC', video.description));
  const asc = audio.description?.length ? audio.description : aacConfig(audio.sampleRate, audio.channels);
  const esds = box('esds', u32(0), descriptor(0x03, u16(0), u8(0), descriptor(0x04, u8(0x40), u8(0x15), [0, 0, 0], u32(0), u32(0), descriptor(0x05, ...asc)), descriptor(0x06, u8(2))));
  const mp4a = box('mp4a', new Uint8Array(6), u16(1), new Uint8Array(8), u16(audio.channels), u16(16), u16(0), u16(0), u32(audio.sampleRate * 65536 >>> 0), esds);
  const ftyp = box('ftyp', tag('isom'), u32(0x200), tag('isomiso2avc1mp41'));
  const videoBytes = videoSamples.reduce((sum, s) => sum + s.data.length, 0), audioBytes = audioSamples.reduce((sum, s) => sum + s.data.length, 0);
  const moovFor = (videoOffset, audioOffset) => box('moov', box('mvhd', u32(0), u32(0), u32(0), u32(1000), u32(movieDuration), u32(0x00010000), u16(0x0100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(3)),
    track({id: 1, handler: 'vide', timescale: videoScale, duration: videoDuration, movieDuration, width: video.width, height: video.height, entry: avc1, samples: videoSamples, offset: videoOffset, sync}),
    track({id: 2, handler: 'soun', timescale: audio.sampleRate, duration: audioDuration, movieDuration, entry: mp4a, samples: audioSamples, offset: audioOffset}));
  // Offsets depend on moov's size, which does not depend on their values.
  const size = moovFor(0, 0).length, mdatStart = ftyp.length + size + 8;
  const moov = moovFor(mdatStart, mdatStart + videoBytes);
  const mdatHeader = Uint8Array.from([...u32(8 + videoBytes + audioBytes), ...tag('mdat')]);
  return new Blob([ftyp, moov, mdatHeader, ...videoSamples.map(s => s.data), ...audioSamples.map(s => s.data)], {type: 'video/mp4'});
}
