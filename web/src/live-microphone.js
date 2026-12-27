class GenieMicrophone extends AudioWorkletProcessor {
  buffer = new ArrayBuffer(4096);
  length = 0;

  process(inputs) {
    let view = new DataView(this.buffer);
    for (const sample of inputs[0]?.[0] ?? []) {
      view.setInt16(this.length, Math.max(-1, Math.min(1, sample)) * 32767, true);
      this.length += 2;
      if (this.length === this.buffer.byteLength) {
        this.port.postMessage(this.buffer, [this.buffer]);
        this.buffer = new ArrayBuffer(4096);
        view = new DataView(this.buffer);
        this.length = 0;
      }
    }
    return true;
  }
}

registerProcessor("genie-microphone", GenieMicrophone);
