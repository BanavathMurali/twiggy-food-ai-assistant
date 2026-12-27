import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, AudioLines, Clock3, Flame, Leaf, MapPin, MessageCircle, Plus, Search, SlidersHorizontal, Star, Utensils, X } from "lucide-react";
import type { Constraints, SearchResult } from "../../src/contracts";
import type { CatalogueInput, WebProfile } from "../../src/genie/contracts";
import { searchCatalogue } from "./api";
import { rupees } from "./cart-pane";
import cholePhoto from "./assets/chole-bhature-editorial.jpg";
import dosaPhoto from "./assets/mysore-masala-dosa.jpg";
import paneerPhoto from "./assets/kadai-paneer.jpg";
import paniPuriPhoto from "./assets/pani-puri.jpg";
import biryaniPhoto from "./assets/paneer-biryani.jpg";

type RestaurantMatch = SearchResult["restaurants"][number];
type Item = RestaurantMatch["matching_dishes"][number] & { restaurant: RestaurantMatch };
const photos = [
  ["mysore masala dosa", dosaPhoto],
  ["paneer biryani", biryaniPhoto],
  ["kadai paneer", paneerPhoto],
  ["pani puri", paniPuriPhoto],
  ["chole bhature", cholePhoto],
] as const;
const cravings = [
  { label: "Dosa", query: "dosa", photo: dosaPhoto },
  { label: "Biryani", query: "biryani", photo: biryaniPhoto },
  { label: "Chole Bhature", query: "chole bhature", photo: cholePhoto },
  { label: "Paneer", query: "paneer", photo: paneerPhoto },
  { label: "Pani Puri", query: "pani puri", photo: paniPuriPhoto },
];
const cuisines = ["Biryani", "Chinese", "Desserts", "Healthy", "North Indian", "Seafood", "South Indian", "Street Food"];
const filters = [
  { id: "all", label: "All dishes", input: {} },
  { id: "fast", label: "Ready within 30 min", input: { max_eta_minutes: 30 } },
  { id: "spicy", label: "Spicy", input: { min_spice_level: 4 } },
  { id: "budget", label: "Within your budget", input: {} },
  { id: "jain", label: "Jain-friendly", input: { diet: "jain" } },
] as const satisfies readonly { id: string; label: string; input: CatalogueInput }[];
type Filter = (typeof filters)[number]["id"];

function photoKey(item: Item) {
  return photos.findIndex(([dish]) => item.name.toLowerCase().startsWith(dish));
}

function catalogueItems(result: SearchResult, filter: Filter, featured: boolean) {
  const dishes = result.restaurants.flatMap((restaurant) => restaurant.matching_dishes.map((dish) => ({ ...dish, restaurant })));
  dishes.sort((a, b) => (filter === "fast" ? a.eta_minutes - b.eta_minutes : filter === "budget" ? a.price - b.price : 0)
    || b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price || a.id.localeCompare(b.id));
  if (!featured) return dishes;
  const cover = photos.flatMap((_, index) => {
    const item = dishes.find((dish) => photoKey(dish) === index);
    return item ? [item] : [];
  });
  const featuredIds = new Set(cover.map(({ id }) => id));
  return [...cover, ...dishes.filter(({ id }) => !featuredIds.has(id))];
}

function DishCard({ item, busy, etaBasis, onAdd }: {
  item: Item; busy: boolean; etaBasis: SearchResult["eta_basis"]; onAdd: () => void;
}) {
  const photo = photos[photoKey(item)]?.[1];
  return <article className="catalogue-card" data-dish-id={item.id}>
    <div className={`catalogue-card-media ${photo ? "" : "catalogue-card-category"}`}>
      {photo
        ? <img src={photo} alt="" loading="lazy" width={720} height={480} />
        : <div><Utensils size={29} strokeWidth={1.35} /><span>{item.restaurant.cuisine}</span></div>}
      <span className="catalogue-time"><Clock3 size={13} /> {item.eta_minutes} min</span>
    </div>
    <div className="catalogue-card-body">
      <div className="catalogue-name">
        <span className={`diet-dot ${item.veg_type}`} aria-label={item.veg_type} />
        <h3>{item.name}</h3>
      </div>
      <div className="catalogue-restaurant">
        <span>{item.restaurant.name}</span>
        <span className="catalogue-rating"><Star size={13} /> {item.rating.toFixed(1)}</span>
      </div>
      <p className="card-estimate">{etaBasis === "delivery_point" ? "From your delivery pin" : "City-based estimate"}</p>
      <div className="catalogue-tags">
        {item.jain_friendly && <span><Leaf size={12} /> Jain</span>}
        {item.spice_level >= 4 && <span className="spicy"><Flame size={12} /> Spicy</span>}
        <span>Spice {item.spice_level}/5</span>
      </div>
      <details className="catalogue-evidence">
        <summary>Catalogue details</summary>
        <p>{item.id} · {item.restaurant.id} · {item.prep_minutes} min prep</p>
        <p>{item.allergens.length
          ? `Declared allergens · ${item.allergens.map((tag) => tag.replace("_", " ")).join(", ")}`
          : "This dish has no declared allergen tags."}</p>
      </details>
      <div className="catalogue-card-footer">
        <strong>{rupees(item.price)}</strong>
        <button className="button catalogue-add" type="button" onClick={onAdd} disabled={busy}
          aria-label={`Add ${item.name} from ${item.restaurant.name}`}><Plus size={15} /> Add</button>
      </div>
    </div>
  </article>;
}

export function Discover({
  profile, busy, onAdd, onVoice, onAsk,
}: {
  profile: WebProfile;
  busy: boolean;
  onAdd: (id: string, restrictions: Constraints) => void;
  onVoice: () => void;
  onAsk: (query: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(6);
  const [result, setResult] = useState<SearchResult>();
  const [error, setError] = useState("");
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const profileKey = JSON.stringify([profile.city, profile.diet, profile.allergens, profile.budget, profile.delivery_point]);
  const filterInput: CatalogueInput = filters.find(({ id }) => id === filter)!.input;
  const shownFilters = filters.filter(({ id }) => id !== "budget" || profile.budget != null);

  useEffect(() => {
    const request = new AbortController();
    setResult(undefined);
    setError("");
    setLimit(6);
    void searchCatalogue({ ...filterInput, query: query || undefined, cuisine: cuisine || undefined }, request.signal)
      .then((data) => { if (!request.signal.aborted) setResult(data); })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setError(error instanceof Error ? error.message : "Could not load the catalogue.");
      });
    return () => request.abort();
  }, [query, cuisine, filterInput, profileKey]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(draft.trim());
    resultsHeading.current?.scrollIntoView({ block: "nearest" });
  }

  const dishes = result ? catalogueItems(result, filter, !query && !cuisine && filter === "all") : [];
  const heading = query ? `Results for “${query}”` : cuisine || `Recommended in ${profile.city}`;

  return <main className="discover-main" aria-label="Discover">
    <section className="catalogue-hero">
      <div className="catalogue-hero-art" aria-hidden="true">
        <img src={biryaniPhoto} alt="" fetchPriority="high" />
      </div>
      <div className="catalogue-hero-content">
        <div className="hero-city"><MapPin size={15} /> {profile.city}</div>
        <h1>What are you craving?</h1>
        <div className="hero-search-row">
          <form className="catalogue-search" role="search" onSubmit={submit}>
          <Search size={18} />
          <input aria-label="Search dishes or restaurants" placeholder="Search dishes or restaurants"
            value={draft} maxLength={150} onChange={(event) => setDraft(event.target.value)} />
          {draft && <button className="icon-button" aria-label="Clear search" type="button"
            onClick={() => { setDraft(""); setQuery(""); }}><X size={15} /></button>}
          <button type="submit" className="button catalogue-search-button" aria-label="Search catalogue"><ArrowRight size={19} /></button>
          </form>
          <button type="button" className="button discover-ask" onClick={() => onAsk(draft.trim())}><MessageCircle size={17} /> Ask Genie</button>
        </div>
        <button type="button" className="button discover-voice" onClick={onVoice} disabled={busy}>
          <AudioLines size={16} /> Talk to Genie
        </button>
      </div>
    </section>

    <section className="craving-section" aria-label="Browse popular dishes">
      <div className="craving-grid">
        {cravings.map(({ label, query: category, photo }) => <button key={label} type="button"
          className="craving-button" aria-pressed={query.toLowerCase() === category}
          onClick={() => {
            setCuisine("");
            setFilter("all");
            setDraft(category);
            setQuery(category);
          }}>
          <img src={photo} alt="" width={100} height={100} />
          <span>{label}</span>
        </button>)}
      </div>
    </section>

    <section className="catalogue-section" aria-labelledby="catalogue-results">
      <div className="catalogue-heading">
        <div><h2 id="catalogue-results" ref={resultsHeading}>{heading}</h2>
          {result && <p>{result.total_restaurants} matching {result.total_restaurants === 1 ? "restaurant" : "restaurants"} · checked against your profile</p>}
        </div>
        <label className="cuisine-select"><SlidersHorizontal size={15} />
          <select aria-label="Cuisine" value={cuisine} onChange={(event) => setCuisine(event.target.value)}>
            <option value="">All cuisines</option>
            {cuisines.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
      </div>
      <div className="catalogue-filters" aria-label="Dish filters">
        {shownFilters.map(({ id, label }) => <button type="button" key={id} aria-pressed={id === filter}
          onClick={() => setFilter(id)}>{label}</button>)}
      </div>
      {error ? <p className="catalogue-placeholder" role="alert">{error}</p>
        : !result ? <p className="catalogue-placeholder" role="status">Finding eligible dishes…</p>
          : !dishes.length ? <p className="catalogue-placeholder">No eligible dishes match these filters.</p>
            : <div className="catalogue-grid">
              {dishes.slice(0, limit).map((item) => <DishCard key={item.id} item={item} busy={busy} etaBasis={result.eta_basis}
                onAdd={() => onAdd(item.id, { diet: filterInput.diet, max_eta_minutes: filterInput.max_eta_minutes })} />)}
            </div>}
      {dishes.length > 0 && <div className="catalogue-footnote">
        <p>Illustrative photos. Estimated delivery from {result?.eta_basis === "delivery_point" ? "your delivery pin" : "the city reference point"}.</p>
        {dishes.length > limit && <button type="button" className="button secondary"
          onClick={() => setLimit((count) => count + 6)}>Show more <ArrowRight size={15} /></button>}
      </div>}
    </section>
  </main>;
}
