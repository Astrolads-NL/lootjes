// Lootjes-app — alle logica op de server, zodat niemand via de browser kan spieken.
import { getStore } from "@netlify/blobs";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const config = { path: "/api" };

// Wie mogen meedoen? Deelnemers kiezen hun naam uit deze lijst.
const DEELNEMERS = ["Jelle", "Dave", "Luuk", "Floor", "Joey", "Kylian", "Nick", "Jamie", "Paulina", "Zofia", "Sude", "Doa", "Thijs"];

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_CFG = {
  drawId: null, // wisselt bij elke trekking
  assignments: null, // { geverId: ontvangerId }
  giftNo: null, // { geverId: kadonummer }
  labels: {}, // { kadonummer: "omschrijving" }
  bonusGift: null, // kadonummer van het mooist ingepakte kado (+2 voor de inpakker)
  gamePhase: "off", // "off" | "round1" (door wie ingepakt?) | "round2" (voor wie?) | "closed" (raden dicht; uitslag alleen voor beheer)
};

const BONUS = 2; // bonuspunten voor het mooist ingepakte kado
const store = () => getStore({ name: "lootjes", consistency: "strong" });

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const cleanName = (s) => String(s || "").trim().replace(/\s+/g, " ").slice(0, 40);
const slugify = (s) =>
  cleanName(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
const allowedNames = () => [...DEELNEMERS].sort((a, b) => a.localeCompare(b, "nl"));
const hashPin = (pin, salt) => createHash("sha256").update(`${salt}:${pin}`).digest("hex");
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

async function loadConfig(s) {
  return { ...DEFAULT_CFG, ...((await s.get("config", { type: "json" })) || {}) };
}

async function loadPeople(s) {
  const { blobs } = await s.list({ prefix: "p/" });
  const people = await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })));
  return people.filter(Boolean).sort((a, b) => a.createdAt - b.createdAt);
}

async function login(s, name, pin) {
  const id = slugify(name);
  const p = id ? await s.get(`p/${id}`, { type: "json" }) : null;
  if (!p || hashPin(String(pin || ""), p.salt) !== p.pinHash) {
    throw new HttpError("Naam of code klopt niet.", 401);
  }
  return p;
}

function checkAdmin(code) {
  const real = process.env.ADMIN_CODE;
  if (!real) throw new HttpError("Er is nog geen ADMIN_CODE ingesteld op Netlify.", 500);
  const a = Buffer.from(String(code || ""));
  const b = Buffer.from(real);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError("Verkeerde beheerderscode.", 401);
}

const guessesOf = (p, cfg) => (cfg.drawId && p.guessDraw === cfg.drawId ? p.guesses || {} : {});
const giftCount = (cfg) => (cfg.giftNo ? Object.keys(cfg.giftNo).length : 0);

function scoreboard(people, cfg) {
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]));
  const key = {}; // kadonummer -> { from, to }
  for (const [from, num] of Object.entries(cfg.giftNo || {})) key[num] = { from, to: cfg.assignments[from] };

  const scores = people
    .map((p) => {
      const g = guessesOf(p, cfg);
      let fromPoints = 0;
      let toPoints = 0;
      for (const [num, a] of Object.entries(key)) {
        if (Number(num) === cfg.giftNo[p.id]) continue; // eigen kado telt niet
        if (g[num]?.from === a.from) fromPoints++;
        if (g[num]?.to === a.to) toPoints++;
      }
      const bonus = cfg.bonusGift && cfg.giftNo[p.id] === cfg.bonusGift ? BONUS : 0;
      return { name: p.name, points: fromPoints + toPoints + bonus, fromPoints, toPoints, bonus };
    })
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));

  const answers = Object.entries(key)
    .map(([num, a]) => ({
      num: Number(num),
      label: cfg.labels[num] || "",
      to: names[a.to] || "?",
      from: names[a.from] || "?",
    }))
    .sort((a, b) => a.num - b.num);

  const bonus = cfg.bonusGift && key[cfg.bonusGift]
    ? { num: cfg.bonusGift, label: cfg.labels[cfg.bonusGift] || "", from: names[key[cfg.bonusGift].from] || "?", points: BONUS }
    : null;
  return { scores, answers, bonus, max: Math.max(0, (Object.keys(key).length - 1) * 2) };
}

async function meView(s, me, cfg) {
  const out = { drawn: !!cfg.assignments, gamePhase: cfg.gamePhase, me: { id: me.id, name: me.name, wishlist: me.wishlist || "" } };
  if (!cfg.assignments) return out;

  const people = await loadPeople(s);
  out.revealed = me.revealedDraw === cfg.drawId;
  out.giftNo = cfg.giftNo[me.id];
  if (out.revealed) {
    const target = people.find((p) => p.id === cfg.assignments[me.id]);
    out.target = { name: target?.name || "?", wishlist: target?.wishlist || "" };
  }
  if (cfg.gamePhase !== "off") {
    out.gifts = Array.from({ length: giftCount(cfg) }, (_, i) => ({ num: i + 1, label: cfg.labels[i + 1] || "" }));
    out.players = people.map((p) => ({ id: p.id, name: p.name }));
    out.myGuesses = guessesOf(me, cfg);
  }
  return out;
}

async function userAction(s, b) {
  const cfg = await loadConfig(s);

  if (b.action === "status") {
    const people = await loadPeople(s);
    return { drawn: !!cfg.assignments, gamePhase: cfg.gamePhase, names: allowedNames(), registered: people.map((p) => p.name) };
  }

  if (b.action === "register") {
    if (cfg.assignments) throw new HttpError("Aanmelden is gesloten: de lootjes zijn al verdeeld.");
    const name = allowedNames().find((n) => slugify(n) === slugify(b.name));
    const id = slugify(name);
    const pin = String(b.pin || "");
    if (!name) throw new HttpError("Kies je naam uit de lijst.");
    if (pin.length < 4) throw new HttpError("Kies een code van minimaal 4 tekens.");
    const salt = randomBytes(8).toString("hex");
    const res = await s.setJSON(
      `p/${id}`,
      { id, name, salt, pinHash: hashPin(pin, salt), createdAt: Date.now(), wishlist: "" },
      { onlyIfNew: true }
    );
    if (!res.modified) throw new HttpError("Deze naam bestaat al. Ben jij het? Log dan in.");
    return { ok: true };
  }

  const me = await login(s, b.name, b.pin);

  switch (b.action) {
    case "me":
      return meView(s, me, cfg);

    case "reveal": {
      if (!cfg.assignments) throw new HttpError("De lootjes zijn nog niet verdeeld.");
      const next = { ...me, revealedDraw: cfg.drawId };
      await s.setJSON(`p/${me.id}`, next);
      return meView(s, next, cfg);
    }

    case "wishlist": {
      await s.setJSON(`p/${me.id}`, { ...me, wishlist: String(b.wishlist || "").slice(0, 3000) });
      return { ok: true };
    }

    case "guess": {
      // Ronde 1: alleen "door wie ingepakt". Ronde 2: alleen "voor wie"; ronde 1 ligt dan vast.
      const field = { round1: "from", round2: "to" }[cfg.gamePhase];
      if (!field) throw new HttpError("Er is nu geen ronde open.");
      const ids = new Set((await loadPeople(s)).map((p) => p.id));
      const n = giftCount(cfg);
      const old = guessesOf(me, cfg);
      const guesses = {};
      for (let k = 1; k <= n; k++) {
        if (k === cfg.giftNo[me.id]) continue;
        const pick = b.guesses?.[k]?.[field];
        const g = { ...old[k], [field]: ids.has(pick) ? pick : undefined };
        if (g.from || g.to) guesses[k] = g;
      }
      await s.setJSON(`p/${me.id}`, { ...me, guesses, guessDraw: cfg.drawId });
      return { ok: true };
    }

    default:
      throw new HttpError("Onbekende actie.");
  }
}

function adminView(people, cfg) {
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]));
  return {
    drawn: !!cfg.assignments,
    gamePhase: cfg.gamePhase,
    labels: cfg.labels,
    bonusGift: cfg.bonusGift,
    total: DEELNEMERS.length,
    missing: allowedNames().filter((n) => !people.some((p) => p.id === slugify(n))),
    people: people.map((p) => ({
      id: p.id,
      name: p.name,
      wishlist: p.wishlist || "",
      revealed: !!cfg.drawId && p.revealedDraw === cfg.drawId,
      target: cfg.assignments ? names[cfg.assignments[p.id]] || "?" : null,
      giftNo: cfg.giftNo?.[p.id] ?? null,
      guessedFrom: Object.values(guessesOf(p, cfg)).filter((g) => g.from).length,
      guessedTo: Object.values(guessesOf(p, cfg)).filter((g) => g.to).length,
    })),
    results: cfg.assignments ? scoreboard(people, cfg) : null,
  };
}

async function adminAction(s, b) {
  checkAdmin(b.code);
  let cfg = await loadConfig(s);
  const people = await loadPeople(s);
  const save = async (patch) => {
    cfg = { ...cfg, ...patch };
    await s.setJSON("config", cfg);
  };

  switch (b.action) {
    case "overview":
      break;

    case "draw": {
      if (cfg.gamePhase !== "off") throw new HttpError("Zet eerst het raadspel uit.");
      if (people.length < 3) throw new HttpError("Je hebt minimaal 3 deelnemers nodig.");
      // Eén grote kring: iedereen geeft aan de volgende. Nooit jezelf.
      const order = shuffle(people.map((p) => p.id));
      const nums = shuffle(order.map((_, i) => i + 1));
      const assignments = {};
      const giftNo = {};
      order.forEach((id, i) => {
        assignments[id] = order[(i + 1) % order.length];
        giftNo[id] = nums[i];
      });
      await save({ drawId: randomBytes(6).toString("hex"), assignments, giftNo, labels: {}, bonusGift: null });
      break;
    }

    case "undraw": {
      if (cfg.gamePhase !== "off") throw new HttpError("Zet eerst het raadspel uit.");
      await save({ drawId: null, assignments: null, giftNo: null, labels: {}, bonusGift: null });
      break;
    }

    case "setGame": {
      if (!["off", "round1", "round2", "closed"].includes(b.phase)) throw new HttpError("Onbekende fase.");
      if (b.phase !== "off" && !cfg.assignments) throw new HttpError("Verdeel eerst de lootjes.");
      await save({ gamePhase: b.phase });
      break;
    }

    case "label": {
      const num = Number(b.num);
      if (!Number.isInteger(num) || num < 1 || num > giftCount(cfg)) throw new HttpError("Onbekend kadonummer.");
      const labels = { ...cfg.labels };
      const text = String(b.label || "").trim().slice(0, 80);
      if (text) labels[num] = text;
      else delete labels[num];
      await save({ labels });
      break;
    }

    case "bonus": {
      const num = b.num == null || b.num === "" ? null : Number(b.num);
      if (num !== null && (!Number.isInteger(num) || num < 1 || num > giftCount(cfg))) throw new HttpError("Onbekend kadonummer.");
      await save({ bonusGift: num });
      break;
    }

    case "remove": {
      if (cfg.assignments) throw new HttpError("Kan niet meer na het verdelen. Heropen eerst het aanmelden.");
      await s.delete(`p/${slugify(b.id)}`);
      break;
    }

    case "resetPin": {
      const p = people.find((x) => x.id === b.id);
      if (!p) throw new HttpError("Deelnemer niet gevonden.");
      const pin = String(b.pin || "");
      if (pin.length < 4) throw new HttpError("De code moet minimaal 4 tekens zijn.");
      const salt = randomBytes(8).toString("hex");
      await s.setJSON(`p/${p.id}`, { ...p, salt, pinHash: hashPin(pin, salt) });
      break;
    }

    case "resetAll": {
      await Promise.all(people.map((p) => s.delete(`p/${p.id}`)));
      await s.delete("config");
      cfg = { ...DEFAULT_CFG };
      break;
    }

    default:
      throw new HttpError("Onbekende actie.");
  }

  return adminView(await loadPeople(s), cfg);
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Gebruik POST." }, 405);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Ongeldige aanvraag." }, 400);
  }
  try {
    return json(await (body.admin ? adminAction(store(), body) : userAction(store(), body)));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Er ging iets mis op de server." }, 500);
  }
};
