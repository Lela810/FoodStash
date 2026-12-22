"use strict";

(() => {
  const get = (id) => document.getElementById(id);
  const status = get("notification-status");
  const product = get("low-stock-product");
  let productSettings = new Map();

  async function request(path, data) {
    const response = await fetch(path, {
      method: data === undefined ? "GET" : "POST",
      headers: data === undefined ? {} : { "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Request failed.");
    return result;
  }

  function showProduct() {
    const setting = productSettings.get(product.value);
    get("low-stock-enabled").checked = Boolean(setting && setting.enabled);
    get("low-stock-threshold").value = setting ? setting.threshold : 1;
  }

  async function load() {
    try {
      const [data, stock] = await Promise.all([request("/api/notifications"), request("/api/items")]);
      get("smtp-status").textContent = data.smtp_security === "plain" ?
        "Warning: SMTP is unencrypted. Messages and credentials can be read in transit." :
        data.smtp_configured ? "SMTP is configured on the server." :
        "SMTP is not configured. Ask the server administrator to configure it.";
      get("notification-recipients").value = data.settings.recipients;
      get("notification-enabled").checked = data.settings.enabled;
      get("notification-time").value = data.settings.time;
      get("notification-days").value = data.settings.lead_days;
      productSettings = new Map(data.products.map((item) => [item.product_key, item]));
      product.replaceChildren();
      const seen = new Set();
      for (const item of stock.items) {
        const key = item.barcode ? `barcode:${item.barcode}` : `batch:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const option = document.createElement("option");
        option.value = key;
        option.textContent = `${item.name} (${item.barcode || `batch ${item.id}`})`;
        product.append(option);
      }
      showProduct();
      status.textContent = "";
    } catch (error) {
      status.textContent = error.message;
    }
  }

  get("nav-settings").addEventListener("click", load);
  get("tablet-settings").addEventListener("click", () => {
    if (!get("settings-view").hidden) load();
  });
  product.addEventListener("change", showProduct);
  get("notification-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("/api/notifications", {
        recipients: get("notification-recipients").value,
        enabled: get("notification-enabled").checked,
        time: get("notification-time").value,
        lead_days: Number(get("notification-days").value),
      });
      status.textContent = "Notification settings saved.";
    } catch (error) { status.textContent = error.message; }
  });
  get("notification-test").addEventListener("click", async () => {
    try {
      await request("/api/notifications/test", {});
      status.textContent = "Test email sent to saved recipients.";
    } catch (error) { status.textContent = error.message; }
  });
  get("low-stock-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const setting = { product_key: product.value, enabled: get("low-stock-enabled").checked,
        threshold: Number(get("low-stock-threshold").value) };
      await request("/api/notifications/low-stock", setting);
      productSettings.set(setting.product_key, setting);
      status.textContent = "Product alert saved.";
    } catch (error) { status.textContent = error.message; }
  });
})();
