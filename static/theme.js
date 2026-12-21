"use strict";

(() => {
  const key = "foodstash-theme";
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  const choices = document.querySelectorAll("[data-theme-choice]");
  const status = document.querySelector("#theme-status");
  const toggle = document.querySelector("#tablet-theme");
  let preference = "system";

  function apply() {
    const dark = preference === "dark" || (preference === "system" && system.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    toggle.setAttribute("aria-pressed", String(dark));
    toggle.querySelector("span").textContent = dark ? "\u263e" : "\u2600";
    choices.forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.themeChoice === preference));
    });
  }

  function readPreference() {
    try {
      const saved = localStorage.getItem(key);
      preference = saved === "light" || saved === "dark" ? saved : "system";
      status.textContent = "";
    } catch (error) {
      preference = "system";
      status.textContent = "Appearance cannot be saved in this browser.";
    }
    apply();
  }

  function setPreference(choice) {
    preference = choice;
    try {
      if (preference === "system") localStorage.removeItem(key);
      else localStorage.setItem(key, preference);
      status.textContent = "";
    } catch (error) {
      status.textContent = "Appearance cannot be saved in this browser; this choice lasts only until reload.";
    }
    apply();
  }

  choices.forEach((button) => button.addEventListener("click", () => {
    setPreference(button.dataset.themeChoice);
  }));
  toggle.addEventListener("click", () => {
    setPreference(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });
  system.addEventListener("change", () => { if (preference === "system") apply(); });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) readPreference();
  });
  readPreference();
})();
