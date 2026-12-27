export class DollAudio {
  constructor() {
    this.ctx = null;
    this.buffers = new Map();
    this.current = null;
  }

  _getCtx() {
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  _buffer(url) {
    if (this.buffers.has(url)) return this.buffers.get(url);
    const p = fetch(url)
      .then((r) => r.arrayBuffer())
      .then((ab) => new Promise((res, rej) => this._getCtx().decodeAudioData(ab, res, rej)))
      .catch((err) => {
        this.buffers.delete(url);
        throw err;
      });
    this.buffers.set(url, p);
    return p;
  }

  _play(buffer, pitch) {
    const ctx = this._getCtx();
    if (this.current) {
      try { this.current.stop(); } catch (err) { /* already ended */ }
      this.current = null;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const cents = Math.max(-100, Math.min(100, Number(pitch) || 0)) * 3;
    src.playbackRate.value = Math.pow(2, cents / 1200);
    const gain = ctx.createGain();
    gain.gain.value = 0.95;
    src.connect(gain).connect(ctx.destination);
    src.onended = () => { if (this.current === src) this.current = null; };
    this.current = src;
    src.start();
  }

  async playMotionVoice(motion, pitch, manifest, species = 'daer') {
    const list = manifest.motionVoices && manifest.motionVoices[motion];
    if (!list || !list.length) return;
    const idx = Math.floor(Math.random() * list.length);
    try {
      const buf = await this._buffer(`pet://app/assets/voices/${species}/${motion}_${idx}.mp3`);
      this._play(buf, pitch);
    } catch (err) {
      console.warn('voice failed', motion, err);
    }
  }

  async playMainVoice(pitch, species = 'daer') {
    try {
      const buf = await this._buffer(`pet://app/assets/voices/${species}/main.mp3`);
      this._play(buf, pitch);
    } catch (err) {
      console.warn('main voice failed', err);
    }
  }
}
