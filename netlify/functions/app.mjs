import { getStore } from "@netlify/blobs";
import { createHash, randomBytes } from "node:crypto";

export const config = { path: ["/api/tx", "/api/tx/*", "/bot", "/setup"] };

const env = (k) => process.env[k];
const db = () => getStore({ name: "hamyon", consistency: "strong" });
const secret = () => createHash("sha256").update("hook" + env("BOT_TOKEN")).digest("hex");
const tg = (method, body) =>
  fetch(`https://api.telegram.org/bot${env("BOT_TOKEN")}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => r.json());

const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const today = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10); // Toshkent
const KEYS = { keyboard: [["💰 Balans", "📅 Shu oy"], ["🧾 Oxirgilar", "↩️ Oxirgisini o‘chirish"]], resize_keyboard: true };

async function list(chat) {
  const { blobs } = await db().list({ prefix: `tx/${chat}/` });
  const all = await Promise.all(blobs.map((b) => db().get(b.key, { type: "json" })));
  return all.filter(Boolean).sort((a, b) => a.id - b.id);
}
async function add(chat, t) {
  const id = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  await db().setJSON(`tx/${chat}/${id}`, { ...t, id });
}
async function link(chat, origin) {
  let key = await db().get(`chat/${chat}`);
  if (!key) {
    key = randomBytes(24).toString("base64url");
    await db().set(`key/${key}`, String(chat));
    await db().set(`chat/${chat}`, key);
  }
  return `${origin}/#k=${key}`;
}

function parse(text) {
  text = text.replace(/(\d+(?:[.,]\d+)?)\s*(ming|million|mln)(?![a-z])/gi,
    (_, n, u) => Math.round(Number(n.replace(",", ".")) * (u.toLowerCase() === "ming" ? 1e3 : 1e6)));
  const NUM = "(\\d{1,3}(?:[ .,]\\d{3})+|\\d+)";
  let sign, digits, note, m = text.match(new RegExp(`^([+-]?)\\s*${NUM}(?:\\s+([\\s\\S]*))?$`));
  if (m) [, sign, digits, note] = m;
  else {
    m = text.match(new RegExp(`^([\\s\\S]*?\\D)\\s+([+-]?)\\s*${NUM}(?:\\s*so['‘’]?m)?$`, "i"));
    if (!m) return null;
    [, note, sign, digits] = m;
    note = note.trim().replace(/(?<=[\p{L}‘’']{3})ga$|(?<=k)ka$|(?<=q)qa$/u, "");
  }
  const amount = Number(digits.replace(/\D/g, ""));
  if (!(amount > 0 && amount <= 1e13)) return null;
  return { type: sign === "+" ? "income" : "expense", amount, note: (note || "").trim().slice(0, 100) };
}

async function answer(chat, text) {
  const sum = (a, type) => a.filter((t) => t.type === type).reduce((s, t) => s + t.amount, 0);
  if (text === "💰 Balans" || text === "📅 Shu oy") {
    let a = await list(chat);
    if (text === "📅 Shu oy") a = a.filter((t) => t.isoDate.startsWith(today().slice(0, 7)));
    const i = sum(a, "income"), e = sum(a, "expense");
    return `${text}\nKirim: ${fmt(i)}\nChiqim: ${fmt(e)}\nQoldiq: ${fmt(i - e)} so‘m`;
  }
  if (text === "🧾 Oxirgilar") {
    const a = (await list(chat)).slice(-10).reverse();
    return a.map((t) => `${t.isoDate.slice(8)}.${t.isoDate.slice(5, 7)}  ${t.type === "income" ? "+" : "-"}${fmt(t.amount)}  ${t.note || t.category}`).join("\n") || "Hali amaliyot yo‘q.";
  }
  if (text === "↩️ Oxirgisini o‘chirish") {
    const t = (await list(chat)).pop();
    if (!t) return "O‘chiradigan amaliyot yo‘q.";
    await db().delete(`tx/${chat}/${t.id}`);
    return `O‘chirildi: ${fmt(t.amount)} so‘m, ${t.note || t.category}`;
  }
  const p = parse(text);
  if (!p) return "Tushunmadim 🙂 Masalan:\ntaksiga 20000\n+500000 maosh";
  await add(chat, { ...p, category: "Boshqa", isoDate: today() });
  return `✅ ${p.type === "income" ? "Kirim" : "Chiqim"}\nSumma: ${fmt(p.amount)} so‘m\nIzoh: ${p.note || "—"}`;
}

export default async (req) => {
  const { pathname, origin } = new URL(req.url);
  if (pathname === "/setup") {
    const r = await tg("setWebhook", { url: `${origin}/bot`, secret_token: secret() });
    return new Response(r.ok ? "Bot ulandi ✅" : "Xato: " + r.description);
  }
  if (pathname === "/bot") {
    if (req.headers.get("x-telegram-bot-api-secret-token") !== secret()) return new Response("", { status: 403 });
    const msg = (await req.json()).message;
    if (msg?.chat?.type !== "private") return new Response("ok");
    const chat = msg.chat.id, text = (msg.text || "").trim();
    let reply_markup = KEYS, out;
    if (text.split(" ")[0] === "/start") {
      out = `Assalomu alaykum, ${msg.from.first_name}!\nPulHamyon — xarajatlaringizni 5 soniyada yozib boradigan hamyon.\n\n✍️ Shu chatga yozing: ovqatga 20000\n\nYoki pastdagi tugma bilan ilovani oching 👇`;
      reply_markup = { inline_keyboard: [[{ text: "📱 Ilovani ochish", web_app: { url: await link(chat, origin) } }]] };
    } else out = await answer(chat, text);
    await tg("sendMessage", { chat_id: chat, text: out, reply_markup });
    return new Response("ok");
  }
  // Sayt uchun API
  const key = req.headers.get("x-key") || "";
  const chat = /^[\w-]{20,}$/.test(key) ? await db().get(`key/${key}`) : null;
  if (!chat) return Response.json({}, { status: 403 });
  if (req.method === "GET") return Response.json(await list(chat));
  if (req.method === "DELETE") {
    const id = pathname.split("/")[3];
    if (/^\d+$/.test(id)) await db().delete(`tx/${chat}/${id}`);
    return Response.json({});
  }
  if (req.method === "POST") {
    const t = await req.json().catch(() => ({}));
    if (!(Number.isInteger(t.amount) && t.amount > 0 && t.amount <= 1e13 && ["income", "expense"].includes(t.type) && /^\d{4}-\d\d-\d\d$/.test(t.isoDate)))
      return Response.json({}, { status: 400 });
    await add(chat, { type: t.type, amount: t.amount, isoDate: t.isoDate,
      category: String(t.category).slice(0, 50), note: String(t.note || "").slice(0, 100) });
    return Response.json({});
  }
  return new Response("", { status: 405 });
};
