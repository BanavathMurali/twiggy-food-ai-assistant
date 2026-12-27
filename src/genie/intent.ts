import { z } from "zod";
import { allergenSchema, constraintsSchema, type City, type Constraints, type Dish, type Restaurant } from "../contracts.js";
import type { Language } from "./contracts.js";

type SearchIntent = {
  kind: "browse" | "order" | "swap" | "nearby" | "menu_match";
  dish_queries?: string[];
  nearby?: boolean;
  query?: string;
  restaurant?: string;
  city?: City;
  cuisine?: string;
  quantity: number;
  constraints: Constraints;
  min_spice_level?: number;
  max_spice_level?: number;
  swap_from?: string;
  dish_id?: string;
};
type Intent = SearchIntent
  | { kind: "quantity"; quantity: number; query?: string; constraints: Constraints; multiplier?: boolean }
  | { kind: "approve" | "decline" | "preview" | "view" | "track" | "cancel" | "clarify" | "greeting" | "unsupported_diet" | "unsupported_allergen" };

const hindiAliases: Record<string, string> = {
  "बेंगलुरु": "bengaluru", "बैंगलोर": "bengaluru", "मुंबई": "mumbai", "दिल्ली": "delhi",
  "हैदराबाद": "hyderabad", "चेन्नई": "chennai", "पुणे": "pune",
  "तीन सौ": "300", "दो सौ": "200", "चार सौ": "400", "पांच सौ": "500", "पाँच सौ": "500",
  "तीस": "30", "बीस": "20", "चालीस": "40", "एक": "ek", "दो": "do", "तीन": "teen",
  "दस": "das", "हाँ": "haan", "हां": "haan", "जी हाँ": "ji haan", "ठीक है": "theek hai",
  "नहीं": "nahi", "मत": "mat", "बिना": "bina", "मूंगफली": "moongphali", "मूँगफली": "moongphali",
  "अंदर": "andar", "मिनट": "minute", "मिनटों": "minute", "रुपये": "rupees", "रुपए": "rupees",
  "तक": "tak", "से": "se", "कम": "kam", "तीखा": "teekha", "मसालेदार": "spicy", "शाकाहारी": "vegetarian",
  "वेज": "veg", "जैन": "jain", "ऑर्डर": "order", "कर दो": "kar do", "करो": "karo",
  "चाहिए": "chahiye", "रखो": "rakho", "रद्द": "cancel", "डिलीवरी": "delivery",
  "छोले भटूरे": "chole bhature", "डोसा": "dosa", "पनीर": "paneer", "बिरयानी": "biryani",
  "इडली": "idli", "चिकन": "chicken", "मीठा": "meetha", "चाइनीज": "chinese",
  "मेरे पास": "mere paas", "आसपास": "aas paas", "नज़दीक": "nazdeek", "रेस्टोरेंट": "restaurant",
};

function transliterate(text: string) {
  let normalized = text.normalize("NFKC").toLowerCase()
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x966))
    .replace(/(?<=\d),(?=\d{3}\b)/g, "");
  for (const [from, to] of Object.entries(hindiAliases).sort(([a], [b]) => b.length - a.length)) {
    normalized = normalized.replaceAll(from, ` ${to} `);
  }
  return normalized.replace(/\s+/g, " ").trim();
}

export function normalize(text: string) {
  return transliterate(text).replace(/[^a-z\d₹]+/g, " ").trim().replace(/\s+/g, " ").replace(/\bsambhar\b/g, "sambar");
}

export function inferLanguage(text: string, preferred: Language): Language {
  return preferred === "hinglish" || /[\u0900-\u097F]/.test(text)
    || /\b(karo|chahiye|andar|nahi|nahin|haan|kar do|bina|teekha|kam|rakho|dikhao)\b/i.test(text)
    ? "hinglish" : "english";
}

const quantityWords = new Map(Object.entries({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, das: 10, dus: 10,
}));
const numberWords = [...quantityWords.keys()].join("|");
const numberCapture = `(\\d{1,2}|${numberWords})`;

function readQuantity(word: string | undefined) {
  if (!word) return undefined;
  return quantityWords.get(word) ?? Number(word);
}

const aliases = {
  dairy: "dairy|milk|doodh",
  egg: "eggs?|anda",
  gluten: "gluten",
  peanut: "peanuts?|moongphali|mungfali|moongfali|nuts",
  shellfish: "shellfish|prawns?|shrimp|jhinga",
  soy: "soy|soya",
  tree_nut: "tree nuts?|nuts|almonds?|cashews?|walnuts?|pistachios?|hazelnuts?",
} satisfies Record<z.infer<typeof allergenSchema>, string>;
const allergenTerms = Object.values(aliases).join("|");

function excludedAllergens(text: string) {
  return allergenSchema.options.filter((tag) => {
    const alias = `(?:${aliases[tag]})`;
    const previousTags = `(?:(?:${allergenTerms}) (?:and |or |aur |ya )?)*`;
    return new RegExp(`\\b(?:no|without|avoid|allergic to|allergy to|bina|mat) (?:any )?${previousTags}${alias}\\b`).test(text)
      || new RegExp(`\\b${alias} (?:se )?(?:free|allergy|nahi|nahin|mat)\\b`).test(text);
  });
}

const spokenNumbers = new Map([...quantityWords, ...Object.entries({
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  bees: 20, tees: 30, chalis: 40, chaalis: 40, pachaas: 50,
})]);
const spokenUnits = [...quantityWords].filter(([, value]) => value < 10).map(([word]) => word).join("|");
const spokenTens = [...spokenNumbers].filter(([, value]) => value >= 20).map(([word]) => word).join("|");
const spokenRemainder = `(?:(?:${spokenTens})(?: (?:${spokenUnits}))?|${[...spokenNumbers.keys()].join("|")})`;
const spokenAmount = new RegExp(
  `\\b(?:(${spokenUnits}|[1-9]|a) (?:hundred|sau)(?: (?:and |aur )?(${spokenRemainder}))?|(${spokenRemainder}))\\b`, "g",
);

function withSpokenAmounts(text: string) {
  return text.replace(spokenAmount, (_match, prefix: string | undefined, remainder: string | undefined, amount: string | undefined) => {
    const hundreds = prefix === "a" ? 1 : (spokenNumbers.get(prefix ?? "") ?? Number(prefix ?? 0));
    const rest = (remainder ?? amount ?? "").split(" ").reduce((sum, word) => sum + (spokenNumbers.get(word) ?? 0), 0);
    return String(hundreds * 100 + rest);
  });
}

function readBudget(text: string) {
  const explicit = text.match(
    /\b(under|below|up to|max|within|budget(?: of)?|less than|at most) (?:₹\s*|rs )?([0-9]{1,6})(?!\d|\s*(?:minutes?|mins?)\b)/,
  );
  if (explicit) return Math.max(0, Number(explicit[2]) - Number(/^(under|below|less than)$/.test(explicit[1])));
  const hindiLimit = text.match(/\b([0-9]{1,6})(?: (?:rupees?|rs))? (se kam|(?:ke )?andar|tak)\b/);
  if (hindiLimit) return Math.max(0, Number(hindiLimit[1]) - Number(hindiLimit[2] === "se kam"));
  const amount = text.match(/(?:₹\s*|\brs )([0-9]{1,6})|\b([0-9]{1,6})\s*(?:rupees?|rs)\b/);
  return amount ? Number(amount[1] ?? amount[2]) : undefined;
}

function readConstraints(text: string): Constraints {
  const diet = /\bjain\b/.test(text) ? "jain"
    : /\beggetarian\b/.test(text) ? "eggetarian"
      : /\b(?:non veg|nonveg|non vegetarian)\b/.test(text) ? "nonveg"
        : /\b(?:veg|vegetarian)\b/.test(text) ? "veg" : undefined;
  const amounts = withSpokenAmounts(text).replace(/\bles than\b/g, "less than");
  const eta = amounts.match(/\b(?:(under|below|less than|within|up to|at most) )?(\d{1,3})\s*(?:minutes?|mins?)( se kam)?\b/);
  const strictEta = eta?.[3] || /^(under|below|less than)$/.test(eta?.[1] ?? "");
  return {
    diet, exclude_allergens: excludedAllergens(text), max_total: readBudget(amounts),
    max_eta_minutes: eta ? Math.max(0, Number(eta[2]) - (strictEta ? 1 : 0)) : undefined,
  };
}

function unsupportedAllergy(text: string, constraints: Constraints) {
  const raw = transliterate(text);
  const phrase = raw.match(/\b(?:allergic to|allergy to)\s+([^.?!]+)/)?.[1]
    ?.split(/\b(?:and|aur)\s+(?:i |please |want |need )/)[0];
  if (phrase) {
    const recognized = new RegExp(`^(?:${allergenTerms})\\b`);
    return phrase.split(/,|\s+(?:and|or|aur|ya)\s+/).some((term) =>
      term.trim() !== "" && !recognized.test(term.trim()));
  }
  return /\b(?:allergic|allergy)\b/.test(normalize(text)) && !constraints.exclude_allergens?.length;
}

const supportedCuisines = [
  ["chinese", "Chinese"], ["(?:desserts?|meetha|something sweet)", "Desserts"],
  ["north indian", "North Indian"], ["south indian", "South Indian"],
  ["street food", "Street Food"], ["seafood", "Seafood"], ["healthy", "Healthy"],
] as const;

function contains(text: string, name: string) {
  return ` ${text} `.includes(` ${name} `) || ` ${text} `.includes(` ${name}s `);
}

export function createIntentReader(restaurants: Restaurant[], dishes: Dish[]) {
  const dishNames = new Map<string, string>();
  for (const { name } of dishes) {
    const base = name.replace(/\s*\([^)]*\)$/, "");
    dishNames.set(normalize(name), name);
    dishNames.set(normalize(base), base);
  }
  const dishAliases = [...dishNames.keys()].sort((a, b) => b.length - a.length);
  const restaurantNames = restaurants.map((restaurant) => normalize(restaurant.name))
    .sort((a, b) => b.length - a.length);
  const cities = [...new Set(restaurants.map((restaurant) => restaurant.city))];
  function dishQuery(text: string) {
    const alias = dishAliases.find((name) => contains(text, name));
    return alias ? dishNames.get(alias)
      : text.match(/\b(?:fried rice|biryani|noodles|paneer|dosa|paratha|salad|idli|khichdi|chicken|upma)\b/)?.[0];
  }

  function read(text: string, hasReview: boolean): Intent {
    const normalized = normalize(text);
    if (/^(?:hello|hi|hey|hello genie|hi genie|namaste|how are you)$/.test(normalized)) return { kind: "greeting" };
    if (/^yes (?:you can |please )?place (?:(?:this|the|my) )?order(?: please)?$/.test(normalized)) {
      return { kind: "approve" };
    }
    if (/^(?:yes(?: please)?|yes confirm|yes place (?:(?:this|the|my) )?order|confirm(?: my| this| the)? order|confirmed|haan(?: ji)?(?: please)?|ji haan|haan (?:order|place)(?: kar)? (?:do|karo)|theek hai order kar do)$/.test(normalized)) {
      return { kind: "approve" };
    }
    if (/^(?:no|no thanks|nahi|nahin|don t place|mat karo|skip|cancel preview)$/.test(normalized)) {
      return { kind: "decline" };
    }
    if (/^(?:please )?cancel\b/.test(normalized) || /\border cancel kar(?:o| do)$/.test(normalized)) {
      return { kind: hasReview && !/\b(?:placed|last)\b/.test(normalized) ? "decline" : "cancel" };
    }
    if (/\b(track|order status|where is my order|delivery status|order kaha|order kahan|order kab)\b/.test(normalized)) {
      return { kind: "track" };
    }
    if (/\b(preview|checkout|check out|see the total|show total)\b/.test(normalized)) return { kind: "preview" };
    if (/^(?:view|show|open|see) (?:my |the )?cart$|^cart dikhao$/.test(normalized)) return { kind: "view" };
    if (/\bvegan\b/.test(normalized)) return { kind: "unsupported_diet" };
    const constraints = readConstraints(normalized);
    if (unsupportedAllergy(text, constraints)) return { kind: "unsupported_allergen" };

    const swap = /\b(?:swap|replace|change) (?:the )?(.+?) (?:for|with|to) (.+)$/.exec(normalized);
    const target = swap?.[2] ?? normalized;
    const knownRestaurant = restaurantNames.find((name) => contains(target, name));
    const dishText = (knownRestaurant ? target.replace(knownRestaurant, " ") : target).replace(/\bidly\b/g, "idli");
    const alias = dishAliases.find((name) => contains(dishText, name));
    const broaderDish = dishText.match(/\b(?:fried rice|biryani|noodles|paneer|dosa|paratha|salad|idli|khichdi|chicken|upma)\b/)?.[0];
    const query = alias ? dishNames.get(alias) : broaderDish;
    const quantityEdit = target.match(new RegExp(`\\b(?:make (?:it|that)|set (?:it|quantity)(?: to)?|quantity|keep|change to) ${numberCapture}\\b`))
      ?? target.match(new RegExp(`^${numberCapture} (?:kar do|rakho)\\b`));
    if (!swap && (quantityEdit || /^(?:double (?:it|that)|remove (?:it|that))$/.test(normalized))) {
      const quantity = /^(?:remove)/.test(normalized) ? 0
        : readQuantity(quantityEdit?.[1]) ?? 2;
      return { kind: "quantity", quantity, query, constraints, multiplier: /^double\b/.test(normalized) };
    }

    const fromName = !knownRestaurant && /\bfrom\s+([^,.!?]+)/i.exec(text)?.[1];
    const restaurant = knownRestaurant || (fromName ? normalize(fromName).split(/\b(?:whatever|under|with|for)\b/)[0].trim() : undefined);
    const city = cities.find((name) => contains(normalized, name.toLowerCase()))
      ?? (/\bbangalore\b/.test(normalized) ? "Bengaluru" : undefined);
    const cuisine = supportedCuisines.find(([alias]) => new RegExp(`\\b(?:${alias})\\b`).test(target))?.[1];
    const explicitDishId = target.match(/\bd\d{4}\b/i)?.[0].toUpperCase();
    const nearby = /\b(?:near me|enar me|nearby|nearest|closest|around me|around here|mere paas|aas paas|nazdeek)\b/.test(normalized);
    const dishQueries = [...new Set(dishText.split(/\b(?:and|aur)\b/).map(dishQuery).filter((dish) => dish !== undefined))];
    if (!swap && dishQueries.length > 1) {
      return { kind: "menu_match", dish_queries: dishQueries.slice(0, 8), restaurant, city, cuisine, nearby, quantity: 1, constraints };
    }
    if (nearby && !query && !explicitDishId && !/\b(?:order|add|chahiye)\b/.test(normalized)) {
      return { kind: "nearby", city, cuisine, quantity: 1, constraints };
    }
    const maxSpice = /\b(?:less spicy|mild|not spicy|kam (?:spicy|teekha|tikha))\b/.test(target) ? 2 : undefined;
    const minSpice = maxSpice === undefined && /\b(?:spicy|teekha|tikha|chatpata)\b/.test(target) ? 4 : undefined;
    const quantityTarget = alias ?? explicitDishId?.toLowerCase() ?? broaderDish;
    const statedQuantity = readQuantity(normalized.match(new RegExp(`\\bfor ${numberCapture}\\b`))?.[1])
      ?? (quantityTarget
        ? readQuantity(target.match(new RegExp(`\\b${numberCapture} (?:of )?${quantityTarget}s?\\b`))?.[1])
        : undefined);

    if (!swap && !query && !restaurant && !explicitDishId && !cuisine && !constraints.diet
      && !constraints.exclude_allergens?.length && constraints.max_total === undefined
      && constraints.max_eta_minutes === undefined && minSpice === undefined && maxSpice === undefined) {
      return { kind: "clarify" };
    }

    const browse = (/\b(?:show|find|suggest|browse|options|recommend|available|what can|dikhao|batao)\b/.test(normalized)
      && !/\b(?:order|add|chahiye)\b/.test(normalized))
      || /\b(?:don t|do not|dont|mat) (?:order|add)\b/.test(normalized);
    return {
      kind: swap ? "swap" : browse ? "browse" : "order",
      query, restaurant, cuisine, dish_id: explicitDishId, city,
      quantity: Math.min(99, Math.max(1, statedQuantity ?? 1)),
      constraints,
      min_spice_level: minSpice, max_spice_level: maxSpice, swap_from: swap?.[1],
    };
  }
  return { read };
}

const modelIntentSchema = z.object({
  kind: z.enum(["browse", "order", "conversation"]),
  reply: z.string().max(500).optional(),
  query: z.string().max(120).nullish(),
  cuisine: z.string().max(80).nullish(),
  quantity: z.number().int().min(1).max(99).default(1),
  constraints: constraintsSchema.default({}),
  min_spice_level: z.number().int().min(0).max(5).optional(),
  max_spice_level: z.number().int().min(0).max(5).optional(),
});

export type ModelConfig = { url: string; model: string; apiKey?: string };
export async function interpretWithModel(config: ModelConfig, text: string): Promise<SearchIntent | { kind: "conversation"; reply: string } | undefined> {
  try {
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(6_000),
      body: JSON.stringify({
        model: config.model,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "Interpret the message in English or Hindi and return JSON only. For a catalogue search use kind browse or order, optional query (a verbatim dish or restaurant phrase), cuisine, quantity, min_spice_level, max_spice_level, and constraints with diet, exclude_allergens, max_total in INR and max_eta_minutes. For casual conversation unrelated to a search use kind conversation and a short friendly reply. Never claim to have changed a cart, placed an order or used a tool. Never invent catalogue details. Omit unknown fields. If unclear, return {\"kind\":\"browse\",\"constraints\":{}}.",
          },
          { role: "user", content: text },
        ],
      }),
    });
    if (!response.ok) return undefined;
    const result = z.object({
      choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
    }).parse(await response.json());
    const intent = modelIntentSchema.parse(JSON.parse(result.choices[0].message.content));
    if (intent.kind === "conversation") return intent.reply ? { kind: "conversation", reply: intent.reply } : undefined;
    if (!intent.query && !intent.cuisine && !Object.keys(intent.constraints).length
      && intent.min_spice_level === undefined && intent.max_spice_level === undefined) return undefined;
    return { ...intent, kind: intent.kind, query: intent.query ?? undefined, cuisine: intent.cuisine ?? undefined };
  } catch {
    return undefined;
  }
}

export type IntentReader = ReturnType<typeof createIntentReader>;
export type { Intent, SearchIntent };
