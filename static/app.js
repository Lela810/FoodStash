"use strict";

const $ = (selector) => document.querySelector(selector);
const dialog = $("#item-dialog");
const form = $("#item-form");
const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
let items = [];
let filter = "all";
let editingId = null;
let lookupController = null;
let suggestionController = null;
let suggestionTimer = null;
let suggestionSequence = 0;
let saving = false;
let loadSequence = 0;
let tabletMode = new URL(location.href).searchParams.get("tablet") === "1";
let scanBuffer = "";
let lastScanKey = 0;
let scannerEnterLocked = false;
let scanSequence = 0;
let scanProduct = null;
let mutationBusy = false;
let autoRefreshing = false;
let inventoryLoaded = false;
let toastTimer = null;
let currentView = "inventory";
const scanDialog = $("#scan-dialog");
const expiryKey = "foodstash-default-expiry";
const expiryDurations = { today: 0, week: 7, month: 1, "3months": 3, "6months": 6, year: 12, "2years": 24 };
let expiryDefault = "year";

function showView(view) {
  currentView = view;
  const settings = view === "settings";
  $("#settings-view").hidden = !settings;
  $("#settings-heading").hidden = !settings;
  $("#inventory-view").hidden = settings;
  $("#inventory-heading").hidden = settings;
  $("#tablet-settings").textContent = settings ? "My reserves" : "Settings";
  for (const name of ["inventory", "settings"]) {
    const button = $(`#nav-${name}`);
    const active = name === view;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function startScannedAdd(barcode, product = null) {
  scanDialog.close();
  openForm();
  $("#dialog-title").focus();
  $("#barcode").value = barcode;
  if (product) {
    showExistingExpiryDates(items.filter((item) => item.barcode === barcode));
    $("#name").value = product.name;
    $("#package_size").value = product.package_size || "";
    $("#location").value = product.location;
    setProductPhoto(product.image_url || "", product.name, barcode);
    $("#lookup-status").textContent = "Using saved product details. Choose the expiry date and quantity to add.";
    updateSaveState();
  } else lookup();
}

function showExistingExpiryDates(batches) {
  const options = $("#existing-expiry-options");
  options.replaceChildren();
  const dates = [...new Set(batches.map((batch) => batch.expires_on)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date || "") && !Number.isNaN(new Date(`${date}T12:00:00`).getTime())))].sort();
  $("#existing-expiries").hidden = dates.length === 0;
  for (const date of dates) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = dateFormat.format(new Date(`${date}T12:00:00`));
    button.addEventListener("click", () => { $("#expires_on").value = date; });
    options.append(button);
  }
}

async function handleScan(barcode) {
  const sequence = ++scanSequence;
  cancelLookup();
  cancelSuggestions();
  try {
    await loadItems();
    if (sequence !== scanSequence || mutationBusy || saving) return;
    const matches = items.filter((item) => item.barcode === barcode)
      .sort((a, b) => a.expires_on.localeCompare(b.expires_on) || a.id - b.id);
    if (!matches.length) return startScannedAdd(barcode);
    if (dialog.open) dialog.close();
    scanProduct = matches[0];
    $("#scan-title").textContent = scanProduct.name;
    showImage($("#scan-image"), scanProduct.image_url, scanProduct.name);
    $("#scan-photo-source").hidden = !scanProduct.image_url;
    $("#scan-summary").textContent = `${matches.reduce((total, item) => total + item.quantity, 0)} in stock across ${matches.length} batches.`;
    $("#scan-batch").textContent = `Remove 1 from the earliest-expiring batch: ${dateFormat.format(new Date(`${scanProduct.expires_on}T12:00:00`))}${scanProduct.package_size ? ` \u00b7 ${scanProduct.package_size}` : ""}${scanProduct.location ? ` \u00b7 ${scanProduct.location}` : ""} \u00b7 ${scanProduct.quantity} in this batch.`;
    $("#scan-error").hidden = true;
    $("#scan-add").disabled = false;
    $("#scan-remove").disabled = false;
    if (!scanDialog.open) scanDialog.showModal();
    $("#scan-title").focus();
  } catch (error) {
    notice(`Cannot check current stock: ${error.message} Automatic refresh will retry. Scan again once connected.`, true);
  }
}

$("#scan-add").addEventListener("click", () => {
  if (mutationBusy || !scanProduct) return;
  ++scanSequence;
  startScannedAdd(scanProduct.barcode, scanProduct);
});
$("#scan-remove").addEventListener("click", async () => {
  if (mutationBusy || !scanProduct) return;
  ++scanSequence;
  const batch = scanProduct;
  mutationBusy = true;
  clearTabletToast();
  $("#scan-add").disabled = true;
  $("#scan-remove").disabled = true;
  let removed = false;
  try {
    await api(`/api/items/${batch.id}/consume`, "POST", {});
    removed = true;
    scanDialog.close();
    if (tabletMode) showTabletToast("Removed 1 from reserves.");
    await loadItems();
    if (!tabletMode) notice(`Removed 1 ${batch.name} from the batch expiring ${batch.expires_on}.`);
  } catch (error) {
    if (removed) notice(`One unit removed, but refresh failed: ${error.message} Automatic refresh will retry.`, true);
    else {
      $("#scan-error").textContent = `${error.message} Cancel and scan again to check current stock.`;
      $("#scan-error").hidden = false;
    }
  } finally {
    mutationBusy = false;
  }
});
$("#scan-cancel").addEventListener("click", () => { if (!mutationBusy) scanDialog.close(); });
scanDialog.addEventListener("cancel", (event) => { if (mutationBusy) event.preventDefault(); });

function applyTabletMode() {
  document.body.classList.toggle("tablet-mode", tabletMode);
  $("#tablet-mode").textContent = tabletMode ? "Exit tablet mode" : "Tablet mode";
  $("#tablet-mode").setAttribute("aria-pressed", String(tabletMode));
  $("#name").readOnly = tabletMode;
  $("#package_size").readOnly = tabletMode;
  $("#quantity").readOnly = tabletMode;
  $("#name").inputMode = tabletMode ? "none" : "text";
  $("#quantity").inputMode = tabletMode ? "none" : "numeric";
  $("#expires_on").inputMode = tabletMode ? "none" : "text";
  scanBuffer = "";
  scannerEnterLocked = false;
  updateSaveState();
}

function setTabletMode(enabled) {
  cancelSuggestions();
  clearTabletToast();
  if (enabled && !$("#notice").classList.contains("error")) notice("");
  tabletMode = enabled;
  const url = new URL(location.href);
  if (tabletMode) url.searchParams.set("tablet", "1");
  else url.searchParams.delete("tablet");
  history.replaceState(null, "", url);
  applyTabletMode();
  $("#desktop-setup").hidden = true;
  $("#retry-lookup").hidden = true;
  render();
}

$("#tablet-mode").addEventListener("click", () => setTabletMode(!tabletMode));
$("#desktop-setup").addEventListener("click", () => {
  setTabletMode(false);
  $("#name").focus();
});
$("#retry-lookup").addEventListener("click", () => lookup());

function updateSaveState() {
  $("#save").disabled = saving || (tabletMode && (!$("#name").value.trim() || !!lookupController));
}

applyTabletMode();

document.addEventListener("keydown", (event) => {
  if (!tabletMode || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
  const now = performance.now();
  if (now - lastScanKey > 250) scanBuffer = "";
  if (/^[0-9]$/.test(event.key)) {
    event.preventDefault();
    scanBuffer = (scanBuffer + event.key).slice(-32);
    lastScanKey = now;
    scannerEnterLocked = true;
  } else if (event.key === "Enter" && scanBuffer) {
    event.preventDefault();
    event.stopPropagation();
    const barcode = scanBuffer;
    scanBuffer = "";
    if (saving || mutationBusy) return;
    if (!/^(?:[0-9]{8}|[0-9]{12,14})$/.test(barcode)) {
      notice("Scanner code not supported. Use an 8, 12, 13 or 14 digit food barcode with an Enter suffix.", true);
      return;
    }
    handleScan(barcode);
  } else if (event.key === "Enter" && scannerEnterLocked) {
    // Scanner Enter is indistinguishable from keyboard Enter until the user interacts again.
    event.preventDefault();
    event.stopPropagation();
  } else if (event.key !== "Enter") {
    scanBuffer = "";
    scannerEnterLocked = false;
  }
}, true);
document.addEventListener("pointerdown", () => {
  scanBuffer = "";
  scannerEnterLocked = false;
}, true);

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function addMonths(date, months) {
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date;
}

function defaultExpiryDate(date = new Date()) {
  const result = new Date(date);
  if (expiryDefault === "today" || expiryDefault === "week") {
    result.setDate(result.getDate() + expiryDurations[expiryDefault]);
  } else addMonths(result, expiryDurations[expiryDefault]);
  return localDate(result);
}

function applyExpiryPreference() {
  document.querySelectorAll("[data-expiry-default]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.expiryDefault === expiryDefault));
  });
}

function readExpiryPreference() {
  try {
    const saved = localStorage.getItem(expiryKey);
    expiryDefault = Object.hasOwn(expiryDurations, saved) ? saved : "year";
    $("#expiry-settings-status").textContent = "";
  } catch (error) {
    expiryDefault = "year";
    $("#expiry-settings-status").textContent = "Default expiry cannot be saved in this browser.";
  }
  applyExpiryPreference();
}

document.querySelectorAll("[data-expiry-default]").forEach((button) => button.addEventListener("click", () => {
  expiryDefault = button.dataset.expiryDefault;
  try {
    localStorage.setItem(expiryKey, expiryDefault);
    $("#expiry-settings-status").textContent = "";
  } catch (error) {
    $("#expiry-settings-status").textContent = "Default expiry cannot be saved in this browser; this choice lasts only until reload.";
  }
  applyExpiryPreference();
}));
window.addEventListener("storage", (event) => {
  if (event.key === expiryKey || event.key === null) readExpiryPreference();
});
readExpiryPreference();

function daysUntil(value) {
  const today = new Date();
  return Math.round((new Date(`${value}T00:00:00Z`).getTime() -
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
}

async function api(path, method = "GET", data) {
  const response = await fetch(path, {
    method,
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The request could not be completed.");
  return payload;
}

function notice(message, error = false) {
  $("#notice").textContent = message;
  $("#notice").classList.toggle("error", error);
  $("#notice").hidden = !message;
}

function clearTabletToast() {
  clearTimeout(toastTimer);
  toastTimer = null;
  $("#tablet-toast").textContent = "";
}

function showTabletToast(message) {
  clearTabletToast();
  $("#tablet-toast").textContent = message;
  toastTimer = setTimeout(clearTabletToast, 3000);
}

function showImage(container, url, name, onError = () => {}) {
  container.textContent = name.charAt(0).toUpperCase();
  if (!url) return;
  const image = document.createElement("img");
  image.alt = name;
  image.referrerPolicy = "no-referrer";
  image.loading = "lazy";
  image.addEventListener("error", () => {
    if (container.firstChild !== image) return;
    container.textContent = name.charAt(0).toUpperCase();
    onError();
  }, { once: true });
  image.src = url;
  container.replaceChildren(image);
}

function setProductPhoto(url, name = "", barcode = "") {
  $("#image_url").value = url;
  $("#product-photo").hidden = !url;
  $("#lookup-image").replaceChildren();
  if (!url) return;
  showImage($("#lookup-image"), url, name, () => {
    $("#lookup-status").textContent += " Photo could not load; you can still save the product.";
  });
}

function render() {
  const soon = items.filter((item) => daysUntil(item.expires_on) >= 0 && daysUntil(item.expires_on) <= 7);
  $("#stat-total").textContent = items.reduce((total, item) => total + item.quantity, 0);
  $("#stat-batches").textContent = items.length;
  $("#stat-soon").textContent = soon.reduce((total, item) => total + item.quantity, 0);
  $("#stat-expired").textContent = items.filter((item) => daysUntil(item.expires_on) < 0)
    .reduce((total, item) => total + item.quantity, 0);
  const query = tabletMode ? "" : $("#search").value.trim().toLowerCase();
  const visible = items.filter((item) => {
    const days = daysUntil(item.expires_on);
    return (filter === "all" || (filter === "soon" && days >= 0 && days <= 7) ||
      (filter === "expired" && days < 0)) &&
      `${item.name} ${item.barcode} ${item.location} ${item.notes} ${item.package_size || ""}`.toLowerCase().includes(query);
  });
  $("#inventory").replaceChildren();
  const groups = new Map();
  for (const item of visible) {
    const key = item.barcode ? `barcode:${item.barcode}` : `batch:${item.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const batches of groups.values()) {
    const group = document.createElement("section");
    group.className = "product-group";
    group.setAttribute("aria-label", `${batches[0].name} batches`);
    const heading = document.createElement("div");
    heading.className = "product-group-heading";
    heading.textContent = `${batches[0].name} \u00b7 ${batches.reduce((total, batch) => total + batch.quantity, 0)} ${filter !== "all" || query ? "in view" : "in stock"} \u00b7 ${batches.length} ${batches.length === 1 ? "batch" : "batches"}`;
    group.append(heading);
    for (const item of batches) {
      const row = $("#item-template").content.cloneNode(true);
      const days = daysUntil(item.expires_on);
      row.querySelector("h3").textContent = item.name;
      showImage(row.querySelector(".product-icon"), item.image_url, item.name);
      if (item.image_url) {
        const source = document.createElement("span");
        source.className = "image-credit";
        source.textContent = "Photo: Open Food Facts (CC BY-SA)";
        row.querySelector(".product-info").append(source);
      }
      row.querySelector(".product-meta").textContent = [item.package_size, item.location || "No shelf assigned", item.barcode].filter(Boolean).join(" \u00b7 ");
      row.querySelector(".product-notes").textContent = item.notes;
      const badge = row.querySelector(".badge");
      badge.textContent = days < 0 ? `${Math.abs(days)}d past expiry` : days === 0 ? "Expires today" : days <= 7 ? `${days}d left \u00b7 use soon` : `${days} days left`;
      badge.classList.toggle("expired", days < 0);
      badge.classList.toggle("soon", days >= 0 && days <= 7);
      row.querySelector(".expiry small").textContent = dateFormat.format(new Date(`${item.expires_on}T12:00:00`));
      row.querySelector(".stock strong").textContent = item.quantity;
      const consume = row.querySelector(".consume");
      consume.setAttribute("aria-label", `Use one ${item.name} expiring ${item.expires_on}`);
      consume.addEventListener("click", () => changeItem(consume, item, "consume"));
      const edit = row.querySelector(".edit");
      edit.setAttribute("aria-label", `Edit ${item.name} batch expiring ${item.expires_on}`);
      edit.addEventListener("click", () => openForm(item));
      const remove = row.querySelector(".delete");
      remove.setAttribute("aria-label", `Delete ${item.name} batch expiring ${item.expires_on}`);
      remove.addEventListener("click", () => {
        if (confirm(`Remove this entire batch of ${item.quantity} \u00d7 ${item.name}?`)) changeItem(remove, item, "delete");
      });
      group.append(row);
    }
    $("#inventory").append(group);
  }
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const title = document.createElement("h3");
    title.textContent = items.length ? "No reserves match this view." : "Your shelves are ready.";
    const text = document.createElement("p");
    text.textContent = items.length ? "Try another search or expiry filter." : "Scan your first product, add its expiry date, and give everything in your cellar a place.";
    empty.append(title, text);
    if (!items.length) {
      const add = document.createElement("button");
      add.className = "primary";
      add.textContent = "+ Add your first product";
      add.addEventListener("click", () => openForm());
      empty.append(add);
    }
    $("#inventory").append(empty);
  }
  $("#result-count").textContent = `${visible.length} of ${items.length} batches`;
}

async function loadItems() {
  const sequence = ++loadSequence;
  const data = await api("/api/items");
  if (sequence !== loadSequence) return;
  const changed = !inventoryLoaded || JSON.stringify(items) !== JSON.stringify(data.items);
  items = data.items;
  inventoryLoaded = true;
  $("#sync-status").textContent = "Auto-sync connected";
  $("#sync-status").classList.remove("sync-error");
  if (changed) render();
}

async function autoRefresh() {
  if (document.hidden || autoRefreshing || mutationBusy || saving) return;
  autoRefreshing = true;
  try {
    await loadItems();
  } catch (error) {
    $("#sync-status").textContent = `Stock may be out of date: ${error.message} Retrying automatically.`;
    $("#sync-status").classList.add("sync-error");
    if (!inventoryLoaded) {
      $("#inventory").textContent = "Inventory is unavailable. Checking connection automatically...";
    }
  } finally {
    autoRefreshing = false;
  }
}

function cancelLookup() {
  if (lookupController) lookupController.abort();
  lookupController = null;
  $("#lookup").disabled = false;
}

function cancelSuggestions() {
  ++suggestionSequence;
  if (suggestionTimer !== null) clearTimeout(suggestionTimer);
  suggestionTimer = null;
  if (suggestionController) suggestionController.abort();
  suggestionController = null;
  $("#suggestion-list").replaceChildren();
  $("#suggestion-status").textContent = "";
}

function selectSuggestion(product) {
  cancelSuggestions();
  cancelLookup();
  $("#name").value = product.name;
  $("#barcode").value = product.barcode || "";
  $("#package_size").value = product.size || product.package_size || "";
  setProductPhoto(product.image_url || "", product.name, product.barcode || "");
  showExistingExpiryDates(product.barcode ? items.filter((item) => item.barcode === product.barcode) : []);
  $("#lookup-status").textContent = "Product selected. Check the details before saving.";
  updateSaveState();
  $("#expires_on").focus();
}

function showSuggestions(local, remote) {
  const list = $("#suggestion-list");
  list.replaceChildren();
  for (const [product, source] of [...local.map((p) => [p, "In your inventory"]),
    ...remote.map((p) => [p, "Open Food Facts"])].slice(0, 6)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "suggestion";
    button.textContent = [product.name, product.size || product.package_size, product.barcode, source].filter(Boolean).join(" \u00b7 ");
    button.addEventListener("click", () => selectSuggestion(product));
    list.append(button);
  }
}

function suggestNames() {
  cancelSuggestions();
  cancelLookup();
  const query = $("#name").value.trim();
  if (tabletMode || query.length < 2) return;
  const seen = new Set();
  const local = items.filter((item) => {
    const key = item.barcode ? `barcode:${item.barcode}` : `batch:${item.id}`;
    if (!item.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 3);
  showSuggestions(local, []);
  $("#suggestion-status").textContent = "Searching Open Food Facts...";
  const sequence = suggestionSequence;
  suggestionTimer = setTimeout(async () => {
    suggestionTimer = null;
    const controller = new AbortController();
    suggestionController = controller;
    try {
      const response = await fetch(`/api/product-search?q=${encodeURIComponent(query)}`, { signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Product search failed.");
      if (sequence !== suggestionSequence || controller.signal.aborted) return;
      const remote = data.products.filter((product) => !seen.has(`barcode:${product.barcode}`));
      showSuggestions(local, remote);
      $("#suggestion-status").textContent = local.length || remote.length ? "Select a recommendation, or continue typing." : "No recommendations found. Enter the name manually.";
    } catch (error) {
      if (sequence === suggestionSequence && error.name !== "AbortError") {
        $("#suggestion-status").textContent = `${error.message} You can still enter the name manually.`;
      }
    } finally {
      if (suggestionController === controller) suggestionController = null;
    }
  }, 350);
}

function openForm(item = null) {
  cancelLookup();
  cancelSuggestions();
  form.reset();
  $("#expires_on").value = defaultExpiryDate();
  showExistingExpiryDates([]);
  setProductPhoto(item ? item.image_url : "", item ? item.name : "", item ? item.barcode : "");
  editingId = item ? item.id : null;
  $("#dialog-title").textContent = item ? "Edit this batch" : "Add to your reserves";
  $("#save").textContent = item ? "Save changes" : "Save to reserves";
  $("#form-error").hidden = true;
  $("#desktop-setup").hidden = true;
  $("#retry-lookup").hidden = true;
  $("#lookup-status").textContent = tabletMode
    ? "Scan a product now. No need to tap a barcode field. Product details fill automatically."
    : "Use a USB / Bluetooth scanner, or enter a product manually below.";
  $("#lookup-status").classList.remove("lookup-error");
  if (item) {
    for (const key of ["name", "barcode", "expires_on", "quantity", "location", "notes", "package_size"]) {
      form.elements.namedItem(key).value = item[key] || "";
    }
  }
  updateSaveState();
  if (!dialog.open) dialog.showModal();
  (tabletMode ? $("#close-dialog") : item ? $("#name") : $("#barcode")).focus();
}

function closeForm() {
  if (saving) return;
  cancelLookup();
  cancelSuggestions();
  dialog.close();
}

async function lookup() {
  cancelLookup();
  cancelSuggestions();
  setProductPhoto("");
  const barcode = $("#barcode").value.trim();
  const known = tabletMode ? items.find((item) => item.barcode === barcode) : null;
  const status = $("#lookup-status");
  $("#desktop-setup").hidden = true;
  $("#retry-lookup").hidden = true;
  status.classList.remove("lookup-error");
  if (!/^(?:[0-9]{8}|[0-9]{12,14})$/.test(barcode)) {
    status.textContent = "Look up an 8, 12, 13 or 14 digit food barcode, or enter the product manually.";
    status.classList.add("lookup-error");
    return;
  }
  const controller = new AbortController();
  lookupController = controller;
  updateSaveState();
  $("#lookup").disabled = true;
  status.textContent = "Searching Open Food Facts Switzerland...";
  try {
    const response = await fetch(`/api/products/${barcode}`, { signal: controller.signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Product lookup failed.");
    if (controller.signal.aborted || $("#barcode").value.trim() !== barcode) return;
    const product = data.product || known;
    if (product) {
      $("#name").value = product.name;
      $("#package_size").value = product.size || product.package_size || "";
      if (known) $("#location").value = known.location;
      status.textContent = data.product
        ? `Found on Open Food Facts Switzerland${product.brand ? ` \u00b7 ${product.brand}` : ""}${product.size ? ` \u00b7 ${product.size}` : ""}. Check the name against your label.${product.image_url ? "" : " No product photo available."}`
        : "Using this barcode's saved product details. Choose the expiry date and quantity.";
      setProductPhoto(product.image_url || "", product.name, barcode);
      showExistingExpiryDates(items.filter((item) => item.barcode === barcode));
      if (!tabletMode) $("#expires_on").focus();
    } else {
      status.textContent = tabletMode
        ? "Unknown product. Scan another product, or switch to desktop mode to set up its name. Nothing has been saved."
        : "No named product found. Enter the product name below; you can still save it.";
      $("#desktop-setup").hidden = !tabletMode;
      if (!tabletMode) $("#name").focus();
    }
  } catch (error) {
    if (!controller.signal.aborted && error.name !== "AbortError") {
      if (tabletMode && known) {
        $("#name").value = known.name;
        $("#package_size").value = known.package_size || "";
        $("#location").value = known.location;
        setProductPhoto(known.image_url || "", known.name, barcode);
        status.textContent = `${error.message} Using saved details for this barcode. Choose the expiry date and quantity.`;
      } else {
        status.textContent = tabletMode
          ? `${error.message} Retry, scan another product, or switch to desktop mode for manual setup. Nothing has been saved.`
          : `${error.message} Manual entry is always available.`;
        $("#desktop-setup").hidden = !tabletMode;
      }
      $("#retry-lookup").hidden = !tabletMode;
      status.classList.add("lookup-error");
    }
  } finally {
    if (lookupController === controller) {
      lookupController = null;
      $("#lookup").disabled = false;
      updateSaveState();
    }
  }
}

async function changeItem(button, item, action) {
  if (mutationBusy) return;
  mutationBusy = true;
  clearTabletToast();
  button.disabled = true;
  let changed = false;
  try {
    await api(`/api/items/${item.id}${action === "consume" ? "/consume" : ""}`,
      action === "consume" ? "POST" : "DELETE", {});
    changed = true;
    if (tabletMode) showTabletToast(action === "consume" ? "Removed 1 from reserves." : "Batch removed from reserves.");
    await loadItems();
    if (!tabletMode) notice(action === "consume" ? `One ${item.name} used. Inventory updated.` : "Batch removed.");
  } catch (error) {
    notice(changed ? `Change saved, but refreshing failed: ${error.message} Automatic refresh will retry.` : error.message, true);
  } finally {
    mutationBusy = false;
    button.disabled = false;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saving || (tabletMode && !$("#name").value.trim())) return;
  cancelLookup();
  cancelSuggestions();
  saving = true;
  clearTabletToast();
  $("#save").disabled = true;
  $("#form-error").hidden = true;
  const data = Object.fromEntries(new FormData(form));
  data.quantity = Number(data.quantity);
  let saved = false;
  try {
    await api(editingId ? `/api/items/${editingId}` : "/api/items", editingId ? "PATCH" : "POST", data);
    saved = true;
    dialog.close();
    if (tabletMode && !editingId) showTabletToast("Added to reserves.");
    await loadItems();
    if (!tabletMode) notice(editingId ? "Batch updated. Everything in its place." : "Added to your reserves. Ready for the next scan.");
  } catch (error) {
    if (saved) notice(`Saved, but refreshing failed: ${error.message} Automatic refresh will retry; do not add it again.`, true);
    else {
      $("#form-error").textContent = error.message;
      $("#form-error").hidden = false;
    }
  } finally {
    saving = false;
    updateSaveState();
  }
});

$("#barcode").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); lookup(); }
});
$("#barcode").addEventListener("input", () => {
  cancelLookup();
  cancelSuggestions();
  showExistingExpiryDates([]);
  setProductPhoto("");
  $("#package_size").value = "";
  $("#lookup-status").textContent = "Barcode changed. Look up this product or enter its name manually.";
});
$("#name").addEventListener("input", suggestNames);
$("#lookup").addEventListener("click", lookup);
$("#open-add").addEventListener("click", () => openForm());
$("#tablet-settings").addEventListener("click", () => showView(currentView === "settings" ? "inventory" : "settings"));
$("#nav-inventory").addEventListener("click", () => {
  if (!dialog.open) {
    showView("inventory");
    $("#search").focus();
  }
});
$("#nav-settings").addEventListener("click", () => {
  if (!dialog.open) showView("settings");
});
$("#close-dialog").addEventListener("click", closeForm);
$("#cancel").addEventListener("click", closeForm);
dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
dialog.addEventListener("close", () => {
  cancelLookup();
  cancelSuggestions();
  showView(currentView);
});
$("#quantity-minus").addEventListener("click", () => {
  $("#quantity").value = Math.max(1, (Number($("#quantity").value) || 1) - 1);
});
$("#quantity-plus").addEventListener("click", () => {
  $("#quantity").value = Math.min(9999, (Number($("#quantity").value) || 0) + 1);
});
document.querySelectorAll("[data-date-increment]").forEach((button) => button.addEventListener("click", () => {
  const value = $("#expires_on").value;
  const date = value ? new Date(`${value}T12:00:00`) : new Date();
  const increment = button.dataset.dateIncrement;
  if (increment === "day" || increment === "week") {
    date.setDate(date.getDate() + (increment === "day" ? 1 : 7));
  } else {
    addMonths(date, increment === "month" ? 1 : 12);
  }
  $("#expires_on").value = localDate(date);
}));
document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => {
  filter = button.dataset.filter;
  document.querySelectorAll("[data-filter]").forEach((entry) => {
    entry.classList.toggle("active", entry === button);
    entry.setAttribute("aria-pressed", String(entry === button));
  });
  render();
}));
$("#search").addEventListener("input", render);
api("/api/health").then((data) => { $("#version").textContent = `v${data.version}`; })
  .catch((error) => notice(`Server connection failed: ${error.message}`, true));
autoRefresh();
setInterval(autoRefresh, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) autoRefresh(); });
window.addEventListener("focus", autoRefresh);
// Recalculate expiry badges after midnight without requiring a page reload.
setInterval(() => { if (items.length) render(); }, 60000);
