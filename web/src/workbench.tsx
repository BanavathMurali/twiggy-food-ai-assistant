import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Activity, ArrowRight, AudioLines, ChevronDown, Compass, Flame, Leaf, LogOut, MapPin, MessageCircle, Mic,
  ReceiptText, Send, Settings2, ShoppingBag, Sparkles, Timer, Volume2, VolumeX, X,
} from "lucide-react";
import type { Order } from "../../src/contracts";
import type { ChatInput, GenieSnapshot, Language, Message, ToolTrace } from "../../src/genie/contracts";
import { loadGenie, streamTurn } from "./api";
import { CartPane, rupees } from "./cart-pane";
import { Discover } from "./discover";
import { Brand, diets, ProfileForm } from "./entry";
import { useVoice } from "./voice";
import { VoiceStudio } from "./voice-studio";

const starters = [
  { icon: Flame, tone: "spice", label: "Spicy veg", hint: "Under ₹300", prompt: "Show me spicy vegetarian dishes under ₹300." },
  { icon: Leaf, tone: "veg", label: "Jain-friendly", hint: "Browse options", prompt: "Show me Jain-friendly options." },
  { icon: Timer, tone: "quick", label: "Quick delivery", hint: "Within 30 minutes", prompt: "Show dishes that can arrive within 30 minutes." },
];

function ToolActivity({ traces, running = false }: { traces: ToolTrace[]; running?: boolean }) {
  if (!traces.length) return null;
  return <details className="tool-activity" open={running || undefined}>
    <summary><Activity size={14} /> {running ? "Tool activity" : `${traces.length} tool ${traces.length === 1 ? "call" : "calls"}`}</summary>
    <ul>{traces.map((trace) => <li key={trace.id}>
      <span className={`tool-dot ${trace.status}`} /><code>{trace.name}</code>
      <span>{trace.detail?.toLowerCase().replaceAll("_", " ") ?? trace.status}</span>
    </li>)}</ul>
  </details>;
}

function ChatMessage({
  message, disabled, showTools, onChoose, onSpeak,
}: { message: Message; disabled: boolean; showTools: boolean; onChoose: (id: string) => void;
  onSpeak: (text: string, language: Language, messageId: string) => void }) {
  if (message.role === "user") return <div className="chat-message user-message"><p>{message.text}</p></div>;
  return <article className="chat-message genie-message">
    <div className="genie-avatar"><Sparkles size={17} /></div>
    <div className="message-main">
      <header><strong>Genie</strong><button className="icon-button read-message" title="Read reply aloud"
        aria-label="Read reply aloud" onClick={() => onSpeak(message.text, message.language, message.id)}><Volume2 size={15} /></button></header>
      <p>{message.text}</p>
      {message.choices?.length ? <div className="choices">{message.choices.map((choice) => <div className="dish-choice" key={choice.id}>
        <div><div className="choice-name"><span className={`diet-dot ${choice.veg_type}`} /><strong>{choice.name}</strong></div>
          <p>{choice.restaurant} · {choice.eta_minutes} min estimated · {choice.id}</p>
          {choice.allergens.length > 0 && <p>Tags {choice.allergens.map((tag) => tag.replace("_", " ")).join(", ")}</p>}
        </div>
        <button className="button choice-button" aria-label={`Add ${choice.name} to cart`}
          disabled={disabled} onClick={() => onChoose(choice.id)}>
          {choice.quantity > 1 ? `${choice.quantity} × ` : ""}{rupees(choice.price)} <ArrowRight size={15} />
        </button>
      </div>)}</div> : null}
      {showTools && message.trace && <ToolActivity traces={message.trace} />}
    </div>
  </article>;
}

export function Workbench({
  initial, onSignOut, accountError,
}: { initial: GenieSnapshot; onSignOut: () => Promise<void>; accountError: string }) {
  const [session, setSession] = useState(initial);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState("");
  const [trace, setTrace] = useState<ToolTrace[]>([]);
  const [showTools, setShowTools] = useState(true);
  const [editing, setEditing] = useState(false);
  const [drawer, setDrawer] = useState<"cart" | "orders" | null>(null);
  const [section, setSection] = useState<"discover" | "ask">("discover");
  const [studioOpen, setStudioOpen] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [voiceDraft, setVoiceDraft] = useState<string | null>(null);
  const [voiceReply, setVoiceReply] = useState<Message>();
  const [muteReplies, setMuteReplies] = useState(false);
  const [notice, setNotice] = useState("");
  const [voiceLanguage, setVoiceLanguage] = useState<Language>("hinglish");
  const [error, setError] = useState("");
  const [cartError, setCartError] = useState("");
  const activeTurn = useRef<AbortController | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const profileDialog = useRef<HTMLDialogElement>(null);
  const cartDialog = useRef<HTMLDialogElement>(null);
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const studioActive = useRef(false);
  const studioMuted = useRef(false);
  const voice = useVoice(session.cloud_voice, session.easy_voice, session.gemini_transcription);
  const orderId = session.order?.order_id;
  const terminal = session.order?.status === "DELIVERED" || session.order?.status === "CANCELLED";
  const profile = session.profile!;

  useEffect(() => () => activeTurn.current?.abort(), []);
  useEffect(() => {
    if (busy || !session.chat_expires_at) return;
    const timer = window.setTimeout(() => {
      setSession((current) => ({ ...current, messages: [], chat_expires_at: null }));
      setVoiceTranscript("");
      setVoiceReply(undefined);
    }, Math.max(0, Date.parse(session.chat_expires_at) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [busy, session.chat_expires_at]);
  useEffect(() => {
    void voice.checkPack(voiceLanguage);
  }, [voiceLanguage, voice.checkPack]);
  useEffect(() => {
    if (section === "ask" && !drawer) chatEnd.current?.scrollIntoView({ block: "end" });
  }, [session.messages, partial, busy, section, drawer]);
  useEffect(() => {
    if (drawer && !cartDialog.current?.open) cartDialog.current?.showModal();
    if (!drawer && cartDialog.current?.open) cartDialog.current.close();
  }, [drawer]);
  useEffect(() => {
    if (editing && !profileDialog.current?.open) profileDialog.current?.showModal();
    else if (!editing && profileDialog.current?.open) profileDialog.current.close();
  }, [editing]);
  useEffect(() => {
    if (!orderId || terminal) return;
    const events = new EventSource(`/api/genie/orders/${orderId}/events`);
    events.addEventListener("order", (event: MessageEvent<string>) => {
      const order = JSON.parse(event.data) as Order;
      setSession((prev) => prev.order?.order_id === order.order_id ? { ...prev, order } : prev);
      if (order.status === "CANCELLED" || order.status === "DELIVERED") events.close();
    });
    return () => events.close();
  }, [orderId, terminal]);

  async function send(input: ChatInput, speakReply = false) {
    if (activeTurn.current) return;
    const controller = new AbortController();
    activeTurn.current = controller;
    setBusy(true);
    setTrace([]);
    setPartial("");
    setError("");
    setCartError("");
    const conversational = input.kind === "message" || input.kind === "select";
    if (conversational) {
      setSection("ask");
    }
    if (input.kind === "catalogue_add") setNotice("");
    voice.stopSpeaking();
    if (input.kind === "message") {
      const user: Message = { id: crypto.randomUUID(), role: "user", text: input.text, language: input.language };
      setSession((prev) => ({ ...prev, messages: [...prev.messages, user] }));
    }
    let spoken: Message | undefined;
    let actionFailed = false;
    try {
      await streamTurn(input, (event) => {
        switch (event.type) {
          case "delta":
            setPartial((prev) => prev + event.text);
            break;
          case "tool":
            setTrace((prev) => prev.some((item) => item.id === event.trace.id)
              ? prev.map((item) => item.id === event.trace.id ? event.trace : item) : [...prev, event.trace]);
            break;
          case "cart":
            setSession((prev) => ({ ...prev, cart: event.cart }));
            break;
          case "order":
            setSession((prev) => ({ ...prev, order: event.order }));
            setDrawer((current) => current === "cart" ? "orders" : current);
            break;
          case "review":
            setSession((prev) => ({ ...prev, review: event.review }));
            break;
          case "action_error":
            actionFailed = true;
            setCartError(event.message);
            break;
          case "complete":
            setSession((prev) => ({ ...prev, messages: event.messages, chat_expires_at: event.chat_expires_at }));
            setPartial("");
            if (conversational) spoken = event.messages.at(-1);
            break;
        }
      }, controller.signal);
      if (speakReply && spoken) {
        setVoiceReply(spoken);
        if (studioActive.current && !studioMuted.current) voice.speak(spoken.text, spoken.language, spoken.id);
      }
      if (input.kind === "catalogue_add" && !actionFailed) setNotice("Added to your cart.");
    } catch (error) {
      if (!controller.signal.aborted) {
        const showError = conversational ? setError : setCartError;
        showError(error instanceof Error ? error.message : "The request could not be completed.");
        try { setSession(await loadGenie()); } catch { /* Keep the most recent data on screen. */ }
      }
    } finally {
      activeTurn.current = null;
      setPartial("");
      setBusy(false);
    }
  }

  function message(text: string, language: Language = "english", speakReply = false) {
    if (!text.trim() || busy || activeTurn.current) return;
    const review = session.review;
    setDraft("");
    void send({
      kind: "message", text: text.trim(), language,
      approval: review ? { confirmation_id: review.confirmation_id, stage: review.stage } : undefined,
    }, speakReply);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    message(draft);
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      message(draft);
    }
  }

  const activeToolLanguage = session.messages.at(-1)?.language ?? "english";
  const cartCount = session.cart?.items.reduce((count, item) => count + item.quantity, 0) ?? 0;
  const hasConversation = session.messages.length > 0 || busy;

  function showOrders() {
    setDrawer("orders");
  }

  function showSection(next: "discover" | "ask") {
    setSection(next);
  }

  function openStudio() {
    studioActive.current = true;
    voice.cancelListening();
    setVoiceDraft(null);
    setStudioOpen(true);
  }

  function closeStudio() {
    studioActive.current = false;
    voice.cancelListening();
    voice.stopSpeaking();
    setStudioOpen(false);
  }

  function listenInStudio(pauseMs: number, interrupt: boolean) {
    if (!voice.listening) setVoiceDraft(null);
    voice.listen("conversation", voiceLanguage, (text) => {
      if (!studioActive.current || activeTurn.current) return;
      if (session.review) {
        setVoiceDraft(text);
        return;
      }
      setVoiceTranscript(text);
      setVoiceReply(undefined);
      message(text, voiceLanguage, true);
    }, pauseMs, interrupt);
  }

  function sendVoiceDraft() {
    const text = voiceDraft?.trim();
    if (!text || busy || activeTurn.current) return;
    setVoiceDraft(null);
    setVoiceTranscript(text);
    setVoiceReply(undefined);
    message(text, voiceLanguage, true);
  }

  function approveCheckout() {
    const review = session.review;
    if (!review) return;
    setVoiceDraft(null);
    void send({ kind: "approve", language: activeToolLanguage,
      approval: { confirmation_id: review.confirmation_id, stage: review.stage } });
  }

  function editProfile() {
    if (accountMenu.current) accountMenu.current.open = false;
    setEditing(true);
  }

  return <div className="workbench">
    <header className="site-header">
      <div className="site-header-inner">
        <div className="site-identity">
          <button className="brand-home" type="button" onClick={() => showSection("discover")} aria-label="Twiggy Genie home"><Brand /></button>
          <button className="delivery-button" type="button" onClick={editProfile} disabled={busy}>
            <MapPin size={17} />
            <span><small>{profile.delivery_point ? "Delivery pin set" : "City-based ETA"}</small><strong>{profile.city}</strong></span>
            <ChevronDown size={13} />
          </button>
        </div>
        <nav className="main-views" aria-label="Ordering">
          <button type="button" aria-current={section === "discover" ? "page" : undefined}
            onClick={() => showSection("discover")}><Compass size={16} /> Discover</button>
          <button type="button" aria-current={section === "ask" ? "page" : undefined}
            onClick={() => showSection("ask")}><MessageCircle size={16} /> Chat</button>
        </nav>
        <div className="site-actions">
          <button className="header-orders" aria-label="Orders" onClick={showOrders}>
            <ReceiptText size={17} /> <span>Orders</span>
            {session.order && !terminal && <i aria-label="Order in progress" />}
          </button>
          <details className="account-menu" ref={accountMenu}>
            <summary aria-label="Account menu">
              <span className="user-avatar">{session.user.name.slice(0, 2).toUpperCase()}</span>
              <span className="account-name">{session.user.name}</span>
              <ChevronDown size={13} />
            </summary>
            <div className="account-popover">
              <strong>{session.user.name}</strong>
              <span>{diets[profile.diet]}</span>
              <button type="button" onClick={editProfile} disabled={busy}><Settings2 size={16} /> Preferences</button>
              <button type="button" onClick={() => void onSignOut()}><LogOut size={16} /> Sign out</button>
              {accountError && <p role="alert" className="account-error">{accountError}</p>}
            </div>
          </details>
        </div>
      </div>
    </header>
    <div className="workspace-frame">
      <nav className="mobile-tabs" aria-label="View">
        <button aria-pressed={section === "discover"} onClick={() => showSection("discover")}><Compass size={16} /> Discover</button>
        <button aria-pressed={section === "ask"} onClick={() => showSection("ask")}><MessageCircle size={16} /> Chat</button>
      </nav>
      <div className="workspace-grid">
        {section === "discover" ? <div className="discover-shell">
          {notice && <div className="catalogue-notice" role="status"><p>{notice}</p>
            <button className="icon-button" aria-label="Dismiss catalogue update" onClick={() => setNotice("")}><X size={17} /></button>
          </div>}
          {error && <div className="catalogue-notice catalogue-error" role="alert"><p>{error}</p></div>}
          {cartError && !drawer && <div className="catalogue-notice catalogue-error" role="alert"><p>{cartError}</p></div>}
          <Discover profile={profile} busy={busy} onAsk={(query) => {
            if (query) setDraft(query);
            showSection("ask");
            requestAnimationFrame(() => composer.current?.focus());
          }} onVoice={openStudio}
            onAdd={(dish_id, constraints) => void send({ kind: "catalogue_add", dish_id, constraints, language: "english" })} />
        </div> : <main className="chat-shell">
          <header className="chat-header">
            <div className="assistant-heading">
              <span className="assistant-mark"><Sparkles size={19} /></span>
              <div><h1>Order with Genie</h1><p>{diets[profile.diet]}{profile.budget !== null && ` · ${rupees(profile.budget)} budget`}</p></div>
            </div>
            <button className={`button toolbar ${showTools ? "enabled" : ""}`} aria-pressed={showTools}
              onClick={() => setShowTools(!showTools)} aria-label="Tool activity">
              <Activity size={16} /><span>Tool activity</span>
            </button>
          </header>
          <div className="conversation">
            {!hasConversation ? <div className="welcome">
              <section className="chat-welcome">
                <span className="assistant-mark"><Sparkles size={21} /></span>
                <h2>What would you like to order?</h2>
                <p>Name a dish, a budget, or your delivery limit. Genie checks the catalogue before preparing a cart.</p>
              </section>
              <section className="starter-section">
                <h3>Suggestions to try</h3>
                <div className="starters">{starters.map(({ icon: Icon, tone, label, hint, prompt }) => <button key={label} onClick={() => message(prompt)}>
                  <span className={`starter-icon ${tone}`}><Icon size={18} strokeWidth={1.9} /></span>
                  <span className="starter-text"><strong>{label}</strong><small>{hint}</small></span>
                  <ArrowRight className="starter-arrow" size={15} />
                </button>)}</div>
              </section>
            </div> : <div className="messages" aria-label="Conversation">
              {session.messages.map((item) => <ChatMessage key={item.id} message={item} disabled={busy} showTools={showTools}
                onChoose={(dish_id) => void send({ kind: "select", dish_id, language: activeToolLanguage })} onSpeak={voice.speak} />)}
              {busy && <article className="chat-message genie-message">
                <div className="genie-avatar"><Sparkles size={17} /></div>
                <div className="message-main">
                  <header><strong>Genie</strong></header>
                  <p className={partial ? "" : "working"}>{partial || "Working on it…"}</p>
                  {showTools && <ToolActivity traces={trace} running />}
                </div>
              </article>}
            </div>}
            <div ref={chatEnd} />
          </div>
          <div className="composer-wrap">
            {(error || voice.error) && <div className="chat-error" role="alert">{error || voice.error}</div>}
            {voice.listening && <div role="status" className="voice-status"><span />
              {voice.interim || (voice.listening === "dictate" ? "Listening for dictation…" : "Listening for your voice message…")}
            </div>}
            {voice.speaking && <button className="quiet-button speaking-status" onClick={voice.stopSpeaking}>
              <VolumeX size={16} /> Stop spoken reply
            </button>}
            <form className="composer" onSubmit={submit}>
              <textarea ref={composer} aria-label="Message Genie" placeholder="Ask Genie about your next meal…" value={draft}
                maxLength={1000} rows={2} onChange={(event) => setDraft(event.target.value)} onKeyDown={onComposerKey} />
              <div className="composer-actions">
                <div className="voice-controls">
                  <button className={`voice-button ${voice.listening === "dictate" ? "listening" : ""}`} type="button"
                    disabled={busy || voice.listening === "conversation"}
                    title={voice.cloud || voice.geminiTranscription ? "Record a message. Tap again to transcribe." : "Dictate a message"}
                    onClick={() => voice.listen("dictate", voiceLanguage, (text) => {
                      setDraft((current) => current ? `${current} ${text}` : text);
                      composer.current?.focus();
                    })}><Mic size={17} /><span>{voice.listening === "dictate" ? "Stop" : "Dictate"}</span></button>
                  <button className="voice-button voice-chat" type="button"
                    disabled={busy || voice.listening === "dictate"} title="Open voice conversation"
                    onClick={openStudio}><AudioLines size={17} /><span>Voice chat</span></button>
                  <select aria-label="Voice language" className="language-select" value={voiceLanguage}
                    disabled={Boolean(voice.listening)} onChange={(event) => setVoiceLanguage(event.target.value as Language)}>
                    <option value="hinglish">Hinglish</option><option value="english">English</option>
                  </select>
                </div>
                <button className="send-button" title="Send message" aria-label="Send message" type="submit"
                  disabled={busy || !draft.trim()}><Send size={17} /></button>
              </div>
            </form>
          </div>
        </main>}
      </div>
      <div className="cart-dock">
        <button className="cart-dock-button" type="button" aria-haspopup="dialog" onClick={() => setDrawer("cart")}>
          <ShoppingBag size={18} /><span>View cart <small>{cartCount} {cartCount === 1 ? "item" : "items"}</small></span>
          {cartCount > 0 && <strong>{rupees(session.cart?.total ?? 0)}</strong>} <ArrowRight size={17} />
        </button>
      </div>
    </div>
    <dialog className="cart-drawer" aria-labelledby="cart-drawer-title" ref={cartDialog}
      onClose={() => setDrawer(null)} onClick={(event) => {
        if (event.target === event.currentTarget) setDrawer(null);
      }}>
      {drawer && <div className="cart-drawer-body">
        <header className="cart-drawer-header">
          <h2 id="cart-drawer-title">{drawer === "cart" ? "Cart" : "Orders"}</h2>
          <button type="button" className="icon-button" aria-label="Close cart drawer" onClick={() => setDrawer(null)}><X size={20} /></button>
        </header>
        <nav className="cart-drawer-tabs" aria-label="Cart drawer">
          <button type="button" aria-pressed={drawer === "cart"} onClick={() => setDrawer("cart")}>Cart</button>
          <button type="button" aria-pressed={drawer === "orders"} onClick={showOrders}>Tracking</button>
        </nav>
        <CartPane view={drawer} cart={session.cart} order={session.order} review={session.review} disabled={busy} error={cartError}
          onQuantity={(dish_id, quantity) => void send({ kind: "quantity", dish_id, quantity, language: activeToolLanguage })}
          onPreview={() => void send({ kind: "preview", language: activeToolLanguage })}
          onApprove={approveCheckout}
          onCancel={(order_id) => void send({ kind: "cancel", order_id, language: activeToolLanguage })} />
      </div>}
    </dialog>
    <dialog className="settings-dialog" ref={profileDialog} onClose={() => setEditing(false)}>
      {editing && <ProfileForm initial={profile} onClose={() => setEditing(false)}
        onSaved={async () => { setSession(await loadGenie()); setEditing(false); }} />}
    </dialog>
    <VoiceStudio open={studioOpen} liveEnabled={Boolean(session.live_voice)} profile={profile} cart={session.cart} order={session.order} review={session.review}
      voice={voice} language={voiceLanguage} transcript={voiceTranscript} draft={voiceDraft} cartError={cartError}
      onDraftChange={setVoiceDraft} onSendDraft={sendVoiceDraft} reply={voiceReply} traces={trace} busy={busy}
      muteReplies={muteReplies} onMute={() => {
        studioMuted.current = !studioMuted.current;
        if (studioMuted.current) voice.stopSpeaking();
        setMuteReplies(studioMuted.current);
      }}
      onLanguage={setVoiceLanguage} onListen={listenInStudio} onClose={closeStudio}
      onKeyboard={() => { closeStudio(); showSection("ask"); requestAnimationFrame(() => composer.current?.focus()); }}
      onApprove={approveCheckout} />
  </div>;
}
