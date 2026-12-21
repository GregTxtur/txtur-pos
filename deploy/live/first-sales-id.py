"""Start a new, empty live registry at Sales ID 100001. Does nothing once an ID has been issued."""
import sqlite3
import sys

with sqlite3.connect(sys.argv[1], timeout=10) as db:
    db.execute("""INSERT INTO sqlite_sequence(name, seq) SELECT 'sales_reference', 100000
                  WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='sales_reference')""")
