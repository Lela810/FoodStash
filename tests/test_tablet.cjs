// Small DOM harness exercises the real scanner/mode code without installing a browser.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

class Element {
  constructor() {
    this.value = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.children = [];
    this.descendants = new Map();
    this.handlers = {};
    this.classes = new Set();
    this.classList = {
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name),
    };
  }
  addEventListener(name, callback) { this.handlers[name] = callback; }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  append(child) { this.children.push(child); }
  querySelector(selector) {
    if (!this.descendants.has(selector)) this.descendants.set(selector, new Element());
    return this.descendants.get(selector);
  }
  cloneNode() { return new Element(); }
  replaceChildren(...children) { this.children = children; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.handlers.close?.(); }
}

async function main() {
  const elements = new Map();
  const html = fs.readFileSync("static/index.html", "utf8");
  const shortcuts = [...html.matchAll(/<button type="button" data-date-increment="(\w+)">([^<]+)<\/button>/g)]
    .map(([, increment, label]) => {
      const button = new Element();
      button.dataset = { dateIncrement: increment };
      button.textContent = label;
      return button;
    });
  assert.deepEqual(shortcuts.map(button => button.textContent), ["+1 day", "+1 week", "+1 month", "+1 year"]);
  const shortcut = (increment) => shortcuts.find(button => button.dataset.dateIncrement === increment).handlers.click();
  const expiryChoices = [...html.matchAll(/data-expiry-default="([^"]+)"/g)].map(([, value]) => {
    const button = new Element();
    button.dataset = { expiryDefault: value };
    return button;
  });
  const chooseExpiry = (value) => expiryChoices.find(button => button.dataset.expiryDefault === value).handlers.click();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  };
  const handlers = {};
  const location = { href: "http://localhost/?tablet=1" };
  let product = { name: "Scanner test food", image_url: "", brand: "", size: "500 g" };
  let lookups = 0;
  const searches = [];
  let stock = [];
  let failInventory = false;
  let failMutation = false;
  let mutations = 0;
  const intervals = [];
  const timeouts = new Map();
  let nextTimeout = 0;
  const windowHandlers = {};
  const window = { innerWidth: 800, addEventListener: (name, callback) => { windowHandlers[name] = callback; } };
  let now = 1000000;
  const savedPreferences = new Map();
  const localStorage = { getItem: key => savedPreferences.get(key) || null, setItem: (key, value) => savedPreferences.set(key, value) };
  let lastSaved;
  const document = {
    body: new Element(),
    querySelector: element,
    querySelectorAll: (selector) => selector === "[data-date-increment]" ? shortcuts : selector === "[data-expiry-default]" ? expiryChoices : [],
    createElement: () => new Element(),
    addEventListener: (name, callback) => { handlers[name] = callback; },
  };
  element("#settings-view").hidden = true;
  element("#item-form").reset = () => {
    for (const id of ["name", "barcode", "image_url", "expires_on", "location", "notes", "package_size"]) element("#" + id).value = "";
    element("#quantity").value = "1";
  };
  element("#item-form").elements = { namedItem: (name) => element("#" + name) };
  element("#item-template").content = new Element();
  const context = vm.createContext({
    document, location, URL, Intl, Date, AbortController, console, localStorage,
    history: { replaceState: (_state, _title, url) => { location.href = url.href; } },
    performance: { now: () => now },
    window,
    setInterval: (callback, ms) => intervals.push({callback, ms}),
    setTimeout: (callback, ms) => { const id = ++nextTimeout; timeouts.set(id, { callback, ms }); return id; },
    clearTimeout: (id) => timeouts.delete(id),
    FormData: class {
      *[Symbol.iterator]() {
        for (const name of ["name", "barcode", "image_url", "expires_on", "quantity", "location", "notes", "package_size"]) {
          yield [name, element("#" + name).value];
        }
      }
    },
    fetch: async (url, options = {}) => {
      if (url.startsWith("/api/product-search?")) {
        return new Promise((resolve, reject) => searches.push({ url, resolve, reject }));
      }
      if (url.startsWith("/api/products/")) lookups++;
      const mutating = options.method && options.method !== "GET";
      if (mutating && options.body) lastSaved = JSON.parse(options.body);
      if (mutating && failMutation) return { ok: false, json: async () => ({ error: "Mutation failed" }) };
      if (url.endsWith("/consume")) {
        mutations++;
        const id = Number(url.split("/")[3]);
        const batch = stock.find(item => item.id === id);
        if (batch.quantity === 1) stock = stock.filter(item => item.id !== id);
        else batch.quantity--;
      }
      if (url === "/api/items" && !mutating && failInventory) throw new Error("Offline test");
      return { ok: true, json: async () => url === "/api/items" && !mutating ? { items: JSON.parse(JSON.stringify(stock)) }
        : url === "/api/health" ? { version: "test" } : { product } };
    },
  });
  vm.runInContext(fs.readFileSync("static/app.js", "utf8"), context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const scan = (barcode) => {
    for (const key of [...barcode, "Enter"]) {
      const event = { key, preventDefault() { this.prevented = true; }, stopPropagation() {} };
      handlers.keydown(event);
      assert.equal(event.prevented, true, `Scanner ${key} must not reach a focused control`);
    }
  };
  await settle();
  assert.doesNotMatch(html, /Scanner ready/i);
  assert.match(html, /id="tablet-toast"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.equal(element("#name").readOnly, true);
  assert.equal(element("#quantity").readOnly, true);
  assert.equal(element("#package_size").readOnly, true);
  assert.equal(element("#save").disabled, true);
  scan("3017620422003");
  await settle();
  assert.equal(element("#item-dialog").open, true);
  assert.equal(element("#name").value, product.name);
  assert.equal(element("#package_size").value, "500 g");
  assert.equal(element("#save").disabled, false);
  assert.equal(element("#existing-expiries").hidden, true, "Out-of-stock scans offer no existing dates");
  const tomorrow = new Date();
  const day = tomorrow.getDate();
  tomorrow.setDate(1);
  tomorrow.setMonth(tomorrow.getMonth() + 12);
  tomorrow.setDate(Math.min(day, new Date(tomorrow.getFullYear(), tomorrow.getMonth() + 1, 0).getDate()));
  const localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  assert.equal(element("#expires_on").value, localDate(tomorrow), "Default expiry is one year");
  tomorrow.setDate(tomorrow.getDate() + 1);
  shortcut("day");
  assert.equal(element("#expires_on").value, localDate(tomorrow), "First increment starts from default");
  tomorrow.setDate(tomorrow.getDate() + 1);
  shortcut("day");
  assert.equal(element("#expires_on").value, localDate(tomorrow), "Repeated taps advance the selected date");
  assert.equal(lookups, 1);
  const suffix = { key: "Enter", preventDefault() { this.prevented = true; }, stopPropagation() {} };
  handlers.keydown(suffix);
  assert.equal(suffix.prevented, true, "Duplicate scanner suffix must not activate a focused button");
  now += 2000;
  const delayedSuffix = { key: "Enter", preventDefault() { this.prevented = true; }, stopPropagation() {} };
  handlers.keydown(delayedSuffix);
  assert.equal(delayedSuffix.prevented, true, "Delayed scanner suffix must not activate a focused button");
  handlers.keydown({ key: "Tab" });
  const keyboardEnter = { key: "Enter", preventDefault() { this.prevented = true; } };
  handlers.keydown(keyboardEnter);
  assert.equal(keyboardEnter.prevented, undefined, "Keyboard navigation restores normal Enter activation");
  scan("3017620422003");
  await settle();
  handlers.pointerdown();
  const touchFollowedByEnter = { key: "Enter", preventDefault() { this.prevented = true; } };
  handlers.keydown(touchFollowedByEnter);
  assert.equal(touchFollowedByEnter.prevented, undefined, "A deliberate touch restores normal Enter activation");
  product = null;
  scan("0000000000000");
  await settle();
  assert.equal(element("#name").value, "");
  assert.equal(element("#save").disabled, true);
  assert.equal(element("#desktop-setup").hidden, false);
  assert.match(element("#lookup-status").textContent, /Unknown product/);
  element("#desktop-setup").handlers.click();
  assert.equal(element("#name").readOnly, false);
  assert.equal(element("#package_size").readOnly, false);
  element("#package_size").value = "6 x 330 ml";
  assert.equal(new URL(location.href).searchParams.has("tablet"), false);
  const before = lookups;
  handlers.keydown({ key: "3" });
  handlers.keydown({ key: "Enter" });
  assert.equal(lookups, before, "Desktop mode must not intercept keys");
  vm.runInContext('openForm()', context);
  element("#name").value = "Manual food";
  element("#package_size").value = "6 x 330 ml";
  await element("#item-form").handlers.submit({ preventDefault() {} });
  assert.equal(lastSaved.package_size, "6 x 330 ml", "Manual package size is submitted");
  vm.runInContext('openForm()', context);
  element("#name").value = "Food without size";
  await element("#item-form").handlers.submit({ preventDefault() {} });
  assert.equal(lastSaved.package_size, "", "Package size is optional");
  product = { name: "No size food", image_url: "", brand: "", size: "" };
  vm.runInContext('openForm()', context);
  element("#barcode").value = "12345678";
  await element("#lookup").handlers.click();
  assert.equal(element("#package_size").value, "", "Missing lookup size remains optional");
  element("#tablet-mode").handlers.click();
  assert.equal(new URL(location.href).searchParams.get("tablet"), "1");
  assert.equal(element("#name").readOnly, true);
  stock = [
    {id: 2, barcode:"3017620422003", name:"Stored food", image_url:"", expires_on:"2028-03-01", quantity:3, location:"Shelf B", notes:""},
    {id: 1, barcode:"3017620422003", name:"Stored food", image_url:"", expires_on:"2027-01-01", quantity:2, location:"Shelf A", notes:"", package_size:"1 L"},
  ];
  scan("3017620422003");
  await settle();
  assert.equal(element("#scan-dialog").open, true);
  assert.match(element("#scan-summary").textContent, /5 in stock across 2 batches/);
  assert.match(element("#scan-batch").textContent, /Shelf A/);
  assert.equal(mutations, 0, "Scan alone must never mutate inventory");
  now += 5000;
  const delayedChoiceSuffix = { key: "Enter", preventDefault() { this.prevented = true; }, stopPropagation() {} };
  handlers.keydown(delayedChoiceSuffix);
  assert.equal(delayedChoiceSuffix.prevented, true, "Delayed suffix cannot activate a scan choice");
  handlers.pointerdown();
  element("#scan-add").handlers.click();
  assert.equal(element("#scan-dialog").open, false);
  assert.equal(element("#name").value, "Stored food");
  assert.equal(element("#package_size").value, "1 L", "Saved package size is reused");
  assert.equal(element("#expires_on").value, vm.runInContext("defaultExpiryDate()", context));
  assert.equal(element("#existing-expiries").hidden, false);
  const expiryOptions = element("#existing-expiry-options").children;
  assert.equal(expiryOptions.length, 2, "All distinct stocked dates should be offered");
  expiryOptions[1].handlers.click();
  assert.equal(element("#expires_on").value, "2028-03-01");
  expiryOptions[0].handlers.click();
  assert.equal(element("#expires_on").value, "2027-01-01");
  shortcut("week");
  assert.equal(element("#expires_on").value, "2027-01-08", "Increments start from the reused batch date");
  expiryOptions[1].handlers.click();
  shortcut("month");
  assert.equal(element("#expires_on").value, "2028-04-01", "Selecting another batch resets the increment base");
  element("#expires_on").value = "2030-04-05";
  assert.equal(element("#expires_on").value, "2030-04-05", "A different new date remains possible");
  shortcut("day");
  assert.equal(element("#expires_on").value, "2030-04-06", "Manual dates are the increment base");
  for (const [start, increment, expected] of [
    ["2027-01-31", "month", "2027-02-28"],
    ["2028-01-31", "month", "2028-02-29"],
    ["2028-02-29", "year", "2029-02-28"],
    ["2027-12-31", "month", "2028-01-31"],
    ["2027-03-27", "week", "2027-04-03"],
  ]) {
    element("#expires_on").value = start;
    shortcut(increment);
    assert.equal(element("#expires_on").value, expected, `${increment} from ${start}`);
  }
  failMutation = true;
  await element("#item-form").handlers.submit({ preventDefault() {} });
  assert.equal(lastSaved.package_size, "1 L");
  assert.equal(element("#tablet-toast").textContent, "", "Failed addition must not show success");
  assert.match(element("#form-error").textContent, /Mutation failed/);
  failMutation = false;
  await element("#item-form").handlers.submit({ preventDefault() {} });
  assert.equal(element("#tablet-toast").textContent, "Added to reserves.");
  assert.equal(element("#notice").textContent, "", "Tablet success must not create a top notice");
  const addTimer = [...timeouts.entries()][0];
  assert.equal(addTimer[1].ms, 3000);
  addTimer[1].callback();
  assert.equal(element("#tablet-toast").textContent, "", "Addition toast dismisses after its timer");
  scan("3017620422003");
  await settle();
  element("#scan-add").handlers.click();
  await element("#item-form").handlers.submit({ preventDefault() {} });
  const activeAddTimer = [...timeouts.entries()][0];
  scan("3017620422003");
  await settle();
  failMutation = true;
  await element("#scan-remove").handlers.click();
  assert.equal(element("#tablet-toast").textContent, "", "Failed removal must clear earlier success");
  assert.match(element("#scan-error").textContent, /Mutation failed/);
  assert.equal(timeouts.has(activeAddTimer[0]), false, "A new operation cancels the previous toast");
  failMutation = false;
  const removal = element("#scan-remove").handlers.click();
  element("#scan-remove").handlers.click();
  await removal;
  assert.equal(mutations, 1, "Duplicate remove taps must not remove twice");
  assert.equal(stock.find(item=>item.id===1).quantity, 1);
  assert.equal(element("#tablet-toast").textContent, "Removed 1 from reserves.");
  const firstRemovalTimer = [...timeouts.entries()][0];
  scan("3017620422003");
  await settle();
  await element("#scan-remove").handlers.click();
  assert.equal(timeouts.has(firstRemovalTimer[0]), false, "Subsequent success restarts the dismissal timer");
  assert.equal(element("#tablet-toast").textContent, "Removed 1 from reserves.");
  const lastRemovalTimer = [...timeouts.values()][0];
  assert.equal(lastRemovalTimer.ms, 3000);
  lastRemovalTimer.callback();
  assert.equal(element("#tablet-toast").textContent, "", "Toast dismisses after its timer");
  assert.equal(stock.length, 1, "Last unit removes just that batch");
  assert.equal(stock[0].id, 2);
  assert.equal(stock[0].quantity, 3);
  vm.runInContext('openForm()', context);
  element("#name").value = "Saved food";
  failInventory = true;
  await element("#item-form").handlers.submit({ preventDefault() {} });
  assert.equal(element("#tablet-toast").textContent, "Added to reserves.", "Successful mutation still confirms when refresh fails");
  assert.match(element("#notice").textContent, /Saved, but refreshing failed.*do not add it again/);
  failInventory = false;
  element("#tablet-mode").handlers.click();
  assert.equal(element("#tablet-toast").textContent, "", "Switching mode clears the tablet toast");
  assert.match(element("#notice").textContent, /Saved, but refreshing failed/, "Switching mode preserves errors");
  vm.runInContext('openForm()', context);
  element("#name").value = "Desktop food";
  await element("#item-form").handlers.submit({ preventDefault() {} });
  assert.match(element("#notice").textContent, /Added to your reserves/, "Desktop success retains its top notice");
  element("#tablet-mode").handlers.click();
  assert.equal(element("#notice").textContent, "", "Desktop success does not remain as a tablet bubble");
  const poll = intervals.find(timer=>timer.ms===5000);
  assert.ok(poll, "Must poll inventory");
  document.hidden = true;
  stock = [];
  await poll.callback();
  assert.equal(element("#stat-total").textContent, 3, "Hidden tab must pause polling");
  document.hidden = false;
  handlers.visibilitychange();
  await settle();
  assert.equal(element("#stat-total").textContent, 0);
  failInventory = true;
  await poll.callback();
  assert.match(element("#sync-status").textContent, /out of date.*Offline test/);
  failInventory = false;
  windowHandlers.focus();
  await settle();
  assert.equal(element("#sync-status").textContent, "Auto-sync connected");
  assert.equal(elements.has("#refresh"), false, "Refresh button is no longer wired");
  vm.runInContext('showExistingExpiryDates([{expires_on:""}, {expires_on:null}])', context);
  assert.equal(element("#existing-expiries").hidden, true, "No dates means no reuse option");
  vm.runInContext('showExistingExpiryDates([{expires_on:"2028-03-01"}, {expires_on:"2028-03-01"}])', context);
  assert.equal(element("#existing-expiry-options").children.length, 1, "Duplicate dates appear once");
  vm.runInContext(`items = [
    {id: 1, name: "Rice", barcode: "12345678", expires_on: "2027-01-01", quantity: 2, location: "", notes: "", image_url: ""},
    {id: 2, name: "Rice", barcode: "87654321", expires_on: "2027-02-01", quantity: 1, location: "", notes: "", image_url: ""},
    {id: 3, name: "Rice", barcode: "12345678", expires_on: "2027-03-01", quantity: 3, location: "", notes: "", image_url: ""},
    {id: 4, name: "Rice", barcode: "", expires_on: "2027-04-01", quantity: 1, location: "", notes: "", image_url: ""}
  ]; render()`, context);
  const groups = element("#inventory").children;
  assert.equal(groups.length, 3, "Only matching barcodes are grouped");
  assert.match(groups[0].children[0].textContent, /5 in stock.*2 batches/);
  assert.equal(groups[0].children.length, 3, "Each expiry retains a separate row");
  assert.equal(element("#stat-total").textContent, 7);
  assert.equal(element("#stat-batches").textContent, 4);
  assert.equal(groups[0].children[1].querySelector(".product-meta").textContent, "No shelf assigned \u00b7 12345678");
  element("#tablet-mode").handlers.click();
  vm.runInContext("openForm()", context);
  const typeName = (value) => { element("#name").value = value; element("#name").handlers.input(); };
  const fireSearch = () => {
    const timer = [...timeouts.entries()].find(([, value]) => value.ms === 350);
    assert.ok(timer, "Name search is debounced");
    timeouts.delete(timer[0]);
    timer[1].callback();
  };
  typeName("R");
  assert.equal(searches.length, 0, "Short queries never request OFF");
  assert.equal([...timeouts.values()].some(value => value.ms === 350), false);
  typeName("Rice");
  assert.equal(element("#suggestion-list").children.length, 3, "Local products retain distinct barcode identities");
  assert.equal(element("#barcode").value, "", "Typing alone does not select a barcode");
  fireSearch();
  typeName("Milk");
  fireSearch();
  searches[1].resolve({ok:true, json:async () => ({products:[{name:"Milk - Farm", barcode:"99999999", size:"1 L", image_url:""}]})});
  await settle();
  searches[0].resolve({ok:true, json:async () => ({products:[{name:"Stale rice", barcode:"11111111"}]})});
  await settle();
  assert.match(element("#suggestion-list").children[0].textContent, /Milk - Farm/);
  element("#suggestion-list").children[0].handlers.click();
  assert.equal(element("#barcode").value, "99999999");
  assert.equal(element("#package_size").value, "1 L");
  assert.equal(element("#name").value, "Milk - Farm");
  typeName("Milk edit");
  assert.equal(element("#barcode").value, "99999999", "Editing a title preserves its selected barcode");
  fireSearch();
  searches[2].reject(new Error("Offline"));
  await settle();
  assert.match(element("#suggestion-status").textContent, /Offline.*manually/);
  typeName("Nothing");
  fireSearch();
  searches[3].resolve({ok:true, json:async () => ({products:[]})});
  await settle();
  assert.match(element("#suggestion-status").textContent, /No recommendations/);
  typeName("Rice");
  fireSearch();
  element("#suggestion-list").children[0].handlers.click();
  assert.equal(element("#barcode").value, "12345678");
  assert.equal(element("#existing-expiry-options").children.length, 2);
  searches[4].resolve({ok:true, json:async () => ({products:[{name:"Late", barcode:"22222222"}]})});
  await settle();
  assert.equal(element("#name").value, "Rice", "Late search cannot replace a selected item");
  assert.equal(element("#suggestion-list").children.length, 0);
  element("#item-dialog").close();
  element("#tablet-mode").handlers.click();
  vm.runInContext('items[0].package_size = "500 g"; render()', context);
  assert.match(element("#inventory").children[0].children[1].querySelector(".product-meta").textContent, /500 g/);
  assert.match(html, /id="nav-settings"/);
  assert.doesNotMatch(html, /id="nav-add"/);
  assert.match(html, /id="open-add"/);
  assert.match(html, /id="scan-add"/);
  assert.match(html, /id="settings-view"[^>]*hidden/);
  element("#tablet-settings").handlers.click();
  assert.equal(element("#settings-view").hidden, false, "Settings is available in tablet mode");
  chooseExpiry("month");
  assert.equal(savedPreferences.get("foodstash-default-expiry"), "month");
  assert.equal(vm.runInContext('defaultExpiryDate(new Date(2028, 0, 31, 12))', context), "2028-02-29");
  assert.equal(vm.runInContext('defaultExpiryDate(new Date(2027, 11, 31, 12))', context), "2028-01-31");
  vm.runInContext('expiryDefault = "year"; readExpiryPreference()', context);
  assert.equal(vm.runInContext("expiryDefault", context), "month", "Preference reloads from browser storage");
  assert.equal(expiryChoices.find(button => button.dataset.expiryDefault === "month")["aria-pressed"], "true");
  vm.runInContext('openForm()', context);
  assert.equal(element("#expires_on").value, vm.runInContext("defaultExpiryDate()", context), "New batches use the saved preference");
  element("#item-dialog").close();
  element("#tablet-settings").handlers.click();
  element("#tablet-mode").handlers.click();
  window.innerWidth = 1200;
  element("#nav-settings").handlers.click();
  assert.equal(element("#settings-view").hidden, false);
  assert.equal(element("#inventory-view").hidden, true);
  assert.equal(element("#nav-settings")["aria-current"], "page");
  element("#open-add").handlers.click();
  element("#item-dialog").close();
  assert.equal(element("#nav-settings")["aria-current"], "page", "Closing add returns to Settings");
  element("#nav-inventory").handlers.click();
  assert.equal(element("#settings-view").hidden, true);
  assert.equal(element("#inventory-view").hidden, false);
  assert.equal(element("#nav-inventory")["aria-current"], "page");
  element("#nav-settings").handlers.click();
  window.innerWidth = 800;
  element("#tablet-mode").handlers.click();
  assert.equal(element("#settings-view").hidden, false, "Settings remains available in tablet mode");
  console.log("PASS: tablet scanner, date shortcuts, batch grouping, scan choices and refresh.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
