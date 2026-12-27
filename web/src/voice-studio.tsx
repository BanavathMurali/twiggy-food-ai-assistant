import { useEffect, useRef, useState } from "react";
import { Activity, ArrowRight, AudioLines, Check, Download, Keyboard, Mic, ShieldCheck, ShoppingBag, Square, Volume2, VolumeX, X } from "lucide-react";
import type { Cart, Order } from "../../src/contracts";
import type { Language, Message, Review, ToolTrace, WebProfile } from "../../src/genie/contracts";
import { rupees } from "./cart-pane";
import { diets } from "./entry";
import { useLiveVoice } from "./live-voice";
import type { useVoice } from "./voice";

export function VoiceStudio({
  open, liveEnabled, profile, cart, order, review, voice, language, transcript, draft, cartError, onDraftChange, onSendDraft, reply, traces, busy,
  muteReplies, onMute, onLanguage, onListen, onClose, onKeyboard, onApprove,
}: {
  open: boolean;
  liveEnabled: boolean;
  profile: WebProfile;
  cart: Cart | null;
  order: Order | null;
  review: Review | null;
  voice: ReturnType<typeof useVoice>;
  language: Language;
  transcript: string;
  draft: string | null;
  cartError: string;
  onDraftChange: (text: string) => void;
  onSendDraft: () => void;
  reply?: Message;
  traces: ToolTrace[];
  busy: boolean;
  muteReplies: boolean;
  onMute: () => void;
  onLanguage: (language: Language) => void;
  onListen: (pauseMs: number, interrupt: boolean) => void;
  onClose: () => void;
  onKeyboard: () => void;
  onApprove: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const live = useLiveVoice();
  const liveActive = live.status !== "idle";
  useEffect(() => { if (!open) live.stop(); }, [open, live.stop]);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    else if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  const [handsFree, setHandsFree] = useState(false);
  const [interrupt, setInterrupt] = useState(false);
  const [pauseMs, setPauseMs] = useState(700);
  useEffect(() => {
    if (!open || liveActive) setHandsFree(false);
  }, [open, liveActive]);
  useEffect(() => {
    if (!open || liveActive || !handsFree || busy || draft || voice.listening || voice.error
      || (voice.speaking && !interrupt)) return;
    const timer = window.setTimeout(() => onListen(pauseMs, voice.speaking && interrupt), 150);
    return () => window.clearTimeout(timer);
  }, [open, liveActive, handsFree, busy, draft, voice.listening, voice.error, voice.speaking, interrupt, pauseMs, onListen]);

  const listening = voice.listening === "conversation";
  const state = listening ? "listening" : busy ? "working" : voice.speaking ? "speaking" : "ready";
  const stateLabel = {
    listening: voice.cloudActivity === "opening" ? "Opening the microphone"
      : voice.cloudActivity === "recording" ? "Tap the microphone again to transcribe"
        : voice.cloudActivity === "transcribing" ? "Transcribing your request" : "Listening to you",
    working: "Genie is checking your request",
    speaking: "Genie is speaking",
    ready: "Ready when you are",
  }[state];
  const pack = voice.packs[language];
  const total = cart?.total ?? 0;
  const budget = cart?.budget ?? profile.budget;
  const running = traces.find((trace) => trace.status === "running");

  return <dialog className="voice-studio" aria-labelledby="voice-studio-title" ref={dialog} onClose={onClose}>
    {open && <>
      <header className="studio-header">
        <span className="studio-mark"><AudioLines size={22} /></span>
        <div><h2 id="voice-studio-title">Talk to Genie</h2><p>Voice ordering · {profile.city}</p></div>
        <button className="icon-button studio-close" aria-label="Close voice conversation" onClick={onClose}><X size={21} /></button>
      </header>
      <div className="studio-grid">
        <section className="studio-stage" data-state={state} aria-label="Voice conversation">
          {liveEnabled && <div className="live-voice-controls">
            <button type="button" className="button discover-voice" disabled={busy || listening}
              onClick={() => {
                if (liveActive) live.stop();
                else {
                  voice.stopSpeaking();
                  void live.start();
                }
              }}>{liveActive ? "End live voice" : "Start live voice"}</button>
            <p role="status">{live.status === "connecting" ? "Connecting…" : live.status === "live"
              ? "Live microphone on" : "Gemini Live · menu lookup"}</p>
            <p>Audio goes to Gemini while live. Use the cart to check out.</p>
            {live.error && <p className="studio-error" role="alert">{live.error}</p>}
          </div>}
          <div hidden={liveActive}>
          <div className="studio-language">
            <label>Speech language
              <select aria-label="Conversation language" value={language} disabled={listening || busy}
                onChange={(event) => onLanguage(event.target.value as Language)}>
                <option value="hinglish">Hinglish</option>
                <option value="english">English</option>
              </select>
            </label>
            {pack === "available" && <span className="studio-local"><Check size={13} /> On-device input</span>}
          </div>
          <div className="studio-center">
            <button type="button" className="studio-microphone"
              aria-label={handsFree || listening ? "Stop listening" : voice.speaking ? "Stop spoken reply" : "Start speaking"}
              disabled={busy} onClick={() => {
                if (handsFree || listening) {
                  setHandsFree(false);
                  voice.cancelListening();
                } else if (voice.speaking) {
                  voice.stopSpeaking();
                } else {
                  setHandsFree(voice.browserRecognition);
                  onListen(pauseMs, false);
                }
              }}>
              {handsFree || listening || voice.speaking ? <Square size={23} /> : <Mic size={29} />}
            </button>
            <div className="studio-wave" aria-hidden="true">{[9, 15, 23, 29, 19, 13, 8].map((height) =>
              <span key={height} style={{ height }} />)}</div>
            <p className="studio-state" role="status">{stateLabel}</p>
            {running ? <p className="studio-tool"><Activity size={14} /> <code>{running.name}</code></p>
              : state === "ready" && <p className="studio-hint">Tap the mic and speak. Genie sends your request when the turn ends. Review checkout before sending a confirmation.</p>}
          </div>
          <div className="studio-transcript" aria-live="polite">
            {voice.interim || transcript
              ? <div><strong>You said</strong><p>{voice.interim || transcript}</p></div> : null}
            {reply && <div><strong>Genie</strong><p>{reply.text}</p></div>}
            {!transcript && !reply && <p>Try a dish, a budget, or an allergy you want Genie to check.</p>}
          </div>
          {draft !== null && !listening && <form className="studio-draft" onSubmit={(event) => {
            event.preventDefault();
            onSendDraft();
          }}>
            <label htmlFor="studio-draft-text">Review what Genie heard</label>
            <textarea id="studio-draft-text" value={draft} maxLength={1000}
              onChange={(event) => onDraftChange(event.target.value)} />
            <button type="submit" disabled={busy || !draft.trim()}>Send transcript <ArrowRight size={15} /></button>
          </form>}
          {voice.error && <p className="studio-error" role="alert">{voice.error}</p>}
          {voice.browserRecognition && <details>
            <summary>Voice settings</summary>
            <label>Pause before sending <select value={pauseMs} disabled={listening}
              onChange={(event) => setPauseMs(Number(event.target.value))}>
              <option value={700}>0.7 seconds</option>
              <option value={1300}>1.3 seconds</option>
              <option value={2000}>2 seconds</option>
            </select></label>
            <label><input type="checkbox" checked={interrupt} disabled={listening}
              onChange={(event) => setInterrupt(event.target.checked)} /> Stop replies when I speak</label>
          </details>}
          <div className="studio-actions">
            <button type="button" aria-pressed={muteReplies} onClick={onMute}>
              {muteReplies ? <VolumeX size={16} /> : <Volume2 size={16} />}
              {muteReplies ? "Replies muted" : "Mute replies"}
            </button>
            <button type="button" disabled={!reply || listening || busy}
              onClick={() => { if (reply) voice.speak(reply.text, reply.language, reply.id); }}><Volume2 size={16} /> Replay</button>
            <button type="button" onClick={onKeyboard}><Keyboard size={16} /> Use text</button>
          </div>
          {pack === "downloadable" || pack === "downloading" ? <button type="button" className="studio-pack"
            disabled={listening || pack === "downloading"} onClick={() => void voice.installPack(language)}>
            <Download size={15} /> {pack === "downloading" ? "Downloading speech pack…" : "Enable on-device speech"}
          </button> : null}
          <p className="studio-privacy">{voice.cloud
            ? "OpenAI processes your recording. Replies use an AI-generated voice. Genie saves your transcript in chat."
            : voice.geminiTranscription
              ? `Gemini transcribes your recording. ${voice.easyVoice && language === "english" ? "EasyVoice generates spoken replies." : "Your browser reads replies aloud."}`
            : voice.easyVoice && language === "english"
              ? "Your browser transcribes the microphone. EasyVoice generates spoken replies. Genie saves the transcript in chat."
              : "Voice input uses your browser’s speech recognition. Genie saves the transcript in chat."}</p>
          </div>
        </section>
        <aside className="studio-cart" aria-label="Voice order summary">
          <div className="studio-cart-title"><ShoppingBag size={19} /><h3>Order summary</h3></div>
          <p className="studio-diet">{diets[profile.diet]}{profile.allergens.length > 0 && ` · Avoid ${profile.allergens.map((tag) => tag.replace("_", " ")).join(", ")}`}</p>
          {cartError && <p className="form-error" role="alert">{cartError}</p>}
          {cart?.items.length ? <ul>
            {cart.items.map((item) => <li key={item.dish_id}>
              <span>{item.quantity} × {item.name}</span><strong>{rupees(item.line_total)}</strong>
            </li>)}
          </ul> : <p className="studio-empty">Your cart is empty.</p>}
          <div className="studio-total"><span>Total</span><strong>{rupees(total)}</strong></div>
          {budget !== null && <div className="studio-budget">
            <progress aria-label="Budget used" value={Math.min(total, budget)} max={Math.max(budget, 1)} />
            <span>{rupees(Math.abs(budget - total))} {total > budget ? "over budget" : "left in budget"}</span>
          </div>}
          {cart?.eta && <p className="studio-eta">
            {cart.eta.minutes} min estimated from {cart.eta.basis === "delivery_point" ? "your delivery pin" : "the city reference"}
          </p>}
          {review && <div className="studio-review">
            <p>{review.stage === "reconfirm" ? "Confirm the amount a second time." : "Confirm the current order preview."}</p>
            <button className="button primary" disabled={busy || listening} onClick={onApprove}>
              {review.stage === "reconfirm" ? "Confirm again" : "Place order"} · {rupees(review.cart.total)} <ArrowRight size={15} />
            </button>
          </div>}
          {order && <div className="studio-receipt" role="status">
            <span className="studio-receipt-label">Latest simulated order</span>
            <strong>Order {order.order_id.slice(0, 8).toUpperCase()}</strong>
            <span className="studio-receipt-status">{order.status.toLowerCase().replaceAll("_", " ")}</span>
          </div>}
          <p className="studio-catalogue-note"><ShieldCheck size={15} /> Genie checks declared allergen tags before checkout.</p>
        </aside>
      </div>
    </>}
  </dialog>;
}
