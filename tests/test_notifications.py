import datetime as dt
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import foodstash
import notifications


def item(**overrides):
    return {"name": "Beans", "barcode": "12345678", "expires_on": "2027-01-03",
            "quantity": 3, "location": "", "notes": "", **overrides}


class NotificationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "inventory.db"
        self.stock = foodstash.Inventory(self.path)
        self.smtp = Mock(configured=True)
        self.worker = notifications.Worker(self.stock, self.smtp)

    def settings(self, **overrides):
        value = {"enabled": True, "recipients": "user@example.com", "time": "09:00", "lead_days": 3}
        value.update(overrides)
        with self.stock.connect() as db:
            notifications.save_settings(db, value)

    def test_schedule_persists_and_runs_once_per_local_day_after_time(self):
        self.settings()
        self.stock.add(item())
        self.worker.tick(dt.datetime(2027, 1, 1, 8, 59))
        self.smtp.send.assert_not_called()
        self.worker.tick(dt.datetime(2027, 1, 1, 9))
        self.assertEqual(1, self.smtp.send.call_count)
        self.assertIn("2027-01-03", self.smtp.send.call_args.args[2])
        self.worker = notifications.Worker(foodstash.Inventory(self.path), self.smtp)
        self.worker.tick(dt.datetime(2027, 1, 1, 23))
        self.assertEqual(1, self.smtp.send.call_count)
        self.worker.tick(dt.datetime(2027, 1, 2, 10))
        self.assertEqual(2, self.smtp.send.call_count)
        with self.stock.connect() as db:
            self.assertEqual("09:00", notifications.get_settings(db)["time"])

    def test_expiry_retry_after_delivery_failure_without_queuing_duplicate(self):
        self.settings()
        self.stock.add(item())
        self.smtp.send.side_effect = [OSError("offline"), None]
        with self.assertRaises(OSError):
            self.worker.tick(dt.datetime(2027, 1, 1, 9))
        self.worker.tick(dt.datetime(2027, 1, 1, 10))
        self.worker.tick(dt.datetime(2027, 1, 1, 11))
        self.assertEqual(2, self.smtp.send.call_count)

    def test_pending_delivery_uses_current_recipients_and_can_be_disabled(self):
        self.settings()
        self.stock.add(item())
        self.smtp.send.side_effect = OSError("offline")
        with self.assertRaises(OSError):
            self.worker.tick(dt.datetime(2027, 1, 1, 9))
        self.settings(recipients="new@example.com")
        self.smtp.send.side_effect = None
        self.worker.tick(dt.datetime(2027, 1, 1, 10))
        self.assertEqual(["new@example.com"], self.smtp.send.call_args.args[0])
        self.smtp.send.side_effect = OSError("offline")
        with self.assertRaises(OSError):
            self.worker.tick(dt.datetime(2027, 1, 2, 9))
        self.settings(enabled=False)
        self.smtp.send.side_effect = None
        self.worker.tick(dt.datetime(2027, 1, 2, 10))
        self.assertEqual(3, self.smtp.send.call_count)

    def test_threshold_aggregates_batches_rearms_and_keeps_barcodes_separate(self):
        self.settings(enabled=False)
        one = self.stock.add(item(quantity=2))
        two = self.stock.add(item(quantity=2, expires_on="2027-02-01"))
        self.stock.add(item(barcode="87654321", quantity=5))
        with self.stock.connect() as db:
            notifications.set_low_stock(db, "barcode:12345678", {"enabled": True, "threshold": 2})
        self.stock.consume(one["id"])
        self.stock.consume(one["id"])
        self.worker.tick(dt.datetime(2027, 1, 1, 9))
        self.worker.tick(dt.datetime(2027, 1, 1, 9))
        self.assertEqual(1, self.smtp.send.call_count)
        replacement = self.stock.add(item(quantity=3))
        self.stock.delete(two["id"])
        self.assertEqual(1, self.smtp.send.call_count)
        self.stock.consume(replacement["id"])
        self.worker.tick(dt.datetime(2027, 1, 1, 9))
        self.assertEqual(2, self.smtp.send.call_count)

    def test_manual_batch_reuse_does_not_inherit_removed_alert(self):
        self.settings(enabled=False)
        manual = self.stock.add(item(barcode="", quantity=1))
        with self.stock.connect() as db:
            notifications.set_low_stock(db, f"batch:{manual['id']}", {"enabled": True, "threshold": 0})
        self.stock.consume(manual["id"])
        replacement = self.stock.add(item(barcode="", name="Different", quantity=1))
        with self.stock.connect() as db:
            self.assertIsNone(db.execute("SELECT * FROM low_stock WHERE product_key=?",
                                         (f"batch:{replacement['id']}",)).fetchone())

    def test_validation(self):
        for value in ("not-email", "x@example.com\nBcc: other@example.com"):
            with self.assertRaises(notifications.NotificationError):
                self.settings(recipients=value)
        with self.assertRaises(notifications.NotificationError):
            self.settings(time="25:00")
        with self.stock.connect() as db:
            with self.assertRaises(notifications.NotificationError):
                notifications.set_low_stock(db, None, {"enabled": True, "threshold": 1})


class SMTPTests(unittest.TestCase):
    def test_starttls_and_file_secret(self):
        with tempfile.TemporaryDirectory() as directory:
            secret = Path(directory) / "password"
            secret.write_text("sensitive-password\n", encoding="utf-8")
            config = notifications.SMTPConfig({
                "FOODSTASH_SMTP_HOST": "smtp.example.com", "FOODSTASH_SMTP_PORT": "587",
                "FOODSTASH_SMTP_SENDER": "sender@example.com",
                "FOODSTASH_SMTP_USERNAME": "sender@example.com", "FOODSTASH_SMTP_PASSWORD_FILE": str(secret),
            })
            with patch("notifications.smtplib.SMTP") as smtp:
                client = smtp.return_value
                client.send_message.return_value = {}
                config.send(["recipient@example.com"], "Test", "Hello")
                client.starttls.assert_called_once()
                client.login.assert_called_once_with("sender@example.com", "sensitive-password")
                self.assertEqual("recipient@example.com", client.send_message.call_args.args[0]["To"])

    def test_invalid_configuration(self):
        with self.assertRaises(notifications.NotificationError):
            notifications.SMTPConfig({"FOODSTASH_SMTP_HOST": "example.com",
                                      "FOODSTASH_SMTP_SENDER": "bad"})


if __name__ == "__main__":
    unittest.main()
