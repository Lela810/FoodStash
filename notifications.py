"""Server-managed SMTP delivery and persistent notification state."""

import datetime as dt
from email.message import EmailMessage
from email.utils import parseaddr
import os
import re
import smtplib
import sqlite3
import ssl
import threading


class NotificationError(ValueError):
    pass


def addresses(value):
    if not isinstance(value, str) or len(value) > 2000:
        raise NotificationError("Enter valid email addresses separated by commas.")
    result = []
    for part in value.split(","):
        address = part.strip()
        if not address:
            continue
        if (len(address) > 254 or parseaddr(address)[1] != address
                or not re.fullmatch(r"[^@\s,<>]+@[^@\s,<>]+\.[^@\s,<>]+", address)):
            raise NotificationError("Enter valid email addresses separated by commas.")
        if address not in result:
            result.append(address)
    if len(result) > 20:
        raise NotificationError("At most 20 recipients are allowed.")
    return result


class SMTPConfig:
    def __init__(self, environ=None):
        env = os.environ if environ is None else environ
        self.host = env.get("FOODSTASH_SMTP_HOST", "").strip()
        self.security = env.get("FOODSTASH_SMTP_SECURITY", "starttls").lower()
        self.username = env.get("FOODSTASH_SMTP_USERNAME", "")
        self.password = env.get("FOODSTASH_SMTP_PASSWORD", "")
        password_file = env.get("FOODSTASH_SMTP_PASSWORD_FILE", "")
        if password_file:
            if self.password:
                raise NotificationError("Configure only one SMTP password source.")
            with open(password_file, encoding="utf-8") as secret:
                self.password = secret.read().rstrip("\r\n")
        try:
            self.port = int(env.get("FOODSTASH_SMTP_PORT", "587"))
        except ValueError as exc:
            raise NotificationError("Invalid SMTP port.") from exc
        sender = env.get("FOODSTASH_SMTP_SENDER", "").strip()
        self.sender = addresses(sender)
        if not self.host:
            if any((self.username, self.password, sender)):
                raise NotificationError("SMTP host is required.")
            return
        if ("\r" in self.host or "\n" in self.host or len(self.host) > 253
                or not 1 <= self.port <= 65535
                or self.security not in ("starttls", "tls", "plain")
                or len(self.sender) != 1
                or bool(self.username) != bool(self.password)):
            raise NotificationError("Invalid server SMTP configuration.")
        self.sender = self.sender[0]

    @property
    def configured(self):
        return bool(self.host)

    def send(self, recipients, subject, body):
        if not self.configured:
            raise NotificationError("SMTP is not configured on the server.")
        message = EmailMessage()
        message["From"] = self.sender
        message["To"] = ", ".join(recipients)
        message["Subject"] = subject
        message.set_content(body)
        context = ssl.create_default_context()
        if self.security == "tls":
            client = smtplib.SMTP_SSL(self.host, self.port, timeout=15, context=context)
        else:
            client = smtplib.SMTP(self.host, self.port, timeout=15)
        with client:
            if self.security == "starttls":
                client.starttls(context=context)
            if self.username:
                client.login(self.username, self.password)
            if client.send_message(message):
                raise NotificationError("Some SMTP recipients were rejected.")


def setup(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS notification_settings (
            id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL,
            recipients TEXT NOT NULL, time TEXT NOT NULL, lead_days INTEGER NOT NULL,
            last_expiry_date TEXT NOT NULL
        );
        INSERT OR IGNORE INTO notification_settings VALUES (1, 0, '', '09:00', 7, '');
        CREATE TABLE IF NOT EXISTS low_stock (
            product_key TEXT PRIMARY KEY, label TEXT NOT NULL,
            enabled INTEGER NOT NULL, threshold INTEGER NOT NULL, below INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS notification_queue (
            id INTEGER PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL,
            kind TEXT NOT NULL, product_key TEXT NOT NULL
        );
    """)


def get_settings(db):
    row = db.execute("SELECT enabled, recipients, time, lead_days FROM notification_settings WHERE id=1").fetchone()
    return {"enabled": bool(row["enabled"]), "recipients": row["recipients"],
            "time": row["time"], "lead_days": row["lead_days"]}


def save_settings(db, data):
    if not isinstance(data, dict) or set(data) != {"enabled", "recipients", "time", "lead_days"}:
        raise NotificationError("Invalid notification settings.")
    enabled, recipients, time, days = (data[key] for key in ("enabled", "recipients", "time", "lead_days"))
    if (type(enabled) is not bool or not isinstance(time, str)
            or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", time)
            or type(days) is not int or not 0 <= days <= 365):
        raise NotificationError("Choose a valid daily time and lead time from 0 to 365 days.")
    recipients = addresses(recipients)
    if enabled and not recipients:
        raise NotificationError("Add at least one recipient.")
    db.execute("UPDATE notification_settings SET enabled=?, recipients=?, time=?, lead_days=? WHERE id=1",
               (enabled, ", ".join(recipients), time, days))
    if not enabled:
        db.execute("DELETE FROM notification_queue WHERE kind='expiry'")


def product_key(item):
    return "barcode:" + item["barcode"] if item["barcode"] else "batch:" + str(item["id"])


def stock_count(db, key):
    kind, value = key.split(":", 1)
    if kind == "barcode":
        return db.execute("SELECT COALESCE(SUM(quantity), 0) FROM items WHERE barcode=?", (value,)).fetchone()[0]
    return db.execute("SELECT COALESCE(SUM(quantity), 0) FROM items WHERE id=? AND barcode=''", (value,)).fetchone()[0]


def queue(db, subject, body, kind, product_key=""):
    recipients = get_settings(db)["recipients"]
    if not addresses(recipients):
        return False
    db.execute("INSERT INTO notification_queue(subject,body,kind,product_key) VALUES (?,?,?,?)",
               (subject, body, kind, product_key))
    return True


def refresh_stock(db):
    for row in db.execute("SELECT * FROM low_stock").fetchall():
        count = stock_count(db, row["product_key"])
        below = count <= row["threshold"]
        if row["enabled"] and below and not row["below"]:
            if not queue(db, "FoodStash low stock",
                         f"{row['label']}: {count} remaining (threshold {row['threshold']}).\n",
                         "low_stock", row["product_key"]):
                continue
        db.execute("UPDATE low_stock SET below=? WHERE product_key=?", (below, row["product_key"]))


def set_low_stock(db, key, data):
    if (not isinstance(key, str)
            or not re.fullmatch(r"(?:barcode:[0-9]{4,32}|batch:[1-9][0-9]{0,17})", key)
            or not isinstance(data, dict) or set(data) != {"enabled", "threshold"}
            or type(data["enabled"]) is not bool or type(data["threshold"]) is not int
            or not 0 <= data["threshold"] <= 9999):
        raise NotificationError("Invalid low-stock settings.")
    if key.startswith("barcode:"):
        item = db.execute("SELECT * FROM items WHERE barcode=? ORDER BY id LIMIT 1", (key[8:],)).fetchone()
    else:
        item = db.execute("SELECT * FROM items WHERE id=? AND barcode=''", (key[6:],)).fetchone()
    if item is None:
        raise NotificationError("Product no longer exists.")
    if data["enabled"] and not addresses(get_settings(db)["recipients"]):
        raise NotificationError("Add notification recipients first.")
    existing = db.execute("SELECT * FROM low_stock WHERE product_key=?", (key,)).fetchone()
    below = bool(existing["below"]) if existing and existing["enabled"] else False
    db.execute("""INSERT INTO low_stock(product_key,label,enabled,threshold,below) VALUES (?,?,?,?,?)
                  ON CONFLICT(product_key) DO UPDATE SET label=excluded.label,enabled=excluded.enabled,
                  threshold=excluded.threshold,below=excluded.below""",
               (key, item["name"], data["enabled"], data["threshold"], below))
    if not data["enabled"]:
        db.execute("DELETE FROM notification_queue WHERE kind='low_stock' AND product_key=?", (key,))
    refresh_stock(db)


def schedule_expiry(db, now):
    row = db.execute("SELECT * FROM notification_settings WHERE id=1").fetchone()
    today = now.date().isoformat()
    if not row["enabled"] or now.strftime("%H:%M") < row["time"] or row["last_expiry_date"] >= today:
        return
    cutoff = (now.date() + dt.timedelta(days=row["lead_days"])).isoformat()
    items = db.execute("SELECT name, expires_on, quantity FROM items WHERE expires_on BETWEEN ? AND ? "
                       "ORDER BY expires_on, id", (today, cutoff)).fetchall()
    if items:
        body = "Upcoming expiry dates:\n\n" + "".join(
            f"{item['expires_on']}: {item['name']} ({item['quantity']})\n" for item in items)
        if not queue(db, "FoodStash expiry reminder", body, "expiry"):
            return
    db.execute("UPDATE notification_settings SET last_expiry_date=? WHERE id=1", (today,))


class Worker:
    def __init__(self, inventory, smtp):
        self.inventory = inventory
        self.smtp = smtp
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self.run, name="notifications", daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        self.thread.join(timeout=20)

    def run(self):
        while not self.stop_event.is_set():
            try:
                self.tick()
            except (NotificationError, sqlite3.Error, OSError, smtplib.SMTPException):
                # SMTP failures may contain provider responses or message content.
                import logging
                logging.getLogger("foodstash").error("Notification delivery failed; will retry.")
            self.stop_event.wait(60)

    def tick(self, now=None):
        if not self.smtp.configured:
            return
        with self.inventory.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            schedule_expiry(db, now or dt.datetime.now())
            refresh_stock(db)
            pending = db.execute("SELECT * FROM notification_queue ORDER BY id LIMIT 1").fetchone()
            recipients = addresses(get_settings(db)["recipients"])
        if pending and recipients:
            self.smtp.send(recipients, pending["subject"], pending["body"])
            with self.inventory.connect() as db:
                db.execute("DELETE FROM notification_queue WHERE id=?", (pending["id"],))
