import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/dm-sans";
import "@fontsource/instrument-serif/latin-400.css";
import type { GenieSnapshot } from "../../src/genie/contracts";
import { api, loadGenie, RequestError } from "./api";
import { Brand, Entry, ProfileForm, SignIn } from "./entry";
import { Workbench } from "./workbench";
import "./styles.css";
import "./discovery.css";

function App() {
  const [snapshot, setSnapshot] = useState<GenieSnapshot | null>();
  const [loadError, setLoadError] = useState("");
  const [accountError, setAccountError] = useState("");
  async function refresh() {
    try {
      const data = await loadGenie();
      setSnapshot(data);
      setLoadError("");
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) {
        setSnapshot(null);
        setLoadError("");
      } else {
        throw error;
      }
    }
  }
  function initialLoad() {
    void refresh().catch((error: unknown) => setLoadError(error instanceof Error ? error.message : "Could not load Genie."));
  }
  useEffect(initialLoad, []);
  async function signOut() {
    setAccountError("");
    try {
      await api("/api/auth/sign-out", "POST", {});
      setSnapshot(null);
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : "Could not sign out.");
    }
  }

  if (snapshot === undefined) return <main className="initial-screen">
    <Brand />
    {loadError ? <><p role="alert">{loadError}</p><button className="button primary" onClick={initialLoad}>Try again</button></> : <p>Opening Genie…</p>}
  </main>;
  if (!snapshot) return <SignIn onSuccess={refresh} />;
  if (!snapshot.profile) return <Entry profile>
    <div className="entry-form">
      <ProfileForm onSaved={refresh} />
      {accountError && <p role="alert">{accountError}</p>}
      <button className="quiet-button setup-signout" onClick={() => void signOut()}>Sign out</button>
    </div>
  </Entry>;
  return <Workbench key={snapshot.user.email} initial={snapshot} onSignOut={signOut} accountError={accountError} />;
}

createRoot(document.getElementById("root")!).render(<App />);
