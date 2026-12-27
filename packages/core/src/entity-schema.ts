import { paperTitleKey, parsePaperDate } from "./paper.ts";
import { prepareDetails } from "./details.ts";
import { ENTITY_LIMITS, isEntity, parseEventTime, parsePhone, privateVenue, remoteArea, type EntityDetails, type OpeningHours, type PlaceKind } from "./entity.ts";
import { mediaTies, TITLE_PARTS, type PageWork } from "./media-schema.ts";
import { parseMediaDate } from "./media.ts";
import { covers, coversPage, currencyCode, first, isNode, nameOf, offers, own, scaleRating, textBlocks, textOf, typeName, typesOf, values, withoutFragment, type DataPage, type Node, type PageMeta, type Resolve } from "./schema-details.ts";

// Reads an event, a place, an app, or a job from a page's schema.org data
// and Open Graph properties, when it is the one thing the page is about
// (`pageEntity`).

type EntityType = EntityDetails["type"];

const EVENTS = ["Event", "BusinessEvent", "ChildrensEvent", "ComedyEvent", "CourseInstance", "DanceEvent", "EducationEvent", "ExhibitionEvent", "Festival", "FoodEvent", "Hackathon", "LiteraryEvent", "MusicEvent", "SaleEvent", "ScreeningEvent", "SocialEvent", "SportsEvent", "TheaterEvent", "VisualArtsEvent"];

const PLACES: Readonly<Record<string, PlaceKind>> = {
  Restaurant: "restaurant",
  FastFoodRestaurant: "restaurant",
  FoodEstablishment: "restaurant",
  CafeOrCoffeeShop: "cafe",
  Bakery: "cafe",
  IceCreamShop: "cafe",
  BarOrPub: "bar",
  Brewery: "bar",
  Distillery: "bar",
  Winery: "bar",
  NightClub: "bar",
  LodgingBusiness: "hotel",
  Hotel: "hotel",
  Motel: "hotel",
  Hostel: "hotel",
  BedAndBreakfast: "hotel",
  Resort: "hotel",
  SkiResort: "hotel",
  Campground: "hotel",
  Store: "shop",
  ShoppingCenter: "shop",
  TouristAttraction: "attraction",
  TouristDestination: "attraction",
  Museum: "attraction",
  Park: "attraction",
  Zoo: "attraction",
  Aquarium: "attraction",
  AmusementPark: "attraction",
  ArtGallery: "attraction",
  LandmarksOrHistoricalBuildings: "attraction",
  Beach: "attraction",
  MovieTheater: "attraction",
  PerformingArtsTheater: "attraction",
  MusicVenue: "attraction",
  StadiumOrArena: "attraction",
  Casino: "attraction",
  VacationRental: "other",
  LocalBusiness: "other",
  ProfessionalService: "other",
  HealthAndBeautyBusiness: "other",
  BeautySalon: "other",
  HairSalon: "other",
  DaySpa: "other",
  NailSalon: "other",
  AutomotiveBusiness: "other",
  AutoRepair: "other",
  AutoDealer: "other",
  MedicalBusiness: "other",
  Dentist: "other",
  LegalService: "other",
  RealEstateAgent: "other",
  TravelAgency: "other",
  SportsActivityLocation: "other",
  ExerciseGym: "other",
  HomeAndConstructionBusiness: "other",
  FinancialService: "other",
  BankOrCreditUnion: "other",
  EntertainmentBusiness: "other",
  ChildCare: "other",
  DryCleaningOrLaundry: "other",
  Library: "other",
  TouristInformationCenter: "other",
  AnimalShelter: "other",
  SelfStorage: "other",
};

/** Types of a home: a place of one of them, or a vacation rental, keeps no street, postal code, or phone, and an event there names no venue. */
const RESIDENCES = new Set(["Residence", "House", "SingleFamilyResidence", "Apartment", "ApartmentComplex", "GatedResidenceCommunity", "Accommodation", "Room", "Suite", "VacationRental"]);

/**
 * Types of a public venue, whose name an event keeps. A location of any other
 * type, such as a bare `Place`, may be a home, so it keeps only its city,
 * region, and country unless it names an address of its own.
 */
const PUBLIC_VENUES = new Set([
  ...Object.keys(PLACES),
  "CivicStructure",
  "EventVenue",
  "Airport",
  "BoatTerminal",
  "Bridge",
  "BusStation",
  "Cemetery",
  "GovernmentBuilding",
  "CityHall",
  "Courthouse",
  "Embassy",
  "LegislativeBuilding",
  "Hospital",
  "PlaceOfWorship",
  "BuddhistTemple",
  "Church",
  "CatholicChurch",
  "HinduTemple",
  "Mosque",
  "Synagogue",
  "Playground",
  "RVPark",
  "SubwayStation",
  "TrainStation",
  "CollegeOrUniversity",
  "School",
  "HighSchool",
  "MiddleSchool",
  "ElementarySchool",
  "Preschool",
  "ConventionCenter",
]);

/** Types that make a node something else, even with an entity's type too: a boxed app a shop sells is a product. */
const NOT_ENTITY = new Set(["Product", "IndividualProduct", "ProductModel", "ProductGroup", "SomeProducts", "Person", "Patient", "Order", "OrderItem", "Invoice", "ParcelDelivery"]);

/**
 * Properties of a node other than a web page that name what it is about: a
 * review's restaurant, an article's event. A node one of them names is a
 * mention, never the page's own thing, even as a main entity.
 */
const ABOUT_KEYS = ["itemReviewed", "about", "mentions"];

/**
 * Properties that name a part of another thing: an event's venue, a job's
 * employer, a hotel's bar. A node one of them names isn't the page's own unless
 * the data names it the main entity, as a hotel's page does while its bar names
 * the hotel as its container.
 */
const PART_KEYS = ["location", "jobLocation", "hiringOrganization", "organizer", "performer", "performers", "sponsor", "funder", "event", "events", "subEvent", "superEvent", "containedInPlace", "containsPlace", "contentLocation", "locationCreated", "spatialCoverage", "seller", "brand", "manufacturer", "parentOrganization", "subOrganization", "department"];

const OG_TYPES: Readonly<Record<string, EntityType>> = {
  place: "place",
  "restaurant.restaurant": "place",
  "business.business": "place",
  event: "event",
};

const ENTITY_READ = 50;

const NAMED = new Set(["Person", "Organization", "Corporation", "NGO", "EducationalOrganization", "GovernmentOrganization", "NewsMediaOrganization", "SportsOrganization", "SportsTeam", "PerformingGroup", "MusicGroup", "DanceGroup", "TheaterGroup", "OnlineBusiness", "OnlineStore", ...Object.keys(PLACES)]);

export function entityKind(node: Node): { type: EntityType; kind: string } | undefined {
  const types = typesOf(node);
  if (types.some((name) => NOT_ENTITY.has(name))) return undefined;
  if (types.includes("JobPosting")) return { type: "job", kind: "job" };
  if (types.includes("VideoGame")) return { type: "app", kind: "game" };
  if (types.some((name) => name === "SoftwareApplication" || name === "MobileApplication" || name === "WebApplication")) return { type: "app", kind: "app" };
  if (types.some((name) => EVENTS.includes(name))) return { type: "event", kind: "event" };
  const kinds = types.map((name) => (Object.hasOwn(PLACES, name) ? PLACES[name] : /^[A-Z]\w*Store$/.test(name) && name !== "OnlineStore" ? "shop" : undefined)).filter((kind) => kind !== undefined);
  const kind = kinds.find((found) => found !== "other") ?? kinds[0];
  return kind === undefined ? undefined : { type: "place", kind };
}

function pageNode(types: readonly string[]): boolean {
  return types.some((name) => name.endsWith("Page") || name === "WebSite");
}

export interface EntityMentions {
  about: Set<unknown>;
  parts: Set<unknown>;
}

export function noteEntity(node: Node, things: Node[], mentions: EntityMentions): void {
  if (entityKind(node) !== undefined) things.push(node);
  const types = typesOf(node);
  if (pageNode(types)) return;
  const review = types.some((name) => name.endsWith("Review"));
  const add = (into: Set<unknown>, keys: readonly string[]) => {
    for (const key of keys) {
      for (const item of values(node, key)) {
        into.add(item);
        const id = isNode(item) ? own(item, "@id") : undefined;
        if (typeof id === "string") into.add(id);
      }
    }
  };
  add(mentions.about, review ? [...ABOUT_KEYS, "mainEntity"] : ABOUT_KEYS);
  add(mentions.parts, PART_KEYS);
}

/** Whether a node's `mainEntityOfPage` names this page by address. `true` or a node without an address doesn't count, since site-wide nodes write those. */
function claimsPage(node: Node, address: string | undefined): boolean {
  const claim = own(node, "mainEntityOfPage");
  return address !== undefined && (typeof claim === "string" || isNode(claim)) && coversPage(claim, address);
}

function ogType(page: { ogType?: string | undefined; ogUrl?: string | undefined }, address: string | undefined): EntityType | undefined {
  const type = page.ogType;
  if (type === undefined || !Object.hasOwn(OG_TYPES, type) || page.ogUrl === undefined || address === undefined || !covers(page.ogUrl, address)) return undefined;
  return OG_TYPES[type];
}

/** HTML job descriptions are often escaped once more; `textBlocks` reads both forms. */
function descriptionText(node: Node, max: number): string | undefined {
  const raw = values(node, "description").find((value): value is string => typeof value === "string");
  if (raw === undefined) return undefined;
  const source = !/<\/?[A-Za-z][^<>]*>/.test(raw.slice(0, 4_000)) && /&lt;\/?[A-Za-z]/.test(raw.slice(0, 4_000)) ? raw.slice(0, max * 8).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, "&") : raw;
  const blocks = textBlocks(source, max);
  return blocks === undefined || blocks.length === 0 ? undefined : blocks.map((block) => block.text).join("\n\n");
}

function areaText(value: unknown, resolve: Resolve): string | undefined {
  const target = resolve(value);
  return isNode(target) ? first(target, "name", ENTITY_LIMITS.area) : textOf(target, ENTITY_LIMITS.area);
}

/** The postal address a place names, unless it resolves to a person's node. */
function postalAddress(node: Node, resolve: Resolve): Node | string | undefined {
  const value = resolve(values(node, "address")[0]);
  if (typeof value === "string") return value;
  if (!isNode(value)) return undefined;
  const types = typesOf(value);
  return types.length === 0 || types.includes("PostalAddress") ? value : undefined;
}

function firstName(node: Node, keys: readonly string[], resolve: Resolve): string | undefined {
  for (const key of keys) {
    for (const value of values(node, key)) {
      const name = nameOf(value, resolve, NAMED);
      if (name !== undefined) return name;
    }
  }
  return undefined;
}

function termsOf(node: Node, keys: readonly string[]): string[] | undefined {
  const found = keys
    .flatMap((key) => values(node, key))
    .flatMap((value) => (typeof value === "string" ? value.split(",") : [value]))
    .map((part) => textOf(part, 200) ?? "")
    .filter((text) => text !== "" && !/^[a-z][a-z\d+.-]*:/i.test(text));
  return found.length > 0 ? found : undefined;
}

function prices(node: Node, resolve: Resolve): { min: number; max: number; currency?: string } | undefined {
  const read = offers(node, resolve);
  const currency = read.offers.find((offer) => offer.currency !== undefined)?.currency;
  const amounts = read.offers.filter((offer) => offer.amount !== undefined && (offer.currency === undefined || offer.currency === currency)).map((offer) => offer.amount as number);
  if (read.low !== undefined) amounts.push(read.low);
  if (read.high !== undefined) amounts.push(read.high);
  if (amounts.length === 0) return undefined;
  return { min: Math.min(...amounts), max: Math.max(...amounts), ...(currency !== undefined && { currency }) };
}

const STATUS: Readonly<Record<string, string>> = { eventscheduled: "scheduled", eventcancelled: "cancelled", eventpostponed: "postponed", eventrescheduled: "rescheduled", eventmovedonline: "scheduled" };
const ATTENDANCE: Readonly<Record<string, string>> = { offlineeventattendancemode: "offline", onlineeventattendancemode: "online", mixedeventattendancemode: "mixed" };

function enumName(node: Node, key: string): string {
  const value = values(node, key).find((item) => typeof item === "string" || isNode(item));
  return (typeName(isNode(value) ? own(value, "@id") ?? own(value, "name") : value) ?? "").toLowerCase().replace(/[\s_-]/g, "");
}

function publicVenue(place: Node): boolean {
  const types = typesOf(place);
  if (types.some((name) => RESIDENCES.has(name))) return false;
  return types.some((name) => PUBLIC_VENUES.has(name) || (/^[A-Z]\w*Store$/.test(name) && name !== "OnlineStore")) || values(place, "url").length > 0 || values(place, "sameAs").length > 0;
}

function event(node: Node, resolve: Resolve): Record<string, unknown> {
  const statusName = enumName(node, "eventStatus");
  const modeName = enumName(node, "eventAttendanceMode");
  const locations = values(node, "location")
    .slice(0, 10)
    .map((value) => resolve(value))
    .filter(isNode);
  const virtual = locations.some((place) => typesOf(place).includes("VirtualLocation"));
  const venue = locations.find((place) => {
    const types = typesOf(place);
    return !types.includes("VirtualLocation") && !types.some((name) => NOT_ENTITY.has(name));
  });
  const home = venue !== undefined && (typesOf(venue).some((name) => RESIDENCES.has(name)) || typesOf(venue).includes("PostalAddress"));
  const address = venue === undefined ? undefined : typesOf(venue).includes("PostalAddress") ? venue : postalAddress(venue, resolve);
  const venueName = venue === undefined || home || !publicVenue(venue) ? undefined : first(venue, "name", ENTITY_LIMITS.name);
  const fee = prices(node, resolve);
  return {
    type: "event",
    start: parseEventTime(first(node, "startDate", 40)),
    end: parseEventTime(first(node, "endDate", 40)),
    venue: venueName !== undefined && !privateVenue(venueName) ? venueName : undefined,
    locality: isNode(address) ? areaText(own(address, "addressLocality"), resolve) : undefined,
    region: isNode(address) ? areaText(own(address, "addressRegion"), resolve) : undefined,
    country: isNode(address) ? areaText(own(address, "addressCountry"), resolve) : undefined,
    attendance: statusName === "eventmovedonline" ? "online" : (ATTENDANCE[modeName] ?? (virtual ? (venue === undefined ? "online" : "mixed") : undefined)),
    status: STATUS[statusName],
    organizer: firstName(node, ["organizer"], resolve),
    performers: values(node, "performer")
      .concat(values(node, "performers"))
      .map((value) => nameOf(value, resolve, NAMED))
      .filter((name) => name !== undefined),
    price: fee === undefined ? undefined : { min: fee.min, max: fee.max, currency: fee.currency },
    description: descriptionText(node, ENTITY_LIMITS.description),
  };
}

const DAYS: Readonly<Record<string, number>> = { monday: 1, mo: 1, mon: 1, tuesday: 2, tu: 2, tue: 2, wednesday: 3, we: 3, wed: 3, thursday: 4, th: 4, thu: 4, friday: 5, fr: 5, fri: 5, saturday: 6, sa: 6, sat: 6, sunday: 7, su: 7, sun: 7 };

function clockOf(value: unknown): string | undefined {
  const text = textOf(value, 20);
  const match = text === undefined ? null : /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text.trim());
  return match === null ? undefined : `${(match[1] as string).padStart(2, "0")}:${match[2] as string}`;
}

function dayList(text: string): number[] | undefined {
  const days: number[] = [];
  for (const part of text.split(",")) {
    const [from, to] = part.split("-").map((day) => DAYS[day.trim().toLowerCase()]);
    if (from === undefined || (part.includes("-") && to === undefined)) return undefined;
    for (let day = from; ; day = (day % 7) + 1) {
      days.push(day);
      if (to === undefined || day === to || days.length > 7) break;
    }
  }
  return days;
}

/**
 * A place's weekly opening hours. An entry with dates, as a holiday's, is no
 * part of the week. As Google's documentation for local businesses defines
 * them, `00:00` to `00:00` is closed that day, and `00:00` to `23:59` is open
 * all day. Returns `undefined` when any entry doesn't read, so a half-read
 * table never shows.
 */
function openingHours(node: Node, resolve: Resolve): OpeningHours[] | undefined {
  const entries: OpeningHours[] = [];
  const add = (day: number, opens: string | undefined, closes: string | undefined): boolean => {
    if (opens === undefined || closes === undefined) return false;
    if (opens === "00:00" && closes === "00:00") return true;
    const allDay = opens === "00:00" && (closes === "23:59" || closes === "24:00");
    entries.push({ day, opens, closes: allDay ? "24:00" : closes });
    return true;
  };
  const specs = values(node, "openingHoursSpecification");
  if (specs.length > 0) {
    for (const value of specs.slice(0, 50)) {
      const spec = resolve(value);
      if (!isNode(spec)) return undefined;
      if (own(spec, "validFrom") !== undefined || own(spec, "validThrough") !== undefined) continue;
      const names = values(spec, "dayOfWeek").map((day) => (typeName(isNode(day) ? own(day, "@id") : day) ?? "").toLowerCase());
      if (names.length > 0 && names.every((name) => name === "publicholidays")) continue;
      const days = names.map((name) => DAYS[name]);
      if (days.length === 0 || days.some((day) => day === undefined)) return undefined;
      for (const day of days) if (!add(day as number, clockOf(first(spec, "opens", 20)), clockOf(first(spec, "closes", 20)))) return undefined;
    }
  } else {
    const RULE = /^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/i;
    for (const value of values(node, "openingHours").slice(0, 50)) {
      const text = textOf(value, 1_000);
      if (text === undefined) return undefined;
      for (const rule of text.split(/\s*[;|]\s*|(?<=\d)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su)\b)/i).filter((part) => part !== "")) {
        const match = RULE.exec(rule.replace(/\s*,\s*/g, ","));
        const days = match === null ? undefined : dayList((match[1] as string).replace(/\s+/g, ""));
        if (match === null || days === undefined) return undefined;
        for (const day of days) if (!add(day, clockOf(match[2]), clockOf(match[3]))) return undefined;
      }
    }
  }
  return entries.length > 0 ? entries : undefined;
}

function place(node: Node, kind: string, resolve: Resolve): Record<string, unknown> {
  const home = typesOf(node).some((name) => RESIDENCES.has(name));
  const address = postalAddress(node, resolve);
  const range = first(node, "priceRange", 100);
  return {
    type: "place",
    kind,
    street: home ? undefined : isNode(address) ? first(address, "streetAddress", ENTITY_LIMITS.street) : textOf(address, ENTITY_LIMITS.street),
    locality: isNode(address) ? areaText(own(address, "addressLocality"), resolve) : undefined,
    region: isNode(address) ? areaText(own(address, "addressRegion"), resolve) : undefined,
    postalCode: home || !isNode(address) ? undefined : first(address, "postalCode", ENTITY_LIMITS.postalCode),
    country: isNode(address) ? areaText(own(address, "addressCountry"), resolve) : undefined,
    phone: home ? undefined : parsePhone(first(node, "telephone", 60)),
    hours: openingHours(node, resolve),
    cuisines: termsOf(node, ["servesCuisine"]),
    priceRange: range !== undefined && range.length <= ENTITY_LIMITS.priceRange ? range : undefined,
    rating: scaleRating(node, resolve),
  };
}

function categoryName(value: string | undefined): string | undefined {
  const name = typeName(value);
  if (name === undefined || name === "" || /[:/]/.test(name)) return undefined;
  const bare = name.replace(/Application$/, "");
  if (!/^[A-Z][A-Za-z]+$/.test(bare)) return name;
  const words = bare.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function contentRating(node: Node, resolve: Resolve): string | undefined {
  const value = resolve(values(node, "contentRating")[0]);
  if (isNode(value)) return first(value, "ratingValue", ENTITY_LIMITS.contentRating) ?? first(value, "name", ENTITY_LIMITS.contentRating);
  return textOf(value, ENTITY_LIMITS.contentRating);
}

function app(node: Node, kind: string, resolve: Resolve): Record<string, unknown> {
  const category = categoryName(first(node, "applicationCategory", 200));
  const developer = firstName(node, ["author", "creator", "developer"], resolve);
  const publisher = firstName(node, ["publisher"], resolve);
  const fee = prices(node, resolve);
  return {
    type: "app",
    kind: kind === "game" || /^games?$/i.test(category ?? "") ? "game" : "app",
    developer,
    publisher: publisher === developer ? undefined : publisher,
    platforms: termsOf(node, ["operatingSystem", "gamePlatform", "availableOnDevice"]),
    category,
    genres: termsOf(node, ["genre"]),
    price: fee?.min,
    currency: fee?.currency,
    rating: scaleRating(node, resolve),
    version: first(node, "softwareVersion", ENTITY_LIMITS.version),
    released: parseMediaDate(first(node, "datePublished", 60)),
    contentRating: contentRating(node, resolve),
    description: descriptionText(node, ENTITY_LIMITS.description),
  };
}

const EMPLOYMENT: Readonly<Record<string, string>> = { fulltime: "full-time", parttime: "part-time", contractor: "contract", contract: "contract", temporary: "contract", intern: "internship", internship: "internship" };
const UNIT: Readonly<Record<string, string>> = { hour: "hour", hourly: "hour", day: "day", daily: "day", week: "week", weekly: "week", month: "month", monthly: "month", year: "year", yearly: "year", annual: "year", annually: "year" };

function salary(node: Node, resolve: Resolve): Record<string, unknown> | undefined {
  const amount = (value: unknown) => {
    const text = textOf(value, 40);
    if (text === undefined) return undefined;
    const found = Number(text.replace(/,/g, ""));
    return Number.isFinite(found) && found > 0 ? found : undefined;
  };
  const base = resolve(values(node, "baseSalary")[0]);
  if (base === undefined) return undefined;
  if (!isNode(base)) {
    const value = amount(base);
    return value === undefined ? undefined : { min: value, max: value, currency: currencyCode(first(node, "salaryCurrency", 40)) };
  }
  const inner = resolve(own(base, "value"));
  const quantity = isNode(inner) ? inner : base;
  const exact = amount(isNode(inner) ? own(inner, "value") : inner);
  const min = amount(own(quantity, "minValue")) ?? exact;
  const max = amount(own(quantity, "maxValue")) ?? exact;
  const unit = (first(quantity, "unitText", 40) ?? first(base, "unitText", 40) ?? "").toLowerCase();
  return { min, max, currency: currencyCode(first(base, "currency", 40) ?? first(node, "salaryCurrency", 40)), unit: Object.hasOwn(UNIT, unit) ? UNIT[unit] : undefined };
}

/** A job's city, region, and country, never its street. "Remote" reads as no place, since `job` reads it as remote. */
function jobPlaces(node: Node, resolve: Resolve): Record<string, unknown>[] {
  return values(node, "jobLocation")
    .slice(0, ENTITY_LIMITS.locations * 4)
    .flatMap((value): Record<string, unknown>[] => {
      const target = resolve(value);
      if (typeof target === "string") return /\d/.test(target) ? [] : [{ locality: target }];
      if (!isNode(target) || typesOf(target).some((name) => NOT_ENTITY.has(name))) return [];
      const address = typesOf(target).includes("PostalAddress") ? target : postalAddress(target, resolve);
      if (typeof address === "string") return /\d/.test(address) ? [] : [{ locality: address }];
      if (!isNode(address)) return [];
      return [{ locality: areaText(own(address, "addressLocality"), resolve), region: areaText(own(address, "addressRegion"), resolve), country: areaText(own(address, "addressCountry"), resolve) }];
    });
}

function job(node: Node, resolve: Resolve): Record<string, unknown> {
  const places = jobPlaces(node, resolve);
  const remote = values(node, "jobLocationType").some((value) => typeof value === "string" && /telecommute/i.test(value)) || places.some((place) => remoteArea(place["locality"]));
  const employment = values(node, "employmentType")
    .flatMap((value) => (typeof value === "string" ? value.split(",") : []))
    .map((value) => EMPLOYMENT[(typeName(value) ?? "").toLowerCase().replace(/[\s_-]/g, "")])
    .filter((value) => value !== undefined);
  return {
    type: "job",
    organization: firstName(node, ["hiringOrganization"], resolve),
    locations: places.filter((place) => !remoteArea(place["locality"])),
    remote: remote || undefined,
    remoteAreas: remote ? values(node, "applicantLocationRequirements").map((value) => areaText(value, resolve)) : undefined,
    employment,
    salary: salary(node, resolve),
    posted: parsePaperDate(first(node, "datePosted", 40)),
    validThrough: parseEventTime(first(node, "validThrough", 40)),
    description: descriptionText(node, ENTITY_LIMITS.jobDescription),
  };
}

const READERS: Readonly<Record<EntityType, (node: Node, kind: string, resolve: Resolve) => Record<string, unknown>>> = {
  event: (node, _kind, resolve) => event(node, resolve),
  place,
  app,
  job: (node, _kind, resolve) => job(node, resolve),
};

function addressed(node: Node): boolean {
  const id = own(node, "@id");
  return own(node, "url") !== undefined || (typeof id === "string" && /^https?:/i.test(id));
}

function ownPages(node: Node): string[] {
  const id = own(node, "@id");
  const pages = values(node, "url").filter((value): value is string => typeof value === "string" && value.trim() !== "");
  return typeof id === "string" && /^https?:/i.test(id) && !id.includes("#") ? [...pages, id] : pages;
}

function rootPath(address: string): boolean {
  try {
    return new URL(address).pathname === "/";
  } catch {
    return false;
  }
}

/**
 * Whether a business node may be this page's place. A site's business node
 * names its home page, so a blog post or a contact page that carries it is no
 * place, whatever its `mainEntityOfPage` or the page's `mainEntity` says.
 */
function placeOnPage(node: Node, address: string | undefined): boolean {
  if (address === undefined) return false;
  const pages = ownPages(node);
  return pages.length > 0 ? pages.some((page) => covers(page, address)) : rootPath(address);
}

/** Whether an app node may be this page's app. A site's app node that names its home page makes no other page an app. */
function appOnPage(node: Node, address: string | undefined): boolean {
  const pages = values(node, "url").filter((value): value is string => typeof value === "string" && value.trim() !== "");
  return pages.length === 0 || (address !== undefined && pages.some((page) => covers(page, address)));
}

/**
 * Whether a place's name is the page's: the whole title, its first part, or a
 * main heading. A business's name is the site's name in every page's title, so
 * a later part never counts.
 */
export function placeTies(name: string, page: DataPage): boolean {
  const key = paperTitleKey(name);
  if (key === "") return false;
  const title = page.title ?? "";
  const keys = [title, title.split(TITLE_PARTS)[0] ?? "", ...(page.titles ?? []).filter((text) => text !== title)].map((text) => paperTitleKey(text));
  return keys.includes(key);
}

/** `bare` is set for a job posting that names no address and that the data doesn't declare as the page's. */
export interface PageEntity extends PageWork<EntityDetails> {
  bare?: true;
}

/**
 * The event, place, app, or job the data describes as the page's. An entity
 * the data declares counts first, then one that `og:type` or its own address
 * ties to the page, or a job posting without an address, as job boards write
 * them. Of several, it takes the main entity, else the only one whose address
 * covers the page. Its name must also be the page's.
 */
export function pageEntity(nodes: readonly Node[], isMain: (node: Node) => boolean, excluded: ReadonlySet<unknown>, mentions: EntityMentions, resolve: Resolve, page: DataPage): PageEntity | undefined {
  const address = page.address === undefined ? undefined : withoutFragment(page.address);
  const og = ogType(page, address);
  const named = (set: ReadonlySet<unknown>, node: Node) => {
    const id = own(node, "@id");
    return set.has(node) || (typeof id === "string" && set.has(id));
  };
  const candidates = nodes.slice(0, ENTITY_READ).flatMap((node) => {
    const found = entityKind(node);
    if (found === undefined || named(excluded, node) || named(mentions.about, node) || (named(mentions.parts, node) && !isMain(node))) return [];
    if ((found.type === "place" && !placeOnPage(node, address)) || (found.type === "app" && !appOnPage(node, address))) return [];
    const declared = isMain(node) || claimsPage(node, address);
    const weak = found.type === og || (address !== undefined && coversPage(node, address));
    const bare = !declared && !weak && found.type === "job" && !addressed(node);
    return declared || weak || bare ? [{ node, ...found, declared, bare }] : [];
  });
  const declared = candidates.filter((item) => item.declared);
  let chosen = declared.length > 0 ? declared : candidates;
  if (chosen.length > 1 && chosen.some(({ node }) => isMain(node))) chosen = chosen.filter(({ node }) => isMain(node));
  if (chosen.length > 1 && address !== undefined) chosen = chosen.filter(({ node }) => coversPage(node, address));
  const [pick] = chosen;
  if (chosen.length !== 1 || pick === undefined) return undefined;
  const name = (pick.type === "job" ? first(pick.node, "title", 300) : undefined) ?? first(pick.node, "name", 300) ?? first(pick.node, "headline", 300);
  if (name === undefined || !(pick.type === "place" && !pick.declared ? placeTies(name, page) : mediaTies(name, page))) return undefined;
  const details = prepareDetails(READERS[pick.type](pick.node, pick.kind, resolve), address);
  if (details === undefined || !isEntity(details)) return undefined;
  return { details, og: !pick.declared, ...(pick.bare && { bare: true as const }) };
}

function ogPlaceKind(type: string | undefined): PlaceKind {
  return type === "restaurant.restaurant" ? "restaurant" : "other";
}

function metaPlaceFields(meta: PageMeta): Record<string, unknown> {
  const contact = meta.contact ?? {};
  const rating = meta.priceRating === undefined ? undefined : /^[1-4]$/.exec(meta.priceRating.trim())?.[0];
  return {
    street: contact.street,
    locality: contact.locality,
    region: contact.region,
    postalCode: contact.postalCode,
    country: contact.country,
    phone: parsePhone(contact.phone),
    cuisines: meta.cuisine === undefined ? undefined : [meta.cuisine],
    priceRange: rating === undefined ? undefined : "$".repeat(Number(rating)),
  };
}

/**
 * A place from a page's Open Graph properties alone. Some sites write these
 * properties on every page, so only the site's root counts.
 */
export function metaEntity(meta: PageMeta, address: string | undefined, data: DataPage = {}): EntityDetails | undefined {
  const page = address === undefined ? undefined : withoutFragment(address);
  if (page === undefined || ogType({ ogType: meta.ogType, ogUrl: meta.url }, page) !== "place" || !rootPath(page)) return undefined;
  const name = meta.title ?? meta.siteName;
  if (name !== undefined && !placeTies(name, { ...(data.title !== undefined && { title: data.title }) })) return undefined;
  const fields = metaPlaceFields(meta);
  if (fields["street"] === undefined && fields["locality"] === undefined && fields["phone"] === undefined) return undefined;
  const found = prepareDetails({ type: "place", kind: ogPlaceKind(meta.ogType), ...fields }, address);
  return found !== undefined && isEntity(found) ? found : undefined;
}

export function withEntityMeta(entity: EntityDetails, meta: PageMeta, address: string | undefined): EntityDetails {
  const page = address === undefined ? undefined : withoutFragment(address);
  if (entity.type !== "place" || ogType({ ogType: meta.ogType, ogUrl: meta.url }, page) !== "place") return entity;
  const filled: Record<string, unknown> = { ...entity };
  for (const [key, value] of Object.entries(metaPlaceFields(meta))) filled[key] ??= value;
  const joined = prepareDetails(filled, address);
  return joined !== undefined && isEntity(joined) ? joined : entity;
}
