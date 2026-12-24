"""Create or upgrade the Campaigns database before its service starts."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect

from . import models, postcard_models  # noqa: F401 (registers the tables)
from .db import Base, engine

root = Path(__file__).resolve().parents[1]
migrations = Config()
migrations.set_main_option("script_location", str(root / "alembic"))
if inspect(engine).has_table("postcard_batches"):
    command.upgrade(migrations, "head")
else:
    Base.metadata.create_all(engine)
    command.stamp(migrations, "head")
