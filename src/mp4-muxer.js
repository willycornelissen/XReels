// Lightweight, zero-dependency ISO BMFF (MP4) muxer for WebCodecs (H.264 AVC1 + AAC MP4A)
// Produces faststart MP4s (ftyp + moov + mdat) compatible with Instagram, TikTok, iOS, Android, and desktop players.

function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

function u16(n) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n & 0xffff, false);
  return b;
}

function ascii(str) {
  const b = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0xff;
  return b;
}

function concat(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function box(type, ...payloads) {
  const body = concat(...payloads);
  return concat(u32(8 + body.length), ascii(type), body);
}

function fullBox(type, version, flags, ...payloads) {
  const vf = new Uint8Array([version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return box(type, vf, ...payloads);
}

export class SimpleMp4Muxer {
  constructor({ width, height, audioSampleRate = 48000, audioChannels = 2 }) {
    this.width = width;
    this.height = height;
    this.audioSampleRate = audioSampleRate;
    this.audioChannels = audioChannels;

    this.videoSamples = [];
    this.audioSamples = [];
    this.avcC = null;
    this.audioSpecificConfig = null;
    this.mdatChunks = [];
    this.mdatSize = 0;
  }

  addVideoChunk(chunk, meta) {
    if (!this.avcC && meta?.decoderConfig?.description) {
      this.avcC = new Uint8Array(meta.decoderConfig.description);
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);

    const offsetInMdat = this.mdatSize;
    this.mdatChunks.push(data);
    this.mdatSize += data.length;

    this.videoSamples.push({
      size: data.length,
      offsetInMdat,
      timestampUs: chunk.timestamp,
      durationUs: chunk.duration || 33333,
      isKey: chunk.type === 'key',
    });
  }

  addAudioChunk(chunk, meta) {
    if (!this.audioSpecificConfig && meta?.decoderConfig?.description) {
      this.audioSpecificConfig = new Uint8Array(meta.decoderConfig.description);
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);

    const offsetInMdat = this.mdatSize;
    this.mdatChunks.push(data);
    this.mdatSize += data.length;

    this.audioSamples.push({
      size: data.length,
      offsetInMdat,
      timestampUs: chunk.timestamp,
      durationUs: chunk.duration || 21333,
    });
  }

  _buildStts(samples, timescale) {
    if (samples.length === 0) return fullBox('stts', 0, 0, u32(0));
    const entries = [];
    for (let i = 0; i < samples.length; i++) {
      let dur = samples[i].durationUs;
      if (i + 1 < samples.length) {
        const diff = samples[i + 1].timestampUs - samples[i].timestampUs;
        if (diff > 0) dur = diff;
      }
      const ticks = Math.max(1, Math.round((dur * timescale) / 1_000_000));
      if (entries.length > 0 && entries[entries.length - 1].delta === ticks) {
        entries[entries.length - 1].count++;
      } else {
        entries.push({ count: 1, delta: ticks });
      }
    }
    const parts = [u32(entries.length)];
    for (const e of entries) {
      parts.push(u32(e.count), u32(e.delta));
    }
    return fullBox('stts', 0, 0, ...parts);
  }

  _buildStsz(samples) {
    const parts = [u32(0), u32(samples.length)];
    for (const s of samples) parts.push(u32(s.size));
    return fullBox('stsz', 0, 0, ...parts);
  }

  _buildStsc(samples) {
    if (samples.length === 0) return fullBox('stsc', 0, 0, u32(0));
    // 1 sample per chunk for simplicity and exact offsets
    return fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
  }

  _buildStco(samples, mdatDataStart) {
    const parts = [u32(samples.length)];
    for (const s of samples) {
      parts.push(u32(mdatDataStart + s.offsetInMdat));
    }
    return fullBox('stco', 0, 0, ...parts);
  }

  _buildStss(samples) {
    const keyframes = [];
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].isKey) keyframes.push(i + 1);
    }
    const parts = [u32(keyframes.length)];
    for (const k of keyframes) parts.push(u32(k));
    return fullBox('stss', 0, 0, ...parts);
  }

  _buildVideoTrack(mdatDataStart) {
    const timescale = 90000;
    const totalUs =
      this.videoSamples.length > 0
        ? this.videoSamples[this.videoSamples.length - 1].timestampUs +
          this.videoSamples[this.videoSamples.length - 1].durationUs
        : 0;
    const durationTicks = Math.max(1, Math.round((totalUs * timescale) / 1_000_000));
    const movieDurationMs = Math.max(1, Math.round(totalUs / 1000));

    const tkhd = fullBox(
      'tkhd',
      0,
      3, // enabled + in_movie
      u32(0), // creation
      u32(0), // modification
      u32(1), // track_id
      u32(0), // reserved
      u32(movieDurationMs),
      new Uint8Array(8), // reserved
      u16(0), // layer
      u16(0), // alternate_group
      u16(0), // volume
      u16(0), // reserved
      // identity matrix (36 bytes)
      u32(0x00010000), u32(0), u32(0),
      u32(0), u32(0x00010000), u32(0),
      u32(0), u32(0), u32(0x40000000),
      u32(this.width << 16),
      u32(this.height << 16)
    );

    const mdhd = fullBox(
      'mdhd',
      0,
      0,
      u32(0),
      u32(0),
      u32(timescale),
      u32(durationTicks),
      u16(0x55c4), // 'und'
      u16(0)
    );

    const hdlr = fullBox(
      'hdlr',
      0,
      0,
      u32(0),
      ascii('vide'),
      new Uint8Array(12),
      ascii('VideoHandler\0')
    );

    const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

    const avcCBox = box('avcC', this.avcC || new Uint8Array(0));
    const compressorName = new Uint8Array(32);
    const avc1 = box(
      'avc1',
      new Uint8Array(6), // reserved
      u16(1), // data_reference_index
      new Uint8Array(16), // pre_defined + reserved
      u16(this.width),
      u16(this.height),
      u32(0x00480000), // 72 dpi
      u32(0x00480000),
      u32(0),
      u16(1), // frame_count
      compressorName,
      u16(0x0018), // depth 24
      u16(0xffff), // pre_defined -1
      avcCBox
    );
    const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

    const stbl = box(
      'stbl',
      stsd,
      this._buildStts(this.videoSamples, timescale),
      this._buildStss(this.videoSamples),
      this._buildStsc(this.videoSamples),
      this._buildStsz(this.videoSamples),
      this._buildStco(this.videoSamples, mdatDataStart)
    );

    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return { trak: box('trak', tkhd, mdia), durationMs: movieDurationMs };
  }

  _buildEsds() {
    const asc = this.audioSpecificConfig || new Uint8Array([0x11, 0x90]); // 48kHz stereo AAC-LC fallback
    const decSpecInfo = concat(new Uint8Array([0x05, asc.length]), asc);
    const decConfig = concat(
      new Uint8Array([
        0x04,
        13 + decSpecInfo.length,
        0x40, // MPEG-4 audio
        0x15, // audio stream
        0x00, 0x00, 0x00, // bufferSizeDB
      ]),
      u32(128000), // maxBitrate
      u32(128000), // avgBitrate
      decSpecInfo
    );
    const slConfig = new Uint8Array([0x06, 0x01, 0x02]);
    const esDesc = concat(
      new Uint8Array([0x03, 3 + decConfig.length + slConfig.length, 0x00, 0x01, 0x00]),
      decConfig,
      slConfig
    );
    return fullBox('esds', 0, 0, esDesc);
  }

  _buildAudioTrack(mdatDataStart) {
    const timescale = this.audioSampleRate;
    const totalUs =
      this.audioSamples.length > 0
        ? this.audioSamples[this.audioSamples.length - 1].timestampUs +
          this.audioSamples[this.audioSamples.length - 1].durationUs
        : 0;
    const durationTicks = Math.max(1, Math.round((totalUs * timescale) / 1_000_000));
    const movieDurationMs = Math.max(1, Math.round(totalUs / 1000));

    const tkhd = fullBox(
      'tkhd',
      0,
      3,
      u32(0),
      u32(0),
      u32(2), // track_id
      u32(0),
      u32(movieDurationMs),
      new Uint8Array(8),
      u16(0),
      u16(0),
      u16(0x0100), // audio volume 1.0
      u16(0),
      u32(0x00010000), u32(0), u32(0),
      u32(0), u32(0x00010000), u32(0),
      u32(0), u32(0), u32(0x40000000),
      u32(0),
      u32(0)
    );

    const mdhd = fullBox(
      'mdhd',
      0,
      0,
      u32(0),
      u32(0),
      u32(timescale),
      u32(durationTicks),
      u16(0x55c4),
      u16(0)
    );

    const hdlr = fullBox(
      'hdlr',
      0,
      0,
      u32(0),
      ascii('soun'),
      new Uint8Array(12),
      ascii('SoundHandler\0')
    );

    const smhd = fullBox('smhd', 0, 0, u16(0), u16(0));
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

    const mp4a = box(
      'mp4a',
      new Uint8Array(6),
      u16(1), // data_reference_index
      new Uint8Array(8), // reserved
      u16(this.audioChannels),
      u16(16), // sampleSize
      u16(0),
      u16(0),
      u32(this.audioSampleRate << 16),
      this._buildEsds()
    );
    const stsd = fullBox('stsd', 0, 0, u32(1), mp4a);

    const stbl = box(
      'stbl',
      stsd,
      this._buildStts(this.audioSamples, timescale),
      this._buildStsc(this.audioSamples),
      this._buildStsz(this.audioSamples),
      this._buildStco(this.audioSamples, mdatDataStart)
    );

    const minf = box('minf', smhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return { trak: box('trak', tkhd, mdia), durationMs: movieDurationMs };
  }

  _buildMoov(mdatDataStart) {
    const hasAudio = this.audioSamples.length > 0;
    const vTrack = this._buildVideoTrack(mdatDataStart);
    const aTrack = hasAudio ? this._buildAudioTrack(mdatDataStart) : null;
    const durationMs = Math.max(vTrack.durationMs, aTrack ? aTrack.durationMs : 0);

    const mvhd = fullBox(
      'mvhd',
      0,
      0,
      u32(0),
      u32(0),
      u32(1000), // timescale
      u32(durationMs),
      u32(0x00010000), // rate 1.0
      u16(0x0100), // volume 1.0
      new Uint8Array(10),
      u32(0x00010000), u32(0), u32(0),
      u32(0), u32(0x00010000), u32(0),
      u32(0), u32(0), u32(0x40000000),
      new Uint8Array(24),
      u32(hasAudio ? 3 : 2) // next_track_id
    );

    return hasAudio
      ? box('moov', mvhd, vTrack.trak, aTrack.trak)
      : box('moov', mvhd, vTrack.trak);
  }

  finalize() {
    const ftyp = box(
      'ftyp',
      ascii('isom'),
      u32(512),
      ascii('isom'),
      ascii('iso2'),
      ascii('avc1'),
      ascii('mp41')
    );

    // First pass to measure exact moov size for faststart (ftyp + moov + mdat)
    const moovMeasure = this._buildMoov(0);
    const mdatDataStart = ftyp.length + moovMeasure.length + 8;
    const moov = this._buildMoov(mdatDataStart);

    const mdatHeader = concat(u32(8 + this.mdatSize), ascii('mdat'));
    const mdatBody = concat(...this.mdatChunks);

    return concat(ftyp, moov, mdatHeader, mdatBody);
  }
}
