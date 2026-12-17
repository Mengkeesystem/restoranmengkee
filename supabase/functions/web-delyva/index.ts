// =====================================================================
// 明记官网 · 外送自动叫骑手（Delyva）—— Supabase Edge Function「web-delyva」
// ---------------------------------------------------------------------
// 放在明记 ERP 的 Supabase 项目（跟 ERP 的 send-order-push 分开）。⚠️ 绝不能放牛室的项目。
// 部署时要把「Verify JWT / Enforce JWT verification」关掉（Delyva 的 webhook 不会带登录凭证）；
// 店员操作由这里自己检查登录 + web_staff 白名单。
//
// Secrets（Edge Functions → Secrets，只有这里读得到，绝不放网页/仓库/聊天）：
//   WEB_DELYVA_API_KEY       Delyva 后台 Settings → API Integration 的 API key（必填）
//   WEB_DELYVA_CUSTOMER_ID   Delyva 的 Customer ID（必填，数字）
//   WEB_DELYVA_API_SECRET    Delyva 的 API secret（建议填：用来验证 webhook 签名）
//   WEB_DELYVA_COMPANY_CODE  追踪网址用，例如 my（正式）；测试账号看 Delyva 给的网址
//   WEB_DELYVA_SENDER_PHONE  分店还没填电话时，给骑手联络的电话
//   WEB_DELYVA_ITEM_TYPE     默认 FOOD
//   WEB_DELYVA_SERVICE       想固定用哪个骑手服务（服务代码或名字的一部分，例如 grab）；不填 = 照 WEB_DELYVA_SORT
//   WEB_DELYVA_EXT_ID / WEB_DELYVA_EXT_ID_<分店序号>   建单时带给 Delyva 的 extId（vendor id，自己定，例如 mengkee-okr；没设就不送）
//   WEB_DELYVA_ONLY          只用名字/代码含这些字的服务（| 分隔，不分大小写），默认只要即时骑手：instant|grab|lalamove|borzo|pandago|foodpanda|motor|bike|rider|on-demand|ondemand|express
//   WEB_DELYVA_EXCLUDE       排除这些（默认 same-day|… mpv；另外程序里固定不用名字含单词 car 的服务（汽车，只用摩托 Bike，2026-11-30 业主）|sameday|next-day|nextday|ndd|international|dhl|ecommerce|e-commerce|cargo|lorry|truck|van|4x4|economy|pickup point|drop）
//   WEB_DELYVA_SORT          fastest（默认）= 按 Delyva 报价的 duration（送达时间）最短；没有 duration（-1）的排后面，同样就照 Delyva 的顺序；cheapest = 最便宜
//   WEB_DELYVA_MAXFEE        运费超过这个数（RM）的服务不选（防 Delyva 偶尔回不合理的价钱），默认 100
//   WEB_DELYVA_BASE          默认 https://api.delyva.app/v1.0
//   WEB_DELYVA_PICKUP_MIN    下单后几分钟让骑手来取，默认 15
//
// 店员（admin.html，带登录）：POST {action:"dispatch"|"cancel"|"setup_webhook"|"status", id?}
// web-hitpay（同一个项目，带 service role）：HitPay 付款成功后自动 dispatch；算运费时重新 quote（不算客人的限次）
// 客人（官网购物车，不用登录）：POST {action:"quote", idx, lat, lng, address, unit, items} → Delyva 运费报价
//   （只回传运费和服务名；有输入检查、限次、10 分钟快取；选服务的规则跟叫骑手一样，所以报价 = 之后叫车的价钱）
// Delyva webhook：POST（header X-Delyvax-Hmac-Sha256 / X-Delyvax-Event）
// API 格式照 Delyva 官方 WooCommerce 插件（github.com/delyva/wp-delyvax）。
// =====================================================================

const VERSION = "2026-12-17b";   // 改程序就改这个，员工后台会显示，方便确认部署的是哪一版
const env = (k: string, d = "") => (Deno.env.get(k) ?? d).trim();
const SB_URL = env("SUPABASE_URL");
const SRK = env("SUPABASE_SERVICE_ROLE_KEY");
const ANON = env("SUPABASE_ANON_KEY");
const DKEY = env("WEB_DELYVA_API_KEY");
const DCUST = env("WEB_DELYVA_CUSTOMER_ID");
const DSECRET = env("WEB_DELYVA_API_SECRET");
const DBASE = env("WEB_DELYVA_BASE", "https://api.delyva.app/v1.0").replace(/\/$/, "");
const DCODE = env("WEB_DELYVA_COMPANY_CODE", "my");
const ITEM_TYPE = env("WEB_DELYVA_ITEM_TYPE", "FOOD");
const SENDER_PHONE = env("WEB_DELYVA_SENDER_PHONE");
const PREF_SERVICE = env("WEB_DELYVA_SERVICE").toLowerCase();
const SORT = env("WEB_DELYVA_SORT", "fastest").toLowerCase();
const MAXFEE = Number(env("WEB_DELYVA_MAXFEE", "100")) || 100;
const words = (v: string) => v.toLowerCase().split("|").map((x) => x.trim()).filter(Boolean);
const ONLY = words(env("WEB_DELYVA_ONLY", "instant|grab|lalamove|borzo|pandago|foodpanda|motor|bike|rider|on-demand|ondemand"));
const EXCLUDE = words(env("WEB_DELYVA_EXCLUDE", "same-day|sameday|next-day|nextday|ndd|international|dhl|ecommerce|e-commerce|cargo|lorry|truck|van|4x4|economy|pickup point|drop|mpv|j&t|jnt|skynet|gdex|citylink|city-link|poslaju|pos laju|ninja|flash|kerry|best express|aramex"));
// 同样快（或都不知道送达时间）时，优先选这些（2026-11-28 业主：首选最快的，例如 GrabExpress）：按顺序，名字含这个词的排前面
const PREFER = words(env("WEB_DELYVA_PREFER", "grab|lalamove"));
const preferRank = (x: any) => { const l = svcLabel(x); const i = PREFER.findIndex((w) => l.includes(w)); return i < 0 ? PREFER.length : i; };
const PICKUP_MIN = Math.max(0, Math.min(120, Number(env("WEB_DELYVA_PICKUP_MIN", "15")) || 15));
/* 建单时带给 Delyva 的 extId（Delyva 文件：Create Order 的 "extId"，卖家自己定的 vendor id，例如 mengkee-okr）。
   默认不送；设了 Secret 才送：WEB_DELYVA_EXT_ID_<分店序号>（只给这间分店）优先，没有再用 WEB_DELYVA_EXT_ID（全部分店共用）。
   只收字母数字 . _ -（最多 64 字），其他字一律去掉。Delyva 如果因为这个栏位拒绝建单，会自动去掉 extId 重试一次（不会让客人的单叫不到车）。 */
const extIdFor = (idx: unknown) => env(`WEB_DELYVA_EXT_ID_${Number(idx)}`, env("WEB_DELYVA_EXT_ID")).replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64);
const FN_URL = `${SB_URL}/functions/v1/web-delyva`;
const ORIGINS = ["https://mengkeesystem.github.io", "https://restoranmengkee.com.my", "https://www.restoranmengkee.com.my"];

const cors = (req: Request) => {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) || /^http:\/\/localhost(:\d+)?$/.test(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
};
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

// ---------- 数据库（service role，只在服务器上） ----------
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers || {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const getOrder = async (id: number) => (await db(`web_orders?id=eq.${id}&select=*`))[0] || null;
async function patchOrder(id: number, patch: Record<string, unknown>) {
  const body = { ...patch, courier_updated_at: new Date().toISOString() };
  try { return await db(`web_orders?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(body) }); }
  catch (e) {   // 还没跑新版 delivery.sql（没有这些新栏）时，去掉新栏再存一次，不影响叫车/状态
    const msg = String((e as Error).message), b = body as Record<string, unknown>;
    const drop = ["courier_track_url", "completed_at", "completed_by"].filter((k) => k in b && msg.includes(k));
    if (!drop.length) throw e;
    for (const k of ["courier_track_url", "completed_at", "completed_by"]) delete b[k];
    return db(`web_orders?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
  }
}
/* 客人追踪骑手的网址（Delyva 公开追踪页） */
const trackUrl = (no: unknown) => no ? `https://${DCODE}.delyva.app/customer/strack?trackingNo=${encodeURIComponent(String(no))}` : null;

// ---------- 店员登录检查 ----------
const isInternal = (req: Request) => !!SRK && sameKey(req.headers.get("authorization") || "", `Bearer ${SRK}`);   // web-hitpay 用 service role 呼叫（付款成功自动叫骑手、重新报价）
const sameKey = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
// 店员身份 + 角色（2026-10-31：分店经理只能处理自己分店的单；还没跑 staff.sql 时全部当 admin）
type Staff = { email: string; admin: boolean; outlets: number[] };
async function staffInfo(req: Request): Promise<Staff | null> {
  if (isInternal(req)) return { email: "HitPay（系统自动）", admin: true, outlets: [] };
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+ey/.test(auth)) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: ANON || SRK, Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json();
  const email = String(u?.email || "").toLowerCase();
  if (!email) return null;
  let rows: any[];
  try { rows = await db(`web_staff?select=email,role,outlets`); }
  catch { rows = (await db(`web_staff?select=email`)).map((x: any) => ({ ...x, role: "admin" })); }
  const s = rows.find((x) => String(x.email).toLowerCase() === email);
  if (!s) return null;
  return { email, admin: s.role !== "manager", outlets: Array.isArray(s.outlets) ? s.outlets.map(Number) : [] };
}
async function canTouch(st: Staff, id: number) {
  if (st.admin) return true;
  const o = await getOrder(id);
  return !!o && Number.isInteger(o.outlet_idx) && st.outlets.includes(o.outlet_idx);
}

// ---------- Delyva ----------
async function dv(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, tries = 1): Promise<any> {
  let r: Response;
  try {
    r = await fetch(DBASE + path, {
      method,
      headers: { "content-type": "application/json", "X-Delyvax-Access-Token": DKEY, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {   // 网络问题：再试一次
    if (tries > 1) { await new Promise((ok) => setTimeout(ok, 800)); return dv(method, path, body, extra, tries - 1); }
    throw new Error("Delyva 连不上");
  }
  if (r.status >= 500 && tries > 1) { await new Promise((ok) => setTimeout(ok, 800)); return dv(method, path, body, extra, tries - 1); }
  return dvParse(r);
}
async function dvParse(r: Response) {
  let j: any = null;
  try { j = await r.json(); } catch { /* 非 JSON */ }
  if (!r.ok) throw new Error(`Delyva ${r.status}: ${j?.error?.message || j?.message || "error"}`);   // 不带 key
  return j;
}

const STATE: Record<string, string> = { "Kuala Lumpur": "KUL", "Selangor": "SGR", "Negeri Sembilan": "NSN", "Putrajaya": "PJY" };
function stateFromPostcode(pc: string) {
  const n = Number(pc);
  if (n >= 50000 && n <= 60000) return "KUL";
  if (n >= 62000 && n <= 62988) return "PJY";
  if (n >= 70000 && n <= 73509) return "NSN";
  if ((n >= 40000 && n <= 48300) || (n >= 63000 && n <= 68100)) return "SGR";
  return "";
}
const postcodeOf = (s: string) => (String(s).match(/\b\d{5}\b/) || [""])[0];
const cityOf = (s: string, pc: string) => (pc ? (String(s).split(pc)[1] || "").split(",")[0].trim() : "");
const phoneMY = (p: string) => { let d = String(p || "").replace(/\D/g, ""); if (d.startsWith("0")) d = "6" + d; return d; };
function klTime(min: number) {   // "YYYY-MM-DD HH:mm:ss"，马来西亚时间
  const d = new Date(Date.now() + min * 60000 + 8 * 3600000);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

// ---------- 报价 + 选服务（客人看运费和店员叫骑手共用，两边价钱才会一样） ----------
const weightOf = (items: number) => Math.min(20, Math.max(1, Math.round(Math.max(1, items) * 0.6 * 10) / 10));
const svcCode = (s: any) => s?.service?.serviceCompany?.companyCode || s?.service?.code || s?.serviceCode || s?.code;
const svcPrice = (s: any) => Number(s?.price?.amount ?? s?.price ?? 1e9);
const svcDur = (s: any) => { const d = Number(s?.duration ?? s?.service?.duration); return isFinite(d) && d > 0 ? d : Infinity; };   // Delyva 送达时间，-1 = 不知道
const svcKm = (s: any) => Number(s?.distance?.value);
const svcName = (s: any) => String(s?.service?.name || s?.name || (s ? svcCode(s) : "") || "").slice(0, 80);
// 熟食只用即时骑手（2026-10-28 业主：Delyva 报价会混当天送/国际/DHL 包裹快递）：名字/代码要含 ONLY 的字、不能含 EXCLUDE 的字
const svcLabel = (x: any) => [svcName(x), svcCode(x), x?.service?.code, x?.service?.serviceCompany?.name, x?.service?.type, x?.service?.serviceType, x?.type].filter(Boolean).join(" ").toLowerCase();
const instant = (x: any) => { const l = svcLabel(x); return (!ONLY.length || ONLY.some((w) => l.includes(w))) && !EXCLUDE.some((w) => l.includes(w)) && !/\bcar\b/.test(l); };   // 汽车（Car）不用，只用摩托 Bike（2026-11-30 业主）
async function quoteFor(out: any, d: any, weight: number) {
  const dpc = postcodeOf(d.address), dState = stateFromPostcode(dpc), oState = STATE[out.state] || stateFromPostcode(out.postcode);
  const qExt = extIdFor(out.idx);   // vendor id（Pandago 要用，2026-12-17）：报价也带上；Delyva 拒绝就去掉重问
  const quote1 = (itemType: string, withExt: boolean) => dv("POST", "/service/instantQuote/", {
    customerId: Number(DCUST),
    ...(withExt && qExt ? { extId: qExt } : {}),
    origin: { address1: out.address, address2: "", city: out.city || "", state: oState, postcode: out.postcode || "", country: "MY", coord: { lat: out.lat, lon: out.lng } },
    destination: { address1: d.address, address2: d.unit || "", city: cityOf(d.address, dpc), state: dState, postcode: dpc, country: "MY", coord: { lat: d.lat, lon: d.lng } },
    weight: { value: weight, unit: "kg" },
    itemType,
  }, {}, 2);   // 报价失败（网络/5xx）再试一次
  const quote = async (itemType: string) => {
    if (!qExt) return quote1(itemType, false);
    try { return await quote1(itemType, true); }
    catch (e) { console.log(`quote 带 extId 失败，去掉重问：${String((e as any)?.message || e).slice(0, 120)}`); return quote1(itemType, false); }
  };
  const listOf = (q: any): any[] => {
    const c = q?.data?.services ?? q?.services ?? q?.data?.quotes ?? q?.data;
    const kept = Array.isArray(c) ? c.filter((s) => s && (s.service || s.code || s.serviceCode)) : [];
    // 排查 Pandago（2026-12-17）：Delyva 原始回传有几个、被我们格式检查丢掉了几个（只印名字/字段名，不印内容）
    console.log(`quote 原始回传 ${Array.isArray(c) ? c.length : "非数组:" + Object.keys(q?.data ?? q ?? {}).join(",")} 个，保留 ${kept.length} 个${Array.isArray(c) && c.length !== kept.length ? `；丢掉的字段：${c.filter((x: any) => !kept.includes(x)).map((x: any) => Object.keys(x || {}).join("/")).join(" | ").slice(0, 200)}` : ""}；全部名字：${Array.isArray(c) ? c.map((x: any) => String(x?.service?.name || x?.name || x?.code || "?").slice(0, 40)).join(", ") : "-"}`);
    return kept;
  };
  let itemType = ITEM_TYPE, q: any = await quote(itemType), services = listOf(q);
  const quoteRaw = JSON.stringify(q ?? null).slice(0, 160);
  if (!services.some((x) => instant(x) && svcPrice(x) >= 0 && svcPrice(x) <= MAXFEE) && itemType !== "PARCEL") { itemType = "PARCEL"; q = await quote(itemType); services = listOf(q); }   // FOOD 没有即时骑手就改问 PARCEL
  // 选服务：WEB_DELYVA_SERVICE 指定的 → 否则 fastest（默认）= Delyva 排第一的（账号 Sort Services 设 Fastest）；cheapest = 最便宜
  const priced = services.filter((s) => svcPrice(s) >= 0 && svcPrice(s) <= MAXFEE && instant(s));   // 价钱不合理（> MAXFEE，例如测试账号的 25000）不选
  if (services[0]) console.log(`quote raw: ${JSON.stringify(services[0]).slice(0, 700)}`);   // 看 Delyva 给了哪些字段（有没有送达时间可以排最快）
  const pick = priced.length ? ((PREF_SERVICE && priced.find((s) => [svcCode(s), s?.service?.code, s?.service?.name, s?.name].some((v) => String(v || "").toLowerCase().includes(PREF_SERVICE))))
    || (SORT === "cheapest" ? priced.slice().sort((a, b) => svcPrice(a) - svcPrice(b))[0]
      : priced.map((x, i) => ({ x, i })).sort((a, b) => (svcDur(a.x) - svcDur(b.x)) || (preferRank(a.x) - preferRank(b.x)) || (a.i - b.i))[0].x)) : null;   // 最快：duration 最短，一样（或都不知道）就照 Delyva 顺序
  const show = (x: any) => `${svcName(x)}=RM${svcPrice(x)}/${svcDur(x) === Infinity ? "?" : svcDur(x)}${isFinite(svcKm(x)) ? `/${svcKm(x)}km` : ""}`;   // 名字=价钱/送达时间/路程
  console.log(`quote ${itemType} ${weight}kg ⇒ 选中 ${pick ? show(pick) : "-（没有即时骑手服务）"} ｜ 即时: ${priced.map(show).join(", ") || "无"} ｜ 全部: ${services.map(show).join(", ") || "无服务"}`);
  return { pick, itemType, quoteRaw, dpc, dState, oState };
}

// 客人报价：不用登录，所以要挡乱用——输入检查、每个 IP 10 分钟最多 40 次、全部 10 分钟最多 1500 次、同一位置 10 分钟内用快取
const AREA = { n: 3.45, s: 2.45, e: 102.15, w: 101.25 };   // 跟 config.js delivery.area 一样（雪隆 + 芙蓉）
const qHits = new Map<string, number[]>(), qAll: number[] = [], qCache = new Map<string, { at: number; body: unknown }>();
function qLimited(ip: string) {
  const now = Date.now(), win = 10 * 60000;
  while (qAll.length && now - qAll[0] > win) qAll.shift();
  const h = (qHits.get(ip) || []).filter((t) => now - t < win);
  if (h.length >= 40 || qAll.length >= 1500) return true;
  h.push(now); qHits.set(ip, h); qAll.push(now);
  if (qHits.size > 5000) qHits.clear();
  return false;
}
async function publicQuote(req: Request, b: any) {
  if (!DKEY || !DCUST) return { ok: false, error: "not configured" };
  const idx = Number(b.idx), lat = Number(b.lat), lng = Number(b.lng), items = Math.round(Number(b.items));
  const address = String(b.address ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 300), unit = String(b.unit ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80);
  if (!Number.isInteger(idx) || idx < 0 || idx > 50 || !isFinite(lat) || !isFinite(lng) || lat > AREA.n || lat < AREA.s || lng > AREA.e || lng < AREA.w
    || !Number.isInteger(items) || items < 1 || items > 99 || address.length < 5) return { ok: false, error: "bad input" };
  const weight = weightOf(items), key = `${idx}|${lat.toFixed(4)}|${lng.toFixed(4)}|${weight}|${postcodeOf(address)}`;
  const c = qCache.get(key);
  if (c && Date.now() - c.at < 10 * 60000) return c.body;
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "?";
  if (!isInternal(req) && qLimited(ip)) return { ok: false, error: "too many" };
  const out = (await db(`web_outlets?idx=eq.${idx}&select=*`))[0];
  if (!out || !out.delivery) return { ok: false, error: "outlet" };
  const { pick } = await quoteFor(out, { lat, lng, address, unit }, weight);
  const body = pick && svcPrice(pick) < 1e8
    ? { ok: true, fee: Math.round(svcPrice(pick) * 100) / 100, service: svcName(pick), weight }
    : { ok: false, error: "no service" };
  if (qCache.size > 2000) qCache.clear();
  qCache.set(key, { at: Date.now() - ((body as any).ok ? 0 : 9 * 60000), body });   // 报到价快取 10 分钟；报不到只记 1 分钟（客人按重新报价可以很快再问）
  return body;
}

async function dispatch(id: number, by: string) {
  if (!DKEY || !DCUST) throw new Error("还没设定 WEB_DELYVA_API_KEY / WEB_DELYVA_CUSTOMER_ID");
  const o = await getOrder(id);
  if (!o) throw new Error("找不到订单");
  if (o.order_type !== "delivery") throw new Error("这不是外送单");
  if (o.status !== "paid") throw new Error("要先按「已收款」才能叫骑手");
  if (!o.dest || o.outlet_idx === null) throw new Error("这张单没有送餐地址/出餐分店资料（旧订单），请手动叫车");
  if (o.courier_order_id && o.courier_status !== 900) return { already: true, order: o };   // 已叫过且没取消
  const out = (await db(`web_outlets?idx=eq.${o.outlet_idx}&select=*`))[0];
  if (!out) throw new Error("找不到出餐分店资料（web_outlets）");

  const d = o.dest, items = Math.max(1, Number(d.items) || 1), weight = weightOf(items);
  const senderPhone = phoneMY(out.phone || SENDER_PHONE);
  if (!senderPhone) throw new Error("还没设定分店电话（web_outlets.phone 或 WEB_DELYVA_SENDER_PHONE）");

  // 1) 报价，选服务（跟客人在购物车看到的报价同一套）。FOOD 没有服务就改 PARCEL 再问；没有即时骑手服务就不叫车
  const { pick, itemType, quoteRaw, dpc, dState, oState } = await quoteFor(out, d, weight);
  const code = svcCode;
  if (!pick) throw new Error(`Delyva 没有即时骑手服务可用（不会改叫包裹快递），请稍后按「叫骑手」重试或自己叫车：${quoteRaw}`);

  // 2) 建单（isDraft:false = 直接下单叫骑手）
  const loc = (addr: string, unit: string, city: string, state: string, pc: string, lat: number, lng: number) =>
    ({ address: addr, address2: unit, city, state, country: "MY", postcode: pc, coordinates: { lat: String(lat), lon: String(lng) } });   // Delyva 要求坐标是文字（2026-10-27 实测 400）
  const extId = extIdFor(o.outlet_idx);
  const createBody: Record<string, unknown> = {
    customerId: Number(DCUST),
    ...(extId ? { extId } : {}),
    orderNumber: o.ref,
    sender: { contactName: `Restoran Meng Kee ${out.name_en || out.name}`, contactEmail: "", contactNumber: senderPhone,
      location: loc(out.address, "", out.city || "", oState, out.postcode || "", out.lat, out.lng) },
    receiver: { contactName: o.customer_name || "Customer", contactEmail: "", contactNumber: phoneMY(o.customer_phone),
      location: loc(d.address, d.unit || "", cityOf(d.address, dpc), dState, dpc, d.lat, d.lng) },
    parcel: { weight: { unit: "kg", parcelWeight: weight }, quantity: 1, orderRemarks: `${o.ref}${d.unit ? " · " + d.unit : ""}${d.note ? " · " + d.note : ""}`.slice(0, 250) },
    inventory: [{ name: `Meng Kee food order ${o.ref}`, value: { amount: Number(o.amount), currency: "MYR" }, weight: { value: weight, unit: "kg" }, quantity: 1, description: `Cooked food · ${items} item(s)` }],
    deliveryService: { ...(pick ? { serviceType: code(pick) } : {}), pickupDateTime: klTime(PICKUP_MIN), codAmount: 0, insuranceAmount: 0, itemType },
    source: "mengkee-website",
    isDraft: false,
  };
  const idem = { "idempotency-key": `mk-${o.ref}-${o.courier_status === 900 ? Date.now() : "1"}` };
  let res: any;
  try { res = await dv("POST", "/order/ms2781/create", createBody, idem); }
  catch (e) {
    if (extId && /ext|vendor|unknown|additional|not allowed|invalid/i.test(String((e as Error).message))) {   // 可能是 extId 这个栏位被拒：去掉再叫一次
      console.warn(`dispatch ${o.ref}: Delyva 不接受 extId（${String((e as Error).message).slice(0, 120)}），改成不带 extId 重试`);
      delete createBody.extId;
      res = await dv("POST", "/order/ms2781/create", createBody, idem);
    } else throw e;
  }
  const ds = res?.deliveryService || res?.data?.deliveryService || res?.data || {};
  const orderId = ds.orderId || ds.id;
  if (!orderId) throw new Error(`Delyva 没有回传订单号${pick ? "" : "（报价也没有服务：" + quoteRaw + "）"}：${JSON.stringify(res ?? null).slice(0, 160)}`);
  const fee = Number(ds?.deliveryCost?.amount ?? pick?.price?.amount ?? 0) || null;
  const [saved] = await patchOrder(id, {
    courier: "delyva", courier_order_id: String(orderId), courier_tracking: ds.trackingNumber || ds.consignmentNo || null,
    courier_track_url: trackUrl(ds.trackingNumber || ds.consignmentNo),
    courier_service: pick ? svcName(pick) : "Delyva 自动选择", courier_fee: fee, courier_status: 100,
    courier_rider: null, courier_error: null,
  });
  console.log(`dispatch ${o.ref} by ${by} → ${orderId}`);
  return { order: saved };
}

async function cancel(id: number, by: string) {
  const o = await getOrder(id);
  if (!o?.courier_order_id) throw new Error("这张单还没叫骑手");
  await dv("POST", "/order/ms2781/cancel", { orderId: o.courier_order_id });
  const [saved] = await patchOrder(id, { courier_status: 900, courier_error: `已由 ${by} 取消` });
  return { order: saved };
}

async function setupWebhook() {
  const list: any[] = (await dv("GET", "/webhook"))?.data || [];
  const need = ["order_tracking.change", "order.created"].filter((ev) => !list.some((w) => w.url === FN_URL && w.event === ev));
  for (const ev of need) await dv("POST", "/webhook/", { event: ev, url: FN_URL });
  return { url: FN_URL, added: need, existing: list.filter((w) => w.url === FN_URL).map((w) => w.event) };
}

// ---------- webhook ----------
async function hmacOk(raw: string, sig: string) {
  if (!DSECRET || !sig) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(DSECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(raw)));
  const want = btoa(String.fromCharCode(...mac));
  if (want.length !== sig.length) return false;
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}
async function webhook(req: Request, raw: string) {
  let data: any; try { data = JSON.parse(raw); } catch { return json(req, { error: "bad json" }, 400); }
  if (DSECRET) {
    if (!(await hmacOk(raw, req.headers.get("x-delyvax-hmac-sha256") || ""))) { console.log("webhook bad signature（API Secret 不对，或 Delyva 的签名方式跟预期不同）"); return json(req, { error: "bad signature" }, 401); }
  } else if (DCODE.toLowerCase() !== "trydx") {
    // 正式账号一定要有 API Secret 验签：customerId 不是秘密，只核对它别人可以伪造「已送达」或塞假骑手电话给客人
    return json(req, { error: "webhook secret not set" }, 401);
  } else if (!DCUST || Number(data?.customerId) !== Number(DCUST)) {
    return json(req, { error: "customer mismatch" }, 401);      // 只限测试账号 trydx：没 secret 时核对 customerId
  }
  return json(req, await applyStatus(data));
}
/* 手机通知（2026-11-02）：请 web-push 发给员工。失败只写 Logs（web-push 还没部署也没关系） */
async function notifyStaff(id: number, text: string, kind: "alert" | "rider" = "alert") {
  try {
    const r = await fetch(`${SB_URL}/functions/v1/web-push`, { method: "POST", headers: { "Content-Type": "application/json", apikey: SRK, Authorization: `Bearer ${SRK}` },
      body: JSON.stringify({ action: "notify", kind, id, text }), signal: AbortSignal.timeout(7000) });
    if (!r.ok) console.log(`notify ${id} failed ${r.status}`);
  } catch (e) { console.log(`notify ${id} error ${(e as Error).message}`); }
}
/* 骑手预计几点到店取餐（2026-11-23 业主：让店里知道还有多久、好提早准备）。
   ⚠️ Delyva 的通知里有没有这个资料、叫什么名字，我们**还没确认**（trydx 看不到真实骑手）：这里试几个常见的栏位名，
   数字 ≤ 300 当「几分钟后」、更大的当时间戳、文字当日期；都没有就不显示（只显示「接单多久了」）。
   每次状态通知都会在 Logs 印出 Delyva 这次传来的栏位名（只印名字，不印内容），方便确认。 */
function etaFrom(d: any): string | null {
  const c = [d?.eta, d?.etaPickup, d?.pickupEta, d?.estimatedPickupTime, d?.estimatedPickup, d?.estimatedArrival, d?.personnel?.eta, d?.deliveryService?.eta, d?.deliveryService?.estimatedPickupTime];
  for (const v of c) {
    let t = NaN;
    if (typeof v === "number" && isFinite(v) && v > 0) t = v <= 300 ? Date.now() + v * 60000 : v > 1e12 ? v : v > 1e9 ? v * 1000 : NaN;
    else if (typeof v === "string" && v.trim()) { const n = Number(v); t = isFinite(n) && n > 0 && n <= 300 ? Date.now() + n * 60000 : Date.parse(v); }
    if (isFinite(t) && t > Date.now() - 60000 && t < Date.now() + 6 * 3600e3) return new Date(t).toISOString();
  }
  return null;
}
const cut = (v: unknown, n: number) => (v === null || v === undefined || v === "") ? null : String(v).slice(0, n);
/* 把一笔 Delyva 状态写进订单（真的 webhook 和测试模拟共用同一段） */
async function applyStatus(data: any) {
  const delyvaId = String(data?.orderId ?? data?.id ?? "");
  const code = Number(data?.statusCode);
  if (!delyvaId || !Number.isInteger(code) || code < 0 || code > 2000) return { ok: true, ignored: true };
  const rows = await db(`web_orders?courier_order_id=eq.${encodeURIComponent(delyvaId)}&select=*`);
  if (!rows.length) return { ok: true, unknown: true };    // 不是网站叫的单
  const p = data?.personnel;
  console.log(`tracking ${delyvaId} ${code} 栏位：${Object.keys(data || {}).join(",")} ｜ 骑手栏位：${p && typeof p === "object" ? Object.keys(p).join(",") : "-"}`);
  const prev = (rows[0].courier_rider && typeof rows[0].courier_rider === "object") ? rows[0].courier_rider : {};
  const firstAccept = (code === 200 || code === 400) && !prev.accepted_at && rows[0].order_type === "delivery";
  const eta = (code === 200 || code === 400) ? etaFrom(data) : null;
  const rider = { ...prev, ...(p ? { name: cut(p.name, 60), phone: cut(String(p.phone ?? p.contactNumber ?? "").replace(/[^\d+]/g, ""), 20), plate: cut(p.vehicleNo ?? p.plateNo ?? p.vehicle?.plateNo, 20) } : {}),
    ...(firstAccept ? { accepted_at: new Date().toISOString() } : {}), ...(eta ? { eta_at: eta } : {}) };
  if ([475, 650, 900].includes(code) && rows[0].courier_status !== code && rows[0].courier_status !== 900)   // 骑手取餐失败 / 送达失败 / 取消 → 手机通知员工（员工自己在后台取消的已经是 900，不再吵）
    await notifyStaff(rows[0].id, code === 900 ? "骑手单被取消了，请重新叫骑手" : code === 475 ? "骑手取餐失败，请联络骑手或重新叫骑手" : "骑手送达失败，请联络客人和骑手");
  await patchOrder(rows[0].id, {
    courier_status: code,
    ...(data?.consignmentNo ? { courier_tracking: String(data.consignmentNo).slice(0, 60), courier_track_url: trackUrl(String(data.consignmentNo).slice(0, 60)) } : {}),
    // 送达 → 订单自动进「已完成」（店员已经手动按完成的就不改）
    ...((code === 700 || code === 1000) && !rows[0].completed_at ? { completed_at: new Date().toISOString(), completed_by: "Delyva" } : {}),
    ...((p || firstAccept || eta) ? { courier_rider: rider } : {}),
  });
  if (firstAccept) {   // 骑手第一次接单 → 通知员工开始准备（有预计到店时间就一起写）
    const mins = eta ? Math.max(0, Math.round((Date.parse(eta) - Date.now()) / 60000)) : null;
    await notifyStaff(rows[0].id, mins === null ? "骑手已接单，请开始准备餐点" : `骑手已接单，预计约 ${mins} 分钟到店取餐，请开始准备`, "rider");
  }
  return { ok: true };
}
/* 🧪 测试账号专用：假装 Delyva 发来骑手状态（正式账号一律拒绝，不会碰到真单） */
const SIM_CODES = [200, 400, 500, 600, 700, 475, 650];
async function simulate(id: number, code: number) {
  if (DCODE.toLowerCase() !== "trydx") throw new Error("模拟只限 Delyva 测试账号（trydx）");
  if (!SIM_CODES.includes(code)) throw new Error("不支持的模拟状态");
  const o = await getOrder(id);
  if (!o?.courier_order_id) throw new Error("这张单还没叫骑手");
  return applyStatus({ orderId: o.courier_order_id, statusCode: code, ...(o.courier_tracking ? { consignmentNo: o.courier_tracking } : {}),
    ...(code >= 200 && code !== 475 ? { personnel: { name: "Test Rider（测试骑手）", phone: "0123456789", vehicleNo: "WTEST 123" } } : {}), ...(code === 200 || code === 400 ? { etaPickup: 8 } : {}) });   // 测试账号模拟「8 分钟到店」，让后台看得到预计到店的画面
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method === "GET" && new URL(req.url).searchParams.get("health")) {   // 监控用：Delyva key 有设定 → ok:true，否则 503。不会呼叫 Delyva
    const problems: string[] = [];
    if (!(DKEY && DCUST)) problems.push("没设定 Delyva API Key / Customer ID");
    if (DCODE.toLowerCase() !== "trydx" && !DSECRET) problems.push("正式账号没设 API Secret（送达不会自动完成）");
    return json(req, { ok: problems.length === 0, version: VERSION, testMode: DCODE.toLowerCase() === "trydx", problems }, problems.length ? 503 : 200);
  }
  if (req.method !== "POST") return json(req, { error: "method" }, 405);
  const raw = await req.text();
  const isHook = req.headers.has("x-delyvax-hmac-sha256") || req.headers.has("x-delyvax-event") || /"consignmentNo"/.test(raw);
  let authed = false;
  try {
    if (isHook) return await webhook(req, raw);
    let pb: any = {}; try { pb = JSON.parse(raw || "{}"); } catch { /* */ }
    if (pb && pb.action === "quote") return json(req, await publicQuote(req, pb));   // 客人报价不用登录
    const st = await staffInfo(req);
    if (!st) return json(req, { error: "请用店员账号登录" }, 401);
    authed = true;   // 过了登录检查才算：之后出错才会把错误写到订单上（匿名的人不能让别人的订单显示「叫车失败」）
    const by = st.email;
    let body: any = {}; try { body = JSON.parse(raw || "{}"); } catch { /* */ }
    const id = Number(body.id);
    if (["dispatch", "cancel", "simulate"].includes(body.action) && !(await canTouch(st, id))) return json(req, { error: "这张单不是你负责的分店" }, 403);
    if (body.action === "setup_webhook" && !st.admin) return json(req, { error: "只有管理员能设定" }, 403);
    if (body.action === "dispatch") return json(req, await dispatch(id, by));
    if (body.action === "cancel") return json(req, await cancel(id, by));
    if (body.action === "setup_webhook") return json(req, await setupWebhook());
    if (body.action === "simulate") return json(req, await simulate(id, Number(body.code)));
    if (body.action === "status") return json(req, { ok: true, version: VERSION, configured: !!(DKEY && DCUST), secret: !!DSECRET, base: DBASE, company: DCODE });
    return json(req, { error: "unknown action" }, 400);
  } catch (e) {
    const msg = String((e as Error)?.message || e).slice(0, 300);
    if (!isHook && authed) {
      try { const b = JSON.parse(raw || "{}"), id = Number(b.id); if (id && b.action !== "simulate") await patchOrder(id, { courier_error: msg }); } catch { /* */ }
    }
    if (!authed) { console.log(`anon error: ${msg}`); return json(req, { error: "暂时算不到运费，请稍后再试" }, 400); }   // 没登录的人只回通用错误，不泄露 Delyva 的原始内容
    return json(req, { error: msg }, 400);
  }
});
