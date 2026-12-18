import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";
import { toCsv } from "./csv.js";
import { callCue, marketFor, plainType, severityLabel } from "./leads.js";

const $ = (id) => document.getElementById(id);

// ---- config (owner copies config.sample.js -> config.js) ----
let SUPABASE_URL, SUPABASE_ANON_KEY;
try {
  const cfg = await import("./config.js");
  SUPABASE_URL = cfg.SUPABASE_URL;
  SUPABASE_ANON_KEY = cfg.SUPABASE_ANON_KEY;
} catch {
  // config.js absent — show login shell but warn; nothing to connect to yet.
}

const configured = !!(SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_URL.includes("YOUR-PROJECT"));
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

// Full loaded dataset (both tiers, newest first) + the active filter state. Filtering
// happens in the browser over this set, so changing a filter never re-queries.
let allRows = [];
const view = { day: "all", market: "all", tier2: false };

// ---- auth ----
async function refreshAuth() {
  if (!sb) { showLogin("Backend not configured yet (add web/config.js)."); return; }
  const { data: { session } } = await sb.auth.getSession();
  if (session) { showApp(session.user); } else { showLogin(""); }
}

function showLogin(msg) {
  $("app").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("loginErr").textContent = msg;
}
function showApp(user) {
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("who").textContent = user?.email ?? "";
  loadStaleness();
  loadLeads();
}

$("loginForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!sb) return;
  const { error } = await sb.auth.signInWithPassword({
    email: $("email").value.trim(), password: $("password").value,
  });
  if (error) { $("loginErr").textContent = error.message; return; }
  refreshAuth();
});
$("logout")?.addEventListener("click", async () => { await sb?.auth.signOut(); refreshAuth(); });

// ---- staleness banner (dead-man's switch) ----
async function loadStaleness() {
  const banner = $("banner");
  banner.innerHTML = "";
  const { data, error } = await sb.rpc("last_ok_poll");
  if (error) return;
  const last = data ? new Date(data) : null;
  const mins = last ? Math.round((Date.now() - last.getTime()) / 60000) : null;
  $("pollMeta").textContent = last ? `last poll ${mins} min ago` : "no polls yet";
  if (!last || mins > 120) {
    banner.innerHTML = `<div class="banner stale">⚠ Collection stale — last successful poll ${last ? mins + " min ago" : "never"}. Leads may be missing.</div>`;
  }
}

// ---- load every lead once, newest first ----
async function loadLeads() {
  const leads = $("leads");
  const { data, error } = await sb.from("leads_day").select("*").order("received_at", { ascending: false });
  if (error) { leads.innerHTML = `<div class="banner stale">${error.message}</div>`; return; }
  allRows = data ?? [];
  buildFilters();
  applyFilters();
}

function buildFilters() {
  const days = [...new Set(allRows.map((r) => r.day))].sort().reverse();
  fillSelect($("dateFilter"), [["all", "All dates"], ...days.map((d) => [d, d])], view.day);
  const markets = [...new Set(allRows.map(marketFor))].sort();
  fillSelect($("marketFilter"), [["all", "All markets"], ...markets.map((m) => [m, m])], view.market);
}

function fillSelect(sel, pairs, selected) {
  sel.innerHTML = "";
  for (const [val, text] of pairs) {
    const o = document.createElement("option");
    o.value = val; o.textContent = text;
    if (val === selected) o.selected = true;
    sel.appendChild(o);
  }
}

// Rows for the current filters: tier (unless Tier 2 shown), then date, then market.
function currentView() {
  return allRows.filter((r) =>
    (view.tier2 || r.tier === 1) &&
    (view.day === "all" || r.day === view.day) &&
    (view.market === "all" || marketFor(r) === view.market)
  );
}

function applyFilters() {
  const rows = currentView();
  const leads = $("leads");
  leads.innerHTML = "";
  $("empty").classList.toggle("hidden", rows.length > 0);
  $("countLabel").textContent = `${rows.length} lead${rows.length === 1 ? "" : "s"}`;
  for (const r of rows) leads.appendChild(renderRow(r));
}

$("dateFilter").addEventListener("change", (e) => { view.day = e.target.value; applyFilters(); });
$("marketFilter").addEventListener("change", (e) => { view.market = e.target.value; applyFilters(); });
$("tier2Toggle").addEventListener("change", (e) => { view.tier2 = e.target.checked; applyFilters(); });

function renderRow(r) {
  const el = document.createElement("div");
  el.className = "row";
  const sev = severityLabel(r.score);
  const retyped = Array.isArray(r.type_history) && r.type_history.length > 1;
  const mapHref = (r.lat && r.lon)
    ? `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lon}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((r.address ?? "") + " " + (r.city ?? ""))}`;
  const dur = r.duration_min != null ? `on scene ${r.duration_min} min` : "active";
  const apparatus = r.unit_count ? `${r.unit_count} apparatus` : "apparatus n/a";
  el.innerHTML = `
    <div class="top">
      <span class="pill ${sev}">${sev} · ${r.score}</span>
      <span class="addr">${escapeHtml(r.address ?? "(no address)")}</span>
      <span class="badge market">${escapeHtml(marketFor(r))}</span>
      <span class="badge" title="${escapeHtml(plainType(r.call_type))}">${escapeHtml(r.call_type)}</span>
      ${retyped ? `<span class="badge retyped">re-typed: ${escapeHtml(r.type_history.join("→"))}</span>` : ""}
      <a href="${mapHref}" target="_blank" rel="noopener">map</a>
    </div>
    <div class="cue"><strong>${escapeHtml(plainType(r.call_type))}</strong> — ${escapeHtml(callCue(r))}</div>
    <div class="sub">${escapeHtml(r.city ?? "")} · ${apparatus} · ${dur} · ${fmtTime(r.received_at)}</div>
    <div class="ownerSlot"></div>`;
  const slot = el.querySelector(".ownerSlot");
  const btn = document.createElement("button");
  if (!r.traceable) {
    btn.textContent = "Untraceable";
    btn.disabled = true;
    btn.title = "Freeway / placeholder address — no skip-trace";
  } else if (r.owner_name || r.owner_phone) {
    renderOwner(slot, r);
    btn.textContent = "Re-trace";
    btn.addEventListener("click", () => doTrace(r, slot, btn, true));
  } else {
    btn.textContent = "Trace owner";
    btn.className = "primary";
    btn.addEventListener("click", () => doTrace(r, slot, btn, false));
  }
  el.querySelector(".top").appendChild(btn);
  return el;
}

function renderOwner(slot, r) {
  const dnc = r.owner_dnc ? `<span class="badge dnc">DNC</span>` : "";
  const lit = r.owner_litigator ? `<span class="badge dnc">LITIGATOR</span>` : "";
  slot.innerHTML = `<div class="owner"><strong>${escapeHtml(r.owner_name ?? "—")}</strong>
    ${r.owner_phone ? " · " + escapeHtml(r.owner_phone) : ""} ${dnc} ${lit}</div>`;
}

async function doTrace(r, slot, btn, force) {
  btn.disabled = true; btn.textContent = "Tracing…";
  const parts = parseAddress(r.address, r.city);
  const { data, error } = await sb.functions.invoke("trace", { body: { ...parts, force } });
  if (error) { btn.disabled = false; btn.textContent = "Trace failed — retry"; return; }
  Object.assign(r, {
    owner_name: data.name ?? r.owner_name,
    owner_phone: data.phone ?? r.owner_phone,
    owner_dnc: data.dnc ?? r.owner_dnc, owner_litigator: data.litigator ?? r.owner_litigator,
  });
  renderOwner(slot, r);
  btn.disabled = false; btn.textContent = "Re-trace";
}

function parseAddress(address, cityLabel) {
  const m = (address ?? "").match(/^(\d+)\s+(.*)$/);
  const num = m ? m[1] : "";
  const street = m ? m[2] : (address ?? "");
  // Scanner leads carry "<County> County, ST"; derive the state from that and use
  // the county text as the city (best effort — the real town isn't extracted yet).
  // LAFD leads carry a neighborhood (always City of LA), so fall back to LA/CA.
  const sm = (cityLabel ?? "").match(/,\s*([A-Za-z]{2})\s*$/);
  if (sm) {
    return { num, street, city: (cityLabel ?? "").replace(/,\s*[A-Za-z]{2}\s*$/, "").trim(), state: sm[1].toUpperCase(), zip: "" };
  }
  return { num, street, city: "Los Angeles", state: "CA", zip: "" };
}

// ---- CSV export (whatever is currently filtered) ----
$("csvBtn").addEventListener("click", () => {
  const rows = currentView().map((r) => ({ ...r, market: marketFor(r), fire_type: plainType(r.call_type) }));
  const cols = ["day", "received_at", "market", "city", "fire_type", "call_type", "score",
    "address", "unit_count", "duration_min", "traceable", "owner_name", "owner_phone", "owner_dnc", "owner_litigator"];
  const csv = toCsv(rows, cols);
  const blob = new Blob([csv], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const tag = view.day === "all" ? "all" : view.day;
  a.download = `fire-leads-${tag}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---- utils ----
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", month: "short", day: "numeric" });
}

refreshAuth();
