"""Volume-backed cellar inventory with no third-party runtime dependencies."""

import datetime as dt
from contextlib import contextmanager
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import smtplib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

import notifications

ROOT = Path(__file__).resolve().parent
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
LOG = logging.getLogger("foodstash")


class ValidationError(ValueError):
    pass


class LookupUnavailable(Exception):
    pass


def valid_image_url(value):
    if not isinstance(value, str) or len(value) > 2048:
        return False
    return bool(re.fullmatch(
        r"https://images\.openfoodfacts\.org/images/products/[0-9/]+/[a-zA-Z0-9_.-]+\.jpg",
        value,
    ))


def product_image(product):
    selected = product.get("selected_images")
    front = selected.get("front") if isinstance(selected, dict) else None
    display = front.get("display") if isinstance(front, dict) else None
    candidates = []
    if isinstance(display, dict):
        candidates.extend(display.get(language) for language in ("de", "fr", "it"))
    candidates.extend(product.get(field) for field in ("image_front_url", "image_url"))
    return next((url for url in candidates if valid_image_url(url)), "")


def validate_item(data):
    if not isinstance(data, dict):
        raise ValidationError("Enter a product name, expiry date and quantity.")
    if set(data) - {"name", "barcode", "expires_on", "quantity", "location", "notes", "image_url", "package_size"}:
        raise ValidationError("Unknown inventory field.")
    result = {}
    for key, limit in (("name", 160), ("barcode", 32), ("location", 80), ("notes", 500), ("package_size", 100)):
        value = data.get(key, "")
        if not isinstance(value, str) or len(value.strip()) > limit:
            raise ValidationError(f"{key.capitalize()} must be text of at most {limit} characters.")
        result[key] = value.strip()
    if not result["name"]:
        raise ValidationError("Enter a product name.")
    if result["barcode"] and not re.fullmatch(r"[0-9]{4,32}", result["barcode"]):
        raise ValidationError("Barcode must contain 4-32 digits, or be empty for manual entry.")
    image = data.get("image_url", "")
    if image != "" and (not valid_image_url(image) or not result["barcode"]):
        raise ValidationError("Product image must be an Open Food Facts image with a barcode.")
    result["image_url"] = image
    expires = data.get("expires_on")
    if not isinstance(expires, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", expires):
        raise ValidationError("Choose an expiry date in YYYY-MM-DD format.")
    try:
        dt.date.fromisoformat(expires)
    except ValueError as exc:
        raise ValidationError("Choose a valid expiry date.") from exc
    quantity = data.get("quantity")
    if type(quantity) is not int or not 1 <= quantity <= 9999:
        raise ValidationError("Quantity must be a whole number from 1 to 9999.")
    result.update(expires_on=expires, quantity=quantity)
    return result


class Inventory:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""
                CREATE TABLE IF NOT EXISTS items (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL, barcode TEXT NOT NULL,
                    expires_on TEXT NOT NULL,
                    quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 9999),
                    location TEXT NOT NULL, notes TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                )
            """)
            columns = {row["name"] for row in db.execute("PRAGMA table_info(items)")}
            if "image_url" not in columns:
                db.execute("ALTER TABLE items ADD COLUMN image_url TEXT NOT NULL DEFAULT ''")
            if "package_size" not in columns:
                db.execute("ALTER TABLE items ADD COLUMN package_size TEXT NOT NULL DEFAULT ''")
            notifications.setup(db)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def list(self):
        with self.connect() as db:
            return [dict(row) for row in db.execute(
                "SELECT * FROM items ORDER BY expires_on, name COLLATE NOCASE, id")]

    def add(self, data):
        item = validate_item(data)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            existing = None
            if item["barcode"]:
                existing = db.execute(
                    "SELECT * FROM items WHERE barcode=? AND expires_on=? AND package_size=? ORDER BY id LIMIT 1",
                    (item["barcode"], item["expires_on"], item["package_size"]),
                ).fetchone()
            if existing:
                quantity = existing["quantity"] + item["quantity"]
                if quantity > 9999:
                    raise ValidationError("The existing batch cannot exceed 9999 items.")
                db.execute("UPDATE items SET quantity=? WHERE id=?", (quantity, existing["id"]))
                notifications.refresh_stock(db)
                return dict(db.execute("SELECT * FROM items WHERE id=?", (existing["id"],)).fetchone())
            cursor = db.execute("""
                INSERT INTO items (name,barcode,expires_on,quantity,location,notes,image_url,package_size)
                VALUES (:name,:barcode,:expires_on,:quantity,:location,:notes,:image_url,:package_size)
            """, item)
            notifications.refresh_stock(db)
            return dict(db.execute("SELECT * FROM items WHERE id=?", (cursor.lastrowid,)).fetchone())

    def update(self, item_id, data):
        item = validate_item(data)
        item["id"] = item_id
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            previous = db.execute("SELECT barcode FROM items WHERE id=?", (item_id,)).fetchone()
            cursor = db.execute("""
                UPDATE items SET name=:name,barcode=:barcode,expires_on=:expires_on,
                quantity=:quantity,location=:location,notes=:notes,image_url=:image_url,
                package_size=:package_size WHERE id=:id
            """, item)
            if previous and not previous["barcode"] and item["barcode"]:
                db.execute("DELETE FROM low_stock WHERE product_key=?", (f"batch:{item_id}",))
            notifications.refresh_stock(db)
            return bool(cursor.rowcount)

    def delete(self, item_id):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            result = bool(db.execute("DELETE FROM items WHERE id=?", (item_id,)).rowcount)
            notifications.refresh_stock(db)
            db.execute("DELETE FROM low_stock WHERE product_key=?", (f"batch:{item_id}",))
            return result

    def consume(self, item_id):
        with self.connect() as db:
            # Lock before reading, so two requests cannot consume the same last unit.
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT quantity FROM items WHERE id=?", (item_id,)).fetchone()
            if row is None:
                return False
            if row["quantity"] == 1:
                db.execute("DELETE FROM items WHERE id=?", (item_id,))
            else:
                db.execute("UPDATE items SET quantity=quantity-1 WHERE id=?", (item_id,))
            notifications.refresh_stock(db)
            if row["quantity"] == 1:
                db.execute("DELETE FROM low_stock WHERE product_key=?", (f"batch:{item_id}",))
            return True


def product_title(name, brands):
    title = name.strip()[:160]
    if not isinstance(brands, str):
        return title
    for brand in brands.split(","):
        brand = brand.strip()
        normalized_brand = " ".join(re.findall(r"\w+", brand.casefold()))
        normalized_title = " ".join(re.findall(r"\w+", title.casefold()))
        if not normalized_brand or f" {normalized_brand} " in f" {normalized_title} ":
            continue
        candidate = f"{title} - {brand}"
        if len(candidate) <= 160:
            title = candidate
    return title


def product_size(product):
    quantity = product.get("quantity")
    if isinstance(quantity, str) and quantity.strip() and len(quantity.strip()) <= 100:
        return quantity.strip()
    amount, unit = product.get("product_quantity"), product.get("product_quantity_unit")
    if (type(amount) in (str, int, float) and isinstance(unit, str)
            and re.fullmatch(r"[0-9]+(?:[.,][0-9]+)?", str(amount).strip())
            and re.fullmatch(r"[A-Za-z]+", unit.strip())):
        size = f"{str(amount).strip()} {unit.strip()}"
        if len(size) <= 100:
            return size
    return ""


def product_details(product, barcode):
    name = next((product.get(field) for field in
                 ("product_name_de", "product_name_fr", "product_name_it", "product_name", "product_name_en")
                 if isinstance(product.get(field), str) and product[field].strip()), None)
    if not name:
        return None
    return {"barcode": barcode, "name": product_title(name, product.get("brands")),
            "image_url": product_image(product),
            "brand": product.get("brands") if isinstance(product.get("brands"), str) else "",
            "size": product_size(product)}


PRODUCT_FIELDS = ("code,product_name,product_name_de,product_name_fr,product_name_it,"
                  "product_name_en,brands,quantity,product_quantity,product_quantity_unit,"
                  "selected_images,image_front_url,image_url")


def search_products(query):
    if not isinstance(query, str) or not 2 <= len(query.strip()) <= 160:
        raise ValidationError("Enter 2 to 160 characters to search products.")
    params = urlencode({"search_terms": query.strip(), "search_simple": 1, "action": "process",
                        "json": 1, "page_size": 8, "cc": "ch", "lc": "de", "fields": PRODUCT_FIELDS})
    request = Request(f"https://ch.openfoodfacts.org/cgi/search.pl?{params}",
                      headers={"User-Agent": f"FoodStash/{VERSION} (https://github.com/Lela810/FoodStash)"})
    try:
        with urlopen(request, timeout=8) as response:
            raw = response.read(512_001)
        if len(raw) > 512_000:
            raise ValueError("Oversized product search response")
        payload = json.loads(raw)
        if not isinstance(payload, dict) or not isinstance(payload.get("products"), list):
            raise ValueError("Invalid product search response")
        results, seen = [], set()
        for product in payload["products"][:8]:
            if not isinstance(product, dict):
                continue
            code = product.get("code", "")
            if not isinstance(code, str) or (code and not re.fullmatch(r"[0-9]{4,32}", code)) or (code and code in seen):
                continue
            details = product_details(product, code)
            if details:
                if not code:
                    details["image_url"] = ""
                results.append(details)
                if code:
                    seen.add(code)
            if len(results) == 5:
                break
        return results
    except (HTTPError, URLError, TimeoutError, OSError, ValueError) as exc:
        if isinstance(exc, HTTPError):
            exc.close()
        LOG.warning("Product search failed: %s", exc)
        raise LookupUnavailable("Product search is unavailable.") from exc


def lookup_product(barcode):
    if not re.fullmatch(r"(?:[0-9]{8}|[0-9]{12,14})", barcode):
        raise ValidationError("Lookup supports 8, 12, 13 or 14 digit food barcodes. Other products can be entered manually.")
    request = Request(
        f"https://ch.openfoodfacts.org/api/v2/product/{barcode}.json"
        f"?cc=ch&lc=de&fields={PRODUCT_FIELDS}",
        headers={"User-Agent": f"FoodStash/{VERSION} (https://github.com/Lela810/FoodStash)"},
    )
    try:
        with urlopen(request, timeout=8) as response:
            raw = response.read(256_001)
        if len(raw) > 256_000:
            raise ValueError("Oversized product response")
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("Invalid product response")
        if payload.get("status") == 0:
            return None
        if payload.get("status") != 1 or not isinstance(payload.get("product"), dict):
            raise ValueError("Invalid product response")
        product = payload["product"]
        code = product.get("code")
        # UPC/EAN representations can differ only by leading zero padding.
        if code is not None and (not isinstance(code, str) or not code.isdigit()
                                 or code.zfill(14) != barcode.zfill(14)):
            raise ValueError("Product response does not match the scanned barcode")
        return product_details(product, barcode)
    except HTTPError as exc:
        exc.close()
        if exc.code == 404:
            return None
        LOG.warning("Product lookup HTTP error: %s", exc.code)
        raise LookupUnavailable("Product lookup is unavailable. Enter the product manually or retry.") from exc
    except (URLError, TimeoutError, OSError, ValueError) as exc:
        LOG.warning("Product lookup failed: %s", exc)
        raise LookupUnavailable("Could not read the product database. Enter the product manually or retry.") from exc


def make_handler(inventory, smtp=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "FoodStash"

        def send_json(self, status, data):
            self.send_bytes(status, json.dumps(data).encode(), "application/json; charset=utf-8")

        def send_bytes(self, status, body, content_type):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; style-src 'self'; script-src 'self'; "
                             "img-src 'self' https://images.openfoodfacts.org; "
                             "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            self.end_headers()
            self.wfile.write(body)

        def read_json(self):
            origin = self.headers.get("Origin")
            if origin:
                parsed = urlsplit(origin)
                if parsed.scheme not in ("http", "https") or parsed.netloc != self.headers.get("Host"):
                    raise ValidationError("Cross-origin inventory changes are not allowed.")
            if self.headers.get_content_type() != "application/json":
                raise ValidationError("Request must use application/json.")
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError as exc:
                raise ValidationError("Invalid request length.") from exc
            if not 0 < length <= 16_384:
                raise ValidationError("Request body must be between 1 and 16384 bytes.")
            try:
                return json.loads(self.rfile.read(length))
            except (ValueError, UnicodeError) as exc:
                raise ValidationError("Invalid JSON request.") from exc

        def dispatch(self):
            path = urlsplit(self.path).path
            if self.command == "GET":
                if path == "/api/health":
                    inventory.list()
                    return self.send_json(200, {"status": "ok", "version": VERSION})
                if path == "/api/items":
                    return self.send_json(200, {"items": inventory.list()})
                if path == "/api/notifications":
                    with inventory.connect() as db:
                        settings = notifications.get_settings(db)
                        products = [dict(row) for row in db.execute(
                            "SELECT product_key, enabled, threshold FROM low_stock ORDER BY product_key")]
                    return self.send_json(200, {"settings": settings, "products": products,
                                                "smtp_configured": bool(smtp and smtp.configured),
                                                "smtp_security": smtp.security if smtp and smtp.configured else None})
                if path == "/api/product-search":
                    query = parse_qs(urlsplit(self.path).query).get("q", [""])[0]
                    return self.send_json(200, {"products": search_products(query)})
                if path.startswith("/api/products/"):
                    return self.send_json(200, {"product": lookup_product(path.removeprefix("/api/products/"))})
                assets = {"/": ("index.html", "text/html; charset=utf-8"),
                          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                          "/notifications-ui.js": ("notifications-ui.js", "text/javascript; charset=utf-8"),
                          "/theme.js": ("theme.js", "text/javascript; charset=utf-8"),
                          "/styles.css": ("styles.css", "text/css; charset=utf-8")}
                if path in assets:
                    filename, content_type = assets[path]
                    return self.send_bytes(200, (ROOT / "static" / filename).read_bytes(), content_type)
            elif self.command in ("POST", "PATCH", "DELETE"):
                data = self.read_json()
                if path == "/api/notifications" and self.command == "POST":
                    with inventory.connect() as db:
                        db.execute("BEGIN IMMEDIATE")
                        notifications.save_settings(db, data)
                    return self.send_json(200, {"ok": True})
                if path == "/api/notifications/low-stock" and self.command == "POST":
                    if not isinstance(data, dict) or set(data) != {"product_key", "enabled", "threshold"}:
                        raise notifications.NotificationError("Invalid low-stock settings.")
                    with inventory.connect() as db:
                        db.execute("BEGIN IMMEDIATE")
                        notifications.set_low_stock(db, data["product_key"],
                                                    {"enabled": data["enabled"], "threshold": data["threshold"]})
                    return self.send_json(200, {"ok": True})
                if path == "/api/notifications/test" and self.command == "POST":
                    if data != {}:
                        raise notifications.NotificationError("Invalid test request.")
                    with inventory.connect() as db:
                        recipients = notifications.addresses(notifications.get_settings(db)["recipients"])
                    if not recipients:
                        raise notifications.NotificationError("Add notification recipients first.")
                    if not smtp or not smtp.configured:
                        raise notifications.NotificationError("SMTP is not configured on the server.")
                    try:
                        smtp.send(recipients, "FoodStash test email", "FoodStash email notifications are configured.\n")
                    except (OSError, smtplib.SMTPException):
                        return self.send_json(502, {"error": "Test email failed. Check server SMTP configuration."})
                    return self.send_json(200, {"ok": True})
                if path == "/api/items" and self.command == "POST":
                    return self.send_json(201, {"item": inventory.add(data)})
                match = re.fullmatch(r"/api/items/([1-9][0-9]{0,17})(/consume)?", path)
                if match:
                    item_id = int(match[1])
                    result = None
                    if match[2] and self.command == "POST":
                        result = inventory.consume(item_id)
                    elif not match[2] and self.command == "DELETE":
                        result = inventory.delete(item_id)
                    elif not match[2] and self.command == "PATCH":
                        result = inventory.update(item_id, data)
                    if result is not None:
                        return self.send_json(200 if result else 404,
                                              {"ok": True} if result else {"error": "Batch no longer exists. Refresh the inventory."})
            self.send_json(404, {"error": "Not found."})

        def handle_request(self):
            try:
                self.dispatch()
            except ValidationError as exc:
                self.send_json(400, {"error": str(exc)})
            except notifications.NotificationError as exc:
                self.send_json(400, {"error": str(exc)})
            except LookupUnavailable as exc:
                self.send_json(502, {"error": str(exc)})
            except (sqlite3.Error, OSError):
                LOG.exception("Inventory request failed")
                self.send_json(503, {"error": "Inventory is unavailable. Check storage and server logs."})

        do_GET = handle_request
        do_POST = handle_request
        do_PATCH = handle_request
        do_DELETE = handle_request

        def log_message(self, fmt, *args):
            LOG.info(fmt, *args)

    return Handler


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    inventory = Inventory(os.environ.get("FOODSTASH_DB", str(ROOT / "data" / "foodstash.db")))
    smtp = notifications.SMTPConfig()
    worker = notifications.Worker(inventory, smtp)
    server = ThreadingHTTPServer(
        (os.environ.get("FOODSTASH_HOST", "0.0.0.0"), int(os.environ.get("PORT", "8080"))),
        make_handler(inventory, smtp),
    )
    worker.start()
    LOG.info("FoodStash %s listening on %s:%s", VERSION, *server.server_address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        worker.stop()
        server.server_close()


if __name__ == "__main__":
    main()
