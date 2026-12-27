import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import microphoneModule from "./live-microphone.js?url";

type Session = {
  controller: AbortController;
  context: AudioContext;
  stream?: MediaStream;
  socket?: WebSocket;
  microphone?: AudioWorkletNode;
  timer?: number;
  queue: Set<AudioBufferSourceNode>;
  playAt: number;
};
type FunctionCall = { id: string; name: string; args: Record<string, unknown> };
type LiveEvent = {
  setupComplete?: object;
  goAway?: object;
  toolCall?: { functionCalls: FunctionCall[] };
  serverContent?: {
    interrupted?: boolean;
    modelTurn?: { parts: Array<{ inlineData?: { mimeType: string; data: string } }> };
  };
};

function clearPlayback(session: Session) {
  for (const source of session.queue) source.stop();
  session.queue.clear();
  session.playAt = 0;
}

function playPcm(session: Session, data: string) {
  const bytes = Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0));
  const pcm = new DataView(bytes.buffer);
  if (pcm.byteLength < 2) return;
  const buffer = session.context.createBuffer(1, Math.floor(pcm.byteLength / 2), 24_000);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.getInt16(i * 2, true) / 32768;
  const source = session.context.createBufferSource();
  source.buffer = buffer;
  source.connect(session.context.destination);
  session.queue.add(source);
  source.onended = () => { session.queue.delete(source); };
  const start = Math.max(session.context.currentTime, session.playAt);
  source.start(start);
  session.playAt = start + buffer.duration;
}

export function useLiveVoice() {
  const active = useRef<Session | null>(null);
  const [status, setStatus] = useState<"idle" | "connecting" | "live">("idle");
  const [error, setError] = useState("");

  const stop = useCallback(() => {
    const session = active.current;
    active.current = null;
    setStatus("idle");
    if (!session) return;
    session.controller.abort();
    clearTimeout(session.timer);
    session.microphone?.disconnect();
    session.stream?.getTracks().forEach((track) => track.stop());
    session.socket?.close();
    clearPlayback(session);
    void session.context.close().catch(() => undefined);
  }, []);
  useEffect(() => stop, [stop]);

  async function start() {
    if (active.current) return;
    setError("");
    let context: AudioContext;
    try {
      context = new AudioContext({ sampleRate: 16_000 });
    } catch {
      setError("Live audio is unavailable in this browser. Try a voice clip instead.");
      return;
    }
    const session: Session = { controller: new AbortController(), context, queue: new Set(), playAt: 0 };
    const signal = session.controller.signal;
    active.current = session;
    setStatus("connecting");
    let connected = false;

    function fail(message: string) {
      if (active.current !== session) return;
      stop();
      setError(message);
    }

    try {
      await context.resume();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, channelCount: 1 } });
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      session.stream = stream;
      await context.audioWorklet.addModule(microphoneModule);
      const { token, setup } = await api<{ token: string; setup: object }>("/api/genie/voice/live-session", "POST", {}, signal);
      if (signal.aborted) return;
      const socket = new WebSocket(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=" +
        encodeURIComponent(token),
      );
      session.socket = socket;
      socket.binaryType = "arraybuffer";
      socket.onopen = () => { socket.send(JSON.stringify({ setup })); };
      socket.onerror = socket.onclose = () => fail(connected ? "Live voice ended." : "Could not connect to Gemini Live. Try a voice clip instead.");
      socket.onmessage = async ({ data }) => {
        if (signal.aborted) return;
        try {
          const event: LiveEvent = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
          if (event.setupComplete && !connected) {
            connected = true;
            const microphone = new AudioWorkletNode(context, "genie-microphone", { numberOfOutputs: 0 });
            session.microphone = microphone;
            microphone.port.onmessage = ({ data: pcm }: MessageEvent<ArrayBuffer>) => {
              if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 64_000) return;
              const data = btoa(String.fromCharCode(...new Uint8Array(pcm)));
              socket.send(JSON.stringify({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data } } }));
            };
            context.createMediaStreamSource(stream).connect(microphone);
            setStatus("live");
          }
          if (event.goAway) {
            fail("Live voice ended. Start another session or use a voice clip.");
            return;
          }
          if (event.serverContent?.interrupted) clearPlayback(session);
          for (const part of event.serverContent?.modelTurn?.parts ?? []) {
            if (part.inlineData?.mimeType.startsWith("audio/pcm")) playPcm(session, part.inlineData.data);
          }
          if (event.toolCall?.functionCalls.length) {
            const functionResponses = await Promise.all(event.toolCall.functionCalls.map(async (call) => {
              let response: unknown;
              try {
                response = call.name === "search_catalogue"
                  ? await api("/api/genie/voice/live-search", "POST", call.args ?? {}, signal)
                  : { error: "This session can only search the menu. Check out in the cart." };
              } catch {
                response = { error: "Catalogue lookup failed. Ask again or browse Discover." };
              }
              return { id: call.id, name: call.name, response };
            }));
            if (!signal.aborted && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ toolResponse: { functionResponses } }));
            }
          }
        } catch {
          fail("Live voice hit an audio error. Try a voice clip instead.");
        }
      };
      session.timer = window.setTimeout(() => fail("The live test session ended. Start another if needed."), 120_000);
    } catch (error) {
      fail(error instanceof Error && error.name === "NotAllowedError"
        ? "Microphone access was blocked. Allow it in the browser and try again."
        : "Could not start live voice. Check the microphone or try a voice clip.");
    }
  }
  return { status, error, start, stop };
}
