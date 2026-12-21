const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("static/theme.js", "utf8");

function page(storage, dark = false) {
  const buttons = ["system", "light", "dark"].map((choice) => ({
    dataset: {themeChoice: choice},
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, callback) { this[name] = callback; },
  }));
  const status = {textContent: ""};
  const document = {
    documentElement: {dataset: {}},
    querySelectorAll: () => buttons,
    querySelector: () => status,
  };
  const system = {matches: dark, addEventListener(name, callback) { this[name] = callback; }};
  const window = {
    matchMedia: () => system,
    addEventListener(name, callback) { this[name] = callback; },
  };
  vm.runInNewContext(source, {document, window, localStorage: storage});
  return {document, system, window, status, buttons};
}

const values = new Map();
const storage = {
  getItem: (key) => values.get(key) || null,
  setItem: (key, value) => values.set(key, value),
  removeItem: (key) => values.delete(key),
};
let current = page(storage);
assert.equal(current.document.documentElement.dataset.theme, "light");
assert.equal(current.buttons[0]["aria-pressed"], "true");
current.system.matches = true;
current.system.change();
assert.equal(current.document.documentElement.dataset.theme, "dark");
current.buttons[1].click();
assert.equal(values.get("foodstash-theme"), "light");
current.system.change();
assert.equal(current.document.documentElement.dataset.theme, "light");
current = page(storage, true);
assert.equal(current.document.documentElement.dataset.theme, "light");
current.buttons[2].click();
assert.equal(values.get("foodstash-theme"), "dark");
current = page(storage);
assert.equal(current.document.documentElement.dataset.theme, "dark");
current.buttons[0].click();
assert.equal(values.has("foodstash-theme"), false);
assert.equal(current.document.documentElement.dataset.theme, "light");
current.system.matches = true;
current.system.change();
assert.equal(current.document.documentElement.dataset.theme, "dark");
values.set("foodstash-theme", "light");
current.window.storage({key: "foodstash-theme"});
assert.equal(current.document.documentElement.dataset.theme, "light");
const unavailable = page({
  getItem() { throw new Error("blocked"); },
  setItem() { throw new Error("blocked"); },
  removeItem() { throw new Error("blocked"); },
});
assert.match(unavailable.status.textContent, /cannot be saved/);
unavailable.buttons[2].click();
assert.equal(unavailable.document.documentElement.dataset.theme, "dark");
assert.match(unavailable.status.textContent, /only until reload/);
console.log("PASS: system theme, live changes, explicit persistence, system reset, cross-tab updates and unavailable storage.");
