"""Show how much of the Atlas free tier (512 MB) the database uses, and test a write.

uv run python atlas_usage.py
"""

import os
from datetime import UTC, datetime

from pymongo import MongoClient
from pymongo.errors import PyMongoError

from common import load_env_file

load_env_file()
db = MongoClient(os.environ["ATLAS_MONGODB_URI"])[os.environ.get("MONGODB_DB", "scholarql")]
s = db.command("dbStats")
mb = 1024 * 1024
print(
    f"data {s['dataSize'] / mb:.0f} MB, indexes {s['indexSize'] / mb:.0f} MB, "
    f"on disk {s.get('storageSize', 0) / mb:.0f} MB, total {s.get('totalSize', 0) / mb:.0f} MB"
)
for name in db.list_collection_names():
    c = db.command("collStats", name)
    print(
        f"  {name}: {c['count']} docs, {c['size'] / mb:.0f} MB data, "
        f"{c['totalIndexSize'] / mb:.0f} MB indexes"
    )
try:
    r = db.query_logs.insert_one(
        {
            "question": "write test",
            "route": "sql",
            "ok": True,
            "latency_ms": 0,
            "created_at": datetime.now(UTC),
        }
    )
    db.query_logs.delete_one({"_id": r.inserted_id})
    print("Write test: OK")
except PyMongoError as exc:
    print("Write test FAILED:", exc)
