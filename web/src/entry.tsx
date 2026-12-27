import { useRef, useState, type FormEvent } from "react";
import { ArrowRight, AudioLines, LocateFixed, MapPin, ShieldCheck, Utensils } from "lucide-react";
import type { WebProfile } from "../../src/genie/contracts";
import { api } from "./api";

export function Brand() {
  return <div className="brand">
    <span className="brand-mark"><Utensils size={18} strokeWidth={2.15} /></span>
    <span><strong>Twiggy</strong><small>Genie</small></span>
  </div>;
}

export function Entry({ children, profile = false }: { children: React.ReactNode; profile?: boolean }) {
  return <main className="entry">
    <section className="entry-story">
      <Brand />
      <div className="entry-copy">
        <h1>{profile ? "Find meals that fit." : "Your next meal starts here."}</h1>
        <p>{profile ? "Give Genie your city, diet and budget so it can find dishes that fit."
          : "Find a dish, review your cart, and follow your order in one conversation."}</p>
      </div>
      <div className="entry-footer"><AudioLines size={17} /> English and Hinglish voice ordering</div>
    </section>
    <section className="entry-content">{children}</section>
  </main>;
}

export function SignIn({ onSuccess }: { onSuccess: () => Promise<void> }) {
  const [signUp, setSignUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email")).trim();
    const password = String(data.get("password"));
    try {
      if (signUp) {
        await api("/api/auth/sign-up/email", "POST", { name: String(data.get("name")).trim(), email, password });
      } else {
        await api("/api/auth/sign-in/email", "POST", { email, password });
      }
      await onSuccess();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Check your email and password and try again.");
    } finally {
      setBusy(false);
    }
  }
  return <Entry>
    <div className="entry-form">
      <h2>{signUp ? "Create an account" : "Welcome back"}</h2>
      <p>{signUp ? "Save your preferences and find your next meal." : "Sign in to your Twiggy account."}</p>
      <form onSubmit={(event) => void submit(event)}>
        {signUp && <label>Name<input name="name" autoComplete="name" maxLength={80} required /></label>}
        <label>Email address<input name="email" type="email" autoComplete="email" required /></label>
        <label>Password<input name="password" type="password"
          autoComplete={signUp ? "new-password" : "current-password"} minLength={8} maxLength={128} required /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Signing in…" : signUp ? "Create account" : "Sign in"} <ArrowRight size={17} />
        </button>
      </form>
      <p className="entry-switch">
        {signUp ? "Already have an account?" : "New to Twiggy?"}{" "}
        <button type="button" onClick={() => { setSignUp(!signUp); setError(""); }}>
          {signUp ? "Sign in" : "Create an account"}
        </button>
      </p>
      <p className="entry-note"><ShieldCheck size={16} /> Orders are simulated.</p>
    </div>
  </Entry>;
}

const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
const allergens = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"] as const;
export const diets = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };

export function ProfileForm({
  initial,
  onSaved,
  onClose,
}: { initial?: WebProfile; onSaved: () => Promise<void>; onClose?: () => void }) {
  const [excluded, setExcluded] = useState<WebProfile["allergens"]>(initial?.allergens ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [coordinates, setCoordinates] = useState({
    lat: initial?.delivery_point?.lat.toString() ?? "",
    lng: initial?.delivery_point?.lng.toString() ?? "",
  });
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState("");
  const locationRequest = useRef(0);

  function clearCoordinates() {
    locationRequest.current++;
    setCoordinates({ lat: "", lng: "" });
    setLocating(false);
    setLocationError("");
  }

  function locate() {
    setLocationError("");
    if (!navigator.geolocation) {
      setLocationError("Location is unavailable. Enter your coordinates below.");
      return;
    }
    const request = ++locationRequest.current;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (request !== locationRequest.current) return;
      setCoordinates({ lat: coords.latitude.toFixed(6), lng: coords.longitude.toFixed(6) });
      setLocating(false);
    }, () => {
      if (request !== locationRequest.current) return;
      setLocationError("Could not get your location. Allow location access or enter your coordinates below.");
      setLocating(false);
    }, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const budget = String(form.get("budget"));
    const lat = coordinates.lat.trim();
    const lng = coordinates.lng.trim();
    try {
      if (Boolean(lat) !== Boolean(lng)) throw new Error("Enter both latitude and longitude for your delivery pin.");
      await api("/api/genie/profile", "PUT", {
        city: form.get("city"), diet: form.get("diet"), address: String(form.get("address")).trim(),
        allergens: excluded, budget: budget === "" ? null : Number(budget),
        delivery_point: lat && lng ? { lat: Number(lat), lng: Number(lng) } : null,
      });
      await onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save your preferences.");
    } finally {
      setBusy(false);
    }
  }

  return <div className={initial ? "profile-form" : "profile-form setup-form"}>
    <h2>{initial ? "Delivery preferences" : "Set up your profile"}</h2>
    <p><MapPin size={15} /> Set a delivery pin to estimate from your address.</p>
    <form onSubmit={(event) => void save(event)}>
      <div className="form-row">
        <label>City<select name="city" aria-label="City" defaultValue={initial?.city ?? ""} onChange={clearCoordinates} required>
          <option value="" disabled>Choose your city</option>
          {cities.map((city) => <option key={city}>{city}</option>)}
        </select></label>
        <label>Diet<select name="diet" aria-label="Diet" defaultValue={initial?.diet ?? "veg"}>
          {Object.entries(diets).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      <label>Delivery address <span className="muted">(optional)</span>
        <textarea name="address" autoComplete="street-address" maxLength={240} rows={2}
          defaultValue={initial?.address} placeholder="Flat or house number, building, street, area, PIN code"
          onChange={clearCoordinates} aria-describedby="address-help" />
      </label>
      <p id="address-help" className="delivery-address-help">The address is saved as entered. Set its pin separately for a location-based ETA.</p>
      <fieldset className="delivery-pin">
        <legend>Delivery pin</legend>
        <span className="pin-basis">{coordinates.lat && coordinates.lng ? "Pin set" : "City-based ETA"}</span>
        <p>{coordinates.lat && coordinates.lng
          ? "This pin will be used for nearby results and simulated delivery times."
          : "At the delivery address? Use your current location. For another address, enter its map coordinates."}</p>
        <div className="pin-actions">
          <button type="button" className="button secondary" onClick={locate} disabled={locating}>
            <LocateFixed size={16} /> {locating ? "Finding location…" : "Use my current location"}
          </button>
          {(coordinates.lat || coordinates.lng) && <button type="button" className="quiet-button" onClick={clearCoordinates}>Clear pin</button>}
        </div>
        <details className="pin-coordinates">
          <summary>Enter coordinates manually</summary>
          <div className="form-row">
            <label>Delivery latitude<input type="number" min={-90} max={90} step="any" value={coordinates.lat} disabled={locating}
              onChange={(event) => setCoordinates((value) => ({ ...value, lat: event.target.value }))} /></label>
            <label>Delivery longitude<input type="number" min={-180} max={180} step="any" value={coordinates.lng} disabled={locating}
              onChange={(event) => setCoordinates((value) => ({ ...value, lng: event.target.value }))} /></label>
          </div>
        </details>
        {locationError && <p role="status" className="pin-error">{locationError}</p>}
      </fieldset>
      <label>Default budget <span className="muted">(₹, optional)</span>
        <input name="budget" type="number" min={0} max={1000000} step={1} defaultValue={initial?.budget ?? ""} />
      </label>
      <fieldset>
        <legend>Exclude allergens</legend>
        <div className="allergen-pills">{allergens.map((allergen) => <button
          type="button" key={allergen} className={excluded.includes(allergen) ? "pill selected" : "pill"}
          aria-pressed={excluded.includes(allergen)}
          onClick={() => setExcluded((current) => current.includes(allergen)
            ? current.filter((item) => item !== allergen) : [...current, allergen])}
        >{allergen.replace("_", " ")}</button>)}</div>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="profile-actions">
        {onClose && <button type="button" className="button secondary" onClick={onClose}>Close</button>}
        <button className="button primary" type="submit" disabled={busy || locating}>
          {busy ? "Saving…" : initial ? "Save preferences" : "Start ordering"} <ArrowRight size={17} />
        </button>
      </div>
    </form>
  </div>;
}
