"use strict";

(() => {
  const key = "foodstash-theme";
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  const choices = document.querySelectorAll("[data-theme-choice]");
  const status = document.querySelector("#theme-status");
  let preference = "system";

  function apply() {
    const dark = preference === "dark" || (preference === "system" && system.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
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

  choices.forEach((button) => button.addEventListener("click", () => {
    preference = button.dataset.themeChoice;
    try {
      if (preference === "system") localStorage.removeItem(key);
      else localStorage.setItem(key, preference);
      status.textContent = "";
    } catch (error) {
      status.textContent = "Appearance cannot be saved in this browser; this choice lasts only until reload.";
    }
    apply();
  }));
  system.addEventListener("change", () => { if (preference === "system") apply(); });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) readPreference();
  });
  readPreference();
})();
