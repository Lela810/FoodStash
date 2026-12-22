import concurrent.futures
import io
import json
from pathlib import Path
import tempfile
import sqlite3
import smtplib
import threading
import unittest
from unittest.mock import Mock, patch
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import foodstash


def item(**overrides):
    return {"name": "Chopped tomatoes", "barcode": "0001234567890",
            "expires_on": "2027-01-30", "quantity": 2, "location": "Shelf 2",
            "notes": "", **overrides}


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "inventory.db"
        self.stock = foodstash.Inventory(self.path)

    def test_separate_batches_and_expiry_order(self):
        first = self.stock.add(item())
        second = self.stock.add(item(expires_on="2026-12-10"))
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual([second["id"], first["id"]], [i["id"] for i in self.stock.list()])
        self.assertEqual("0001234567890", first["barcode"])

    def test_matching_barcode_and_date_adds_to_existing_batch(self):
        first = self.stock.add(item(quantity=2, notes="Original"))
        merged = self.stock.add(item(quantity=3, name="Another label", notes="New"))
        self.assertEqual(first["id"], merged["id"])
        self.assertEqual(5, merged["quantity"])
        self.assertEqual("Original", merged["notes"])
        other_date = self.stock.add(item(expires_on="2027-02-01"))
        other_barcode = self.stock.add(item(barcode="99999999"))
        manual1 = self.stock.add(item(barcode=""))
        manual2 = self.stock.add(item(barcode=""))
        self.assertEqual(5, len({first["id"], other_date["id"], other_barcode["id"], manual1["id"], manual2["id"]}))
        self.assertTrue(self.stock.consume(first["id"]))
        self.assertEqual(4, next(row["quantity"] for row in self.stock.list() if row["id"] == first["id"]))
        self.assertTrue(self.stock.delete(other_date["id"]))
        self.assertEqual(4, len(self.stock.list()))

    def test_edit_and_consume_keep_similar_names_with_different_barcodes_separate(self):
        first = self.stock.add(item(name="Rice - Farm", barcode="12345678"))
        second = self.stock.add(item(name="Rice - Farm", barcode="87654321"))
        self.stock.update(first["id"], item(name="Rice - New Farm", barcode="12345678"))
        self.assertEqual(first["id"], self.stock.add(item(name="Rice", barcode="12345678"))["id"])
        self.assertTrue(self.stock.consume(second["id"]))
        self.assertTrue(self.stock.delete(first["id"]))
        self.assertEqual([(second["id"], "87654321", 1)],
                         [(row["id"], row["barcode"], row["quantity"]) for row in self.stock.list()])

    def test_concurrent_additions_merge_and_quantity_limit_is_atomic(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: self.stock.add(item(quantity=1)), range(16)))
        self.assertEqual(1, len({row["id"] for row in results}))
        self.assertEqual(16, self.stock.list()[0]["quantity"])
        with self.assertRaises(foodstash.ValidationError):
            self.stock.add(item(quantity=9999))
        self.assertEqual(16, self.stock.list()[0]["quantity"])

    def test_existing_duplicate_batches_are_preserved(self):
        first = self.stock.add(item())
        with self.stock.connect() as db:
            db.execute("INSERT INTO items (name,barcode,expires_on,quantity,location,notes,image_url) VALUES (?,?,?,?,?,?,?)",
                       ("Older duplicate", first["barcode"], first["expires_on"], 4, "Other", "Keep", ""))
        self.stock.add(item(quantity=1))
        rows = self.stock.list()
        self.assertEqual([3, 4], [row["quantity"] for row in rows])
        self.assertEqual("Keep", rows[1]["notes"])

    def test_persistence_after_new_instance(self):
        self.stock.add(item(name="A <script> is plain text", package_size="6 x 330 ml"))
        self.assertEqual(self.stock.list(), foodstash.Inventory(self.path).list())

    def test_package_size_separates_batches_and_is_editable(self):
        first = self.stock.add(item(package_size=" 500 g "))
        second = self.stock.add(item(package_size="1 kg"))
        unspecified = self.stock.add(item())
        self.assertEqual(3, len({first["id"], second["id"], unspecified["id"]}))
        self.assertEqual(first["id"], self.stock.add(item(package_size="500 g"))["id"])
        self.assertTrue(self.stock.update(second["id"], item(package_size="2 kg")))
        self.assertEqual("2 kg", next(row["package_size"] for row in self.stock.list() if row["id"] == second["id"]))

    def test_edit_consume_delete(self):
        key = self.stock.add(item())["id"]
        self.assertTrue(self.stock.update(key, item(name="Beans", quantity=2)))
        self.assertEqual("Beans", self.stock.list()[0]["name"])
        self.assertTrue(self.stock.consume(key))
        self.assertEqual(1, self.stock.list()[0]["quantity"])
        self.assertTrue(self.stock.consume(key))
        self.assertFalse(self.stock.consume(key))
        key = self.stock.add(item())["id"]
        self.assertTrue(self.stock.delete(key))
        self.assertFalse(self.stock.delete(key))
        self.assertFalse(self.stock.update(key, item()))

    def test_concurrent_consumption(self):
        key = self.stock.add(item(quantity=1))["id"]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(self.stock.consume, [key, key]))
        self.assertEqual([False, True], sorted(results))
        self.assertEqual([], self.stock.list())

    def test_manual_product_without_barcode(self):
        self.assertEqual("", self.stock.add(item(barcode=""))["barcode"])

    def test_image_persistence_and_edit(self):
        image = "https://images.openfoodfacts.org/images/products/761/234/567/8901/front_de.3.400.jpg"
        row = self.stock.add(item(image_url=image))
        self.assertEqual(image, foodstash.Inventory(self.path).list()[0]["image_url"])
        self.stock.update(row["id"], item(image_url=image, quantity=3))
        self.assertEqual(image, self.stock.list()[0]["image_url"])
        self.stock.update(row["id"], item(barcode=""))
        self.assertEqual("", self.stock.list()[0]["image_url"])

    def test_existing_database_migration_preserves_stock(self):
        legacy = Path(self.temp.name) / "legacy.db"
        with sqlite3.connect(legacy) as db:
            db.execute("CREATE TABLE items (id INTEGER PRIMARY KEY,name TEXT,barcode TEXT,"
                       "expires_on TEXT,quantity INTEGER,location TEXT,notes TEXT,created_at TEXT)")
            db.execute("INSERT INTO items VALUES (42,'Rice','12345678','2027-01-01',3,'Cellar','','now')")
        db.close()
        migrated = foodstash.Inventory(legacy)
        row = migrated.list()[0]
        self.assertEqual((42, "Rice", 3, "", ""), (row["id"], row["name"], row["quantity"], row["image_url"], row["package_size"]))
        self.assertEqual(migrated.list(), foodstash.Inventory(legacy).list())

    def test_invalid_inputs_never_change_inventory(self):
        invalid = [item(name=" "), item(quantity=0), item(quantity=10000), item(quantity=True),
                   item(quantity=1.5), item(expires_on="2026-02-30"), item(expires_on="2026-2-2"),
                   item(barcode="../foo"), item(name=None), item(notes="x" * 501),
                   item(unexpected="field"), item(image_url=None), item(package_size=None), item(package_size="x" * 101),
                   item(image_url="https://evil.example/photo.jpg"),
                   item(barcode="", image_url="https://images.openfoodfacts.org/images/products/12345678/front.1.jpg"),
                   [], None]
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(foodstash.ValidationError):
                self.stock.add(data)
        self.assertEqual([], self.stock.list())


class LookupTests(unittest.TestCase):
    def response(self, payload):
        return io.BytesIO(json.dumps(payload).encode())

    @patch("foodstash.urlopen")
    def test_name_search_is_bounded_and_handles_missing_metadata(self, mocked):
        image = "https://images.openfoodfacts.org/images/products/12345678/front.1.jpg"
        mocked.return_value = self.response({"products": [
            {"code": "12345678", "product_name": "Rice", "brands": "Farm", "quantity": "1 kg",
             "image_url": image},
            {"code": "12345678", "product_name": "Duplicate"},
            {"product_name": "Uncoded", "image_url": image},
            {"code": "../bad", "product_name": "Invalid"},
            {"code": "87654321"},
        ]})
        results = foodstash.search_products("rice & milk")
        self.assertEqual(["Rice - Farm", "Uncoded"], [result["name"] for result in results])
        self.assertEqual(("12345678", "1 kg", image), tuple(results[0][key] for key in ("barcode", "size", "image_url")))
        self.assertEqual(("", ""), (results[1]["barcode"], results[1]["image_url"]))
        self.assertIn("search_terms=rice+%26+milk", mocked.call_args.args[0].full_url)

    @patch("foodstash.urlopen")
    def test_name_search_validation_and_service_errors(self, mocked):
        for query in ("", "a", "x" * 161):
            with self.assertRaises(foodstash.ValidationError):
                foodstash.search_products(query)
        mocked.assert_not_called()
        for response in [b"{}", b"not json", b"x" * 512_001]:
            mocked.return_value = io.BytesIO(response)
            with self.assertRaises(foodstash.LookupUnavailable):
                foodstash.search_products("rice")
        mocked.side_effect = URLError("offline")
        with self.assertRaises(foodstash.LookupUnavailable):
            foodstash.search_products("rice")

    @patch("foodstash.urlopen")
    def test_found(self, mocked):
        mocked.return_value = self.response({"status": 1, "product": {
            "product_name": "Tomatoes", "brands": "Brand", "quantity": "400 g"}})
        product = foodstash.lookup_product("0001234567890")
        self.assertEqual("Tomatoes - Brand", product["name"])
        self.assertEqual("400 g", product["size"])
        request = mocked.call_args.args[0]
        self.assertIn("/0001234567890.json", request.full_url)
        self.assertIn("FoodStash/", request.headers["User-agent"])
        self.assertIn("https://ch.openfoodfacts.org/", request.full_url)
        self.assertIn("cc=ch&lc=de", request.full_url)
        self.assertIn("selected_images", request.full_url)

    @patch("foodstash.urlopen")
    def test_package_size_fallbacks(self, mocked):
        for fields, expected in [
            ({"quantity": " 6 x 330 ml "}, "6 x 330 ml"),
            ({"quantity": "", "product_quantity": 1.5, "product_quantity_unit": "l"}, "1.5 l"),
            ({"product_quantity": 500}, ""),
            ({"quantity": None, "product_quantity": None, "product_quantity_unit": "g"}, ""),
            ({}, ""),
            ({"quantity": "x" * 101}, ""),
        ]:
            mocked.return_value = self.response({"status": 1, "product": {"product_name": "Food", **fields}})
            self.assertEqual(expected, foodstash.lookup_product("12345678")["size"])

    def test_product_title_brand_formatting(self):
        cases = [
            ("Tomatoes", "Brand", "Tomatoes - Brand"),
            ("Nutella", "Ferrero, Nutella", "Nutella - Ferrero"),
            ("MIGROS rice", "Migros, MIGROS", "MIGROS rice"),
            ("Brand-X beans", "Brand X", "Brand-X beans"),
            ("Brandish beans", "Brand", "Brandish beans - Brand"),
            ("Rice", "Brand, brand, ", "Rice - Brand"),
            ("Rice", None, "Rice"),
            ("Rice", "", "Rice"),
            ("x" * 160, "Brand", "x" * 160),
        ]
        for name, brands, expected in cases:
            with self.subTest(name=name, brands=brands):
                title = foodstash.product_title(name, brands)
                self.assertEqual(expected, title)
                self.assertLessEqual(len(title), 160)
                self.assertEqual(title, foodstash.product_title(title, brands))

    def test_brand_title_saved_without_rewriting_manual_names(self):
        with tempfile.TemporaryDirectory() as temp:
            inventory = foodstash.Inventory(Path(temp) / "stock.db")
            title = foodstash.product_title("Tomatoes", "Brand")
            generated = inventory.add(item(name=title))
            manual = inventory.add(item(name="My own tomatoes", barcode=""))
            self.assertEqual([title, "My own tomatoes"],
                             [next(row["name"] for row in inventory.list() if row["id"] == key)
                              for key in (generated["id"], manual["id"])])

    @patch("foodstash.urlopen")
    def test_localized_image_preference_and_fallback(self, mocked):
        base = "https://images.openfoodfacts.org/images/products/12345678/"
        for images, expected in [
            ({"de": base + "front_de.1.jpg", "fr": base + "front_fr.1.jpg"}, base + "front_de.1.jpg"),
            ({"fr": base + "front_fr.1.jpg", "it": base + "front_it.1.jpg"}, base + "front_fr.1.jpg"),
            ({"it": base + "front_it.1.jpg"}, base + "front_it.1.jpg"),
            ({}, base + "front.1.jpg"),
            ({"de": "https://evil.example/image.jpg"}, base + "front.1.jpg"),
        ]:
            mocked.return_value = self.response({"status": 1, "product": {
                "code": "12345678", "product_name": "Default", "product_name_de": "Swiss name",
                "selected_images": {"front": {"display": images}},
                "image_front_url": base + "front.1.jpg"}})
            product = foodstash.lookup_product("12345678")
            self.assertEqual(expected, product["image_url"])
            self.assertEqual("Swiss name", product["name"])

    @patch("foodstash.urlopen")
    def test_missing_and_unsafe_images_do_not_break_product(self, mocked):
        for image in [None, "", "http://images.openfoodfacts.org/images/products/12345678/front.jpg",
                      "https://images.openfoodfacts.org.evil.example/images/products/12345678/front.jpg",
                      "https://images.openfoodfacts.org/images/products/../secret.jpg"]:
            mocked.return_value = self.response({"status": 1, "product": {
                "product_name": "Food", "selected_images": None, "image_front_url": image}})
            self.assertEqual("", foodstash.lookup_product("12345678")["image_url"])

    @patch("foodstash.urlopen")
    def test_mismatched_product_is_rejected(self, mocked):
        mocked.return_value = self.response({"status": 1, "product": {
            "code": "87654321", "product_name": "Wrong product"}})
        with self.assertRaises(foodstash.LookupUnavailable):
            foodstash.lookup_product("12345678")

    @patch("foodstash.urlopen")
    def test_not_found_and_unnamed(self, mocked):
        for data in [{"status": 0}, {"status": 1, "product": {}}]:
            mocked.return_value = self.response(data)
            self.assertIsNone(foodstash.lookup_product("12345678"))
        mocked.side_effect = HTTPError("url", 404, "Not found", {}, None)
        self.assertIsNone(foodstash.lookup_product("12345678"))

    @patch("foodstash.urlopen")
    def test_service_errors_are_not_not_found(self, mocked):
        for failure in [URLError("offline"), TimeoutError(), HTTPError("url", 429, "Rate limited", {}, None)]:
            mocked.side_effect = failure
            with self.subTest(failure=failure), self.assertRaises(foodstash.LookupUnavailable):
                foodstash.lookup_product("12345678")

    @patch("foodstash.urlopen")
    def test_bad_upstream_response(self, mocked):
        for response in [b"not json", b"[]" , b"x" * 256_001]:
            mocked.return_value = io.BytesIO(response)
            with self.assertRaises(foodstash.LookupUnavailable):
                foodstash.lookup_product("12345678")

    @patch("foodstash.urlopen")
    def test_invalid_barcode_does_not_make_request(self, mocked):
        with self.assertRaises(foodstash.ValidationError):
            foodstash.lookup_product("../../etc")
        mocked.assert_not_called()


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.stock = foodstash.Inventory(Path(self.temp.name) / "data.db")
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), foodstash.make_handler(self.stock))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def request(self, path, method="GET", data=None, headers=None):
        body = None if data is None else json.dumps(data).encode()
        request = Request(self.base + path, data=body, method=method,
                          headers=headers or ({"Content-Type": "application/json"} if body else {}))
        try:
            response = urlopen(request, timeout=3)
        except HTTPError as exc:
            response = exc
        with response:
            return response.status, json.load(response)

    def test_http_crud_and_health(self):
        self.assertEqual(foodstash.VERSION, self.request("/api/health")[1]["version"])
        status, data = self.request("/api/items", "POST", item())
        self.assertEqual(201, status)
        key = data["item"]["id"]
        self.assertEqual(200, self.request(f"/api/items/{key}", "PATCH", item(name="Edited"))[0])
        self.assertEqual("Edited", self.request("/api/items")[1]["items"][0]["name"])
        self.assertEqual(200, self.request(f"/api/items/{key}/consume", "POST", {})[0])
        self.assertEqual(200, self.request(f"/api/items/{key}", "DELETE", {})[0])
        self.assertEqual(404, self.request(f"/api/items/{key}", "PATCH", item())[0])
        self.assertEqual([], self.request("/api/items")[1]["items"])

    def test_notification_settings_are_persistent_redacted_and_testable(self):
        smtp = Mock(configured=True, security="starttls", password="private-password")
        self.server.RequestHandlerClass = foodstash.make_handler(self.stock, smtp)
        settings = {"enabled": True, "recipients": "user@example.com", "time": "10:30", "lead_days": 5}
        self.assertEqual(200, self.request("/api/notifications", "POST", settings)[0])
        status, response = self.request("/api/notifications")
        self.assertEqual(200, status)
        self.assertEqual(settings, response["settings"])
        self.assertNotIn("private-password", json.dumps(response))
        self.assertEqual(200, self.request("/api/notifications/test", "POST", {})[0])
        smtp.send.assert_called_once()
        smtp.send.side_effect = smtplib.SMTPException("private-password")
        status, response = self.request("/api/notifications/test", "POST", {})
        self.assertEqual(502, status)
        self.assertNotIn("private-password", json.dumps(response))
        self.assertEqual(settings, self.request("/api/notifications")[1]["settings"])
        self.assertEqual(400, self.request("/api/notifications", "POST", {**settings, "time": "25:00"})[0])
        self.assertEqual(settings, self.request("/api/notifications")[1]["settings"])

    def test_http_add_merges_and_rejects_batch_overflow(self):
        first = self.request("/api/items", "POST", item(quantity=9998))[1]["item"]
        status, data = self.request("/api/items", "POST", item(quantity=1))
        self.assertEqual((201, first["id"], 9999), (status, data["item"]["id"], data["item"]["quantity"]))
        status, data = self.request("/api/items", "POST", item(quantity=1))
        self.assertEqual(400, status)
        self.assertIn("cannot exceed 9999", data["error"])
        self.assertEqual(9999, self.request("/api/items")[1]["items"][0]["quantity"])

    def test_assets_and_unknown_paths(self):
        for path in ["/", "/app.js", "/theme.js", "/styles.css"]:
            with urlopen(self.base + path) as response:
                self.assertEqual(200, response.status)
                self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])
        self.assertEqual(404, self.request("/../VERSION")[0])

    def test_validation_and_cross_origin(self):
        self.assertEqual(400, self.request("/api/items", "POST", item(quantity=0))[0])
        self.assertEqual(400, self.request("/api/items", "POST", item(), {
            "Content-Type": "application/json", "Origin": "https://untrusted.example"})[0])
        self.assertEqual(400, self.request("/api/items", "POST", item(), {
            "Content-Type": "text/plain"})[0])
        self.assertEqual([], self.stock.list())

    @patch("foodstash.lookup_product")
    def test_lookup_states_and_manual_fallback(self, lookup):
        lookup.return_value = {"name": "Tomatoes"}
        self.assertEqual("Tomatoes", self.request("/api/products/12345678")[1]["product"]["name"])
        lookup.return_value = None
        self.assertIsNone(self.request("/api/products/12345678")[1]["product"])
        lookup.side_effect = foodstash.LookupUnavailable("Offline. Enter manually.")
        self.assertEqual(502, self.request("/api/products/12345678")[0])
        self.assertEqual(201, self.request("/api/items", "POST", item(barcode=""))[0])

    @patch("foodstash.search_products")
    def test_name_search_endpoint(self, search):
        search.return_value = [{"name": "Rice", "barcode": "12345678"}]
        self.assertEqual("Rice", self.request("/api/product-search?q=rice")[1]["products"][0]["name"])
        search.assert_called_once_with("rice")
        search.side_effect = foodstash.LookupUnavailable("Offline")
        self.assertEqual(502, self.request("/api/product-search?q=rice")[0])
