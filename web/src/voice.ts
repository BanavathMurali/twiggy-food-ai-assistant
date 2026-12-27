import { useCallback, useEffect, useRef, useState } from "react";
import type { Language } from "../../src/genie/contracts";

type Result = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<Result> };
type Recognition = {
  lang: string;
  processLocally?: boolean;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onspeechstart: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type SpeechPack = "unavailable" | "downloadable" | "downloading" | "available";
type Recognizer = {
  new (): Recognition;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<SpeechPack>;
  install?: (options: { langs: string[] }) => Promise<boolean>;
};
type SpeechWindow = Window & {
  SpeechRecognition?: Recognizer;
  webkitSpeechRecognition?: Recognizer;
};
type VoiceMode = "dictate" | "conversation";
const locale = (language: Language) => language === "hinglish" ? "hi-IN" : "en-IN";

const messages: Record<string, string> = {
  "not-allowed": "Microphone access is blocked. Allow it in the site settings to use voice.",
  "service-not-allowed": "Your browser has disabled its speech service.",
  "audio-capture": "No microphone is available.",
  "no-speech": "I did not hear speech. Tap the microphone to try again.",
  "language-not-supported": "Your browser does not offer this recognition language.",
  network: "The browser’s speech service could not connect. You can still type your request.",
};

export function useVoice(cloud = false, easyVoice = false, geminiTranscription = false) {
  const active = useRef<Recognition | null>(null);
  const playing = useRef<SpeechSynthesisUtterance | null>(null);
  const recording = useRef<{ request: AbortController; recorder?: MediaRecorder } | null>(null);
  const playback = useRef<{ request: AbortController; audio?: HTMLAudioElement; url?: string } | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [listening, setListening] = useState<VoiceMode | null>(null);
  const [cloudActivity, setCloudActivity] = useState<"opening" | "recording" | "transcribing" | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState("");
  const [packs, setPacks] = useState<Partial<Record<Language, SpeechPack>>>({});
  const browser = window as SpeechWindow;
  const Recognizer = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;

  useEffect(() => () => {
    clearTimeout(timeout.current);
    if (active.current) {
      active.current.onend = null;
      active.current.onerror = null;
      active.current.onresult = null;
      active.current.abort();
    }
    if (playing.current) window.speechSynthesis?.cancel();
    disposeRecording();
    disposePlayback();
  }, []);

  const checkPack = useCallback(async (language: Language) => {
    if (cloud || geminiTranscription) return;
    let status: SpeechPack = "unavailable";
    try {
      status = await Recognizer?.available?.({ langs: [locale(language)], processLocally: true }) ?? status;
    } catch {
      // Older browsers can still use their default speech recognition service.
    }
    setPacks((current) => ({ ...current, [language]: status }));
  }, [Recognizer, cloud, geminiTranscription]);

  async function installPack(language: Language) {
    if (!Recognizer?.install || packs[language] === "downloading") return;
    setError("");
    setPacks((current) => ({ ...current, [language]: "downloading" }));
    try {
      if (!await Recognizer.install({ langs: [locale(language)] })) {
        setError("Your browser could not install the speech pack.");
      }
    } catch {
      setError("Your browser could not install the speech pack.");
    } finally {
      await checkPack(language);
    }
  }

  function disposeRecording() {
    const current = recording.current;
    recording.current = null;
    current?.request.abort();
    if (current?.recorder) {
      current.recorder.stream.getTracks().forEach((track) => track.stop());
      if (current.recorder.state !== "inactive") current.recorder.stop();
    }
  }

  function cancelListening() {
    clearTimeout(timeout.current);
    disposeRecording();
    const recognition = active.current;
    active.current = null;
    recognition?.abort();
    setListening(null);
    setCloudActivity(null);
    setInterim("");
  }

  function disposePlayback() {
    const current = playback.current;
    playback.current = null;
    current?.request.abort();
    current?.audio?.pause();
    if (current?.url) URL.revokeObjectURL(current.url);
  }

  function stopSpeaking() {
    disposePlayback();
    playing.current = null;
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  }

  async function speakCloud(messageId: string, onUnavailable: () => void) {
    const current = { request: new AbortController(), audio: undefined as HTMLAudioElement | undefined, url: undefined as string | undefined };
    playback.current = current;
    setSpeaking(true);
    try {
      const response = await fetch("/api/genie/voice/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message_id: messageId }),
        signal: current.request.signal,
      });
      if (!response.ok) throw new Error("Voice playback is unavailable.");
      const blob = await response.blob();
      if (playback.current !== current) return;
      current.url = URL.createObjectURL(blob);
      current.audio = new Audio(current.url);
      current.audio.onended = () => { if (playback.current === current) stopSpeaking(); };
      current.audio.onerror = () => {
        if (playback.current !== current) return;
        stopSpeaking();
        setError("Could not play this reply. The text is in the conversation.");
      };
      await current.audio.play();
    } catch {
      if (playback.current !== current) return;
      stopSpeaking();
      onUnavailable();
    }
  }

  function speak(text: string, language: Language, messageId: string) {
    stopSpeaking();
    setError("");
    if (cloud || (easyVoice && language === "english")) {
      void speakCloud(messageId, () => speakInBrowser(text, language));
      return;
    }
    speakInBrowser(text, language);
  }

  function speakInBrowser(text: string, language: Language) {
    if (!window.speechSynthesis) {
      setError("Spoken replies are unavailable in this browser.");
      return;
    }
    const lang = locale(language);
    const speechText = text.replace(/₹([\d,]+)/g, (_, amount: string) =>
      language === "hinglish" ? `${amount.replaceAll(",", "")} रुपये` : `${amount.replaceAll(",", "")} rupees`,
    ).replaceAll(" × ", language === "hinglish" ? " " : " of ");
    const utterance = new SpeechSynthesisUtterance(speechText);
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find((item) => item.lang.replace("_", "-") === lang)
      ?? voices.find((item) => item.lang.startsWith(lang.slice(0, 2)));
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? lang;
    utterance.rate = 0.96;
    const finished = () => {
      if (playing.current !== utterance) return;
      playing.current = null;
      setSpeaking(false);
    };
    utterance.onend = finished;
    utterance.onerror = (event) => {
      if (playing.current === utterance && event.error !== "interrupted" && event.error !== "canceled") {
        setError("The browser could not play the spoken reply. The text is in the conversation.");
      }
      finished();
    };
    playing.current = utterance;
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }

  async function recordTurn(mode: VoiceMode, finish: (transcript: string) => void) {
    const pending = recording.current;
    if (pending) {
      if (pending.recorder?.state === "recording") pending.recorder.stop();
      else if (!pending.recorder) cancelListening();
      return;
    }
    stopSpeaking();
    const current: NonNullable<typeof recording.current> = { request: new AbortController() };
    recording.current = current;
    setListening(mode);
    setCloudActivity("opening");
    let stream: MediaStream | undefined;
    try {
      const format = ["audio/webm", "audio/mp4", "audio/ogg"].find((type) =>
        typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));
      if (!format || !navigator.mediaDevices) throw new Error("This browser cannot record microphone audio.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recording.current !== current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType: format });
      current.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.onstart = () => {
        if (recording.current === current) setCloudActivity("recording");
      };
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = () => {
        if (recording.current !== current) return;
        cancelListening();
        setError("Could not record your request. Try the microphone again.");
      };
      recorder.onstop = async () => {
        recorder.stream.getTracks().forEach((track) => track.stop());
        if (recording.current !== current) return;
        clearTimeout(timeout.current);
        setCloudActivity("transcribing");
        let text = "";
        let failure = "";
        try {
          const response = await fetch("/api/genie/voice/transcribe", {
            method: "POST", body: new Blob(chunks, { type: format }), signal: current.request.signal,
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error?.message ?? "Voice transcription is unavailable.");
          text = result.text;
          if (!text) failure = messages["no-speech"];
        } catch (error) {
          failure = error instanceof Error ? error.message : "Voice transcription is unavailable.";
        }
        if (recording.current !== current) return;
        cancelListening();
        if (failure) setError(failure);
        else finish(text);
      };
      recorder.start();
      timeout.current = setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, 18_000);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (recording.current !== current) return;
      cancelListening();
      const name = error instanceof Error ? error.name : "";
      if (!navigator.mediaDevices) setError("This browser view cannot access the microphone. Open Genie directly in Chrome or Safari.");
      else if (name === "NotAllowedError" || name === "SecurityError") setError("Microphone access is blocked. Allow it in your browser’s site settings and try again.");
      else if (name === "NotFoundError") setError("No microphone was found. Connect a microphone or use text.");
      else if (name === "NotReadableError") setError("The browser could not read the microphone. Check your system microphone settings and try again.");
      else setError("Recording could not start in this browser. Try opening Genie directly or use text.");
    }
  }

  function listen(mode: VoiceMode, language: Language, finish: (transcript: string) => void, pauseMs = 0, interrupt = false) {
    setError("");
    const preferBrowser = mode === "conversation" && Boolean(Recognizer);
    if ((cloud || geminiTranscription) && !preferBrowser) {
      void recordTurn(mode, finish);
      return;
    }
    if (!Recognizer) {
      setError("Speech recognition is unavailable in this browser. Use a browser with microphone transcription support.");
      return;
    }
    if (active.current) {
      active.current.stop();
      return;
    }
    if (!interrupt) stopSpeaking();
    const recognition = new Recognizer();
    recognition.lang = locale(language);
    if (packs[language] === "available" && "processLocally" in recognition) recognition.processLocally = true;
    recognition.continuous = pauseMs > 0;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    active.current = recognition;
    setListening(mode);
    setInterim("");
    let transcript = "";
    let submitted = false;
    recognition.onspeechstart = () => {
      if (active.current === recognition && interrupt) stopSpeaking();
    };
    const submit = () => {
      if (submitted || !transcript.trim()) return;
      submitted = true;
      finish(transcript.trim());
    };
    let failed = false;
    let useRecording = false;
    recognition.onresult = (event) => {
      if (active.current !== recognition) return;
      let finalText = "";
      let partial = "";
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index];
        if (result.isFinal) finalText += result[0].transcript;
        else partial += result[0].transcript;
      }
      transcript += finalText;
      setInterim(transcript + partial);
      if (submitted || !transcript.trim()) return;
      clearTimeout(timeout.current);
      timeout.current = setTimeout(() => {
        if (active.current === recognition) recognition.stop();
      }, pauseMs);
    };
    recognition.onerror = (event) => {
      failed = true;
      useRecording = !submitted && preferBrowser && (cloud || geminiTranscription)
        && ["network", "service-not-allowed", "language-not-supported"].includes(event.error);
      if (useRecording) return;
      if (active.current === recognition && event.error !== "aborted") {
        setError(messages[event.error] ?? "Could not start voice recognition. Try the microphone again.");
      }
    };
    recognition.onend = () => {
      if (active.current !== recognition) return;
      clearTimeout(timeout.current);
      active.current = null;
      setListening(null);
      setInterim("");
      if (useRecording) {
        void recordTurn(mode, finish);
        return;
      }
      if (!failed) submit();
      if (!submitted && !failed) setError(messages["no-speech"]);
    };
    try {
      recognition.start();
      timeout.current = setTimeout(() => {
        if (active.current !== recognition || submitted) return;
        cancelListening();
        setError("No transcript arrived. Try again or use the keyboard.");
      }, 18_000);
    } catch {
      active.current = null;
      setListening(null);
      setError("The microphone could not start. Check the browser permission and try again.");
    }
  }

  return { browserRecognition: Boolean(Recognizer), cloud, easyVoice, geminiTranscription, cloudActivity, listening, speaking, interim, error, listen, speak, stopSpeaking, cancelListening, packs, checkPack, installPack };
}
