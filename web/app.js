import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";
import { toCsv } from "./csv.js";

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

// ---- LA day helpers ----
function laDay(d) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}
function shiftDay(ymd, delta) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return laDay(d);
}

let currentDay = laDay(new Date());
let tier2 = false;
let currentRows = [];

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
  loadDay();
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

// ---- day view ----
$("prevDay").addEventListener("click", () => { currentDay = shiftDay(currentDay, -1); loadDay(); });
$("nextDay").addEventListener("click", () => { currentDay = shiftDay(currentDay, 1); loadDay(); });
$("tier2Toggle").addEventListener("change", (e) => { tier2 = e.target.checked; loadDay(); });

async function loadDay() {
  $("dayLabel").textContent = currentDay;
  let q = sb.from("leads_day").select("*").eq("day", currentDay).order("score", { ascending: false });
  if (!tier2) q = q.eq("tier", 1);
  const { data, error } = await q;
  const leads = $("leads");
  leads.innerHTML = "";
  if (error) { leads.innerHTML = `<div class="banner stale">${error.message}</div>`; return; }
  currentRows = data ?? [];
  $("empty").classList.toggle("hidden", currentRows.length > 0);
  for (const r of currentRows) leads.appendChild(renderRow(r));
}

function labelFor(score) {
  if (score >= 70) return "Hot";
  if (score >= 40) return "Warm";
  return "Cold";
}

function renderRow(r) {
  const el = document.createElement("div");
  el.className = "row";
  const retyped = Array.isArray(r.type_history) && r.type_history.length > 1;
  const mapHref = (r.lat && r.lon)
    ? `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lon}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((r.address ?? "") + " " + (r.city ?? ""))}`;
  const dur = r.duration_min != null ? `${r.duration_min} min` : "active";
  el.innerHTML = `
    <div class="top">
      <span class="pill ${labelFor(r.score)}">${labelFor(r.score)} · ${r.score}</span>
      <span class="addr">${escapeHtml(r.address ?? "(no address)")}</span>
      <span class="badge">${escapeHtml(r.call_type)}</span>
      ${retyped ? `<span class="badge retyped">re-typed: ${escapeHtml(r.type_history.join("→"))}</span>` : ""}
      <a href="${mapHref}" target="_blank" rel="noopener">map</a>
    </div>
    <div class="sub">${escapeHtml(r.city ?? "")} · ${r.unit_count ?? 0} apparatus · ${dur} · received ${fmtTime(r.received_at)}</div>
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

// ---- CSV export ----
$("csvBtn").addEventListener("click", () => {
  const cols = ["day", "score", "call_type", "address", "city", "unit_count", "duration_min",
    "received_at", "closed_at", "traceable", "owner_name", "owner_phone", "owner_dnc", "owner_litigator"];
  const csv = toCsv(currentRows, cols);
  const blob = new Blob([csv], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `fire-leads-${currentDay}.csv`;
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
