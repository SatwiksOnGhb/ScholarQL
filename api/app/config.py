"""App settings, read from environment variables (and the repo-root .env for local dev).

Docker Compose sets these for the api container; see docker-compose.yml and .env.example.
"""

from functools import cached_property
from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# api/app/config.py -> repo root. In the container this resolves to / (no .env there; fine).
_ROOT_ENV = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=_ROOT_ENV, extra="ignore")

    app_env: Literal["dev", "prod"] = "dev"

    # Defaults match the Docker Compose ports, so running the API on the host just works.
    # The owner's connection: only a fallback for the two below. Production doesn't need it.
    database_url: str = "postgresql://scholarql:scholarql@localhost:5432/scholarql"
    # Public pages and B's generated SQL: the read-only role (db/roles/reader.sql)
    scholarql_database_url: str = (
        "postgresql://scholarql_reader:scholarql_reader@localhost:5432/scholarql"
    )
    # The Manage page: changes data only through functions (db/roles/editor.sql)
    editor_database_url: str = ""
    mongodb_uri: str = "mongodb://scholarql:scholarql@localhost:27017/?directConnection=true"
    mongodb_db: str = "scholarql"

    # Comma-separated list, e.g. "http://localhost:3000,https://scholarql-web.vercel.app"
    cors_origins: str = "http://localhost:3000"
    # Optional regex for origins that change per deploy, e.g. Vercel preview URLs:
    # "https://scholarql(-[a-z0-9-]+)?\.vercel\.app"
    cors_origin_regex: str | None = None

    # slowapi limit strings, per client IP
    rate_limit_default: str = "60/minute"
    rate_limit_heavy: str = "10/minute"  # LLM and embedding endpoints
    rate_limit_enabled: bool = True

    # Must match the model the embedding job used (jobs/common.py), or vectors won't compare
    embedding_model: str = "BAAI/bge-small-en-v1.5"
    # Shared with the jobs locally; the Docker image sets FASTEMBED_CACHE=/opt/fastembed
    fastembed_cache: str = str(Path.home() / ".cache" / "fastembed")

    @field_validator(
        "database_url",
        "scholarql_database_url",
        "editor_database_url",
        "mongodb_uri",
    )
    @classmethod
    def _strip(cls, v: str) -> str:
        # A trailing newline from a dashboard text box ends up inside the last option of the
        # URI ("w=majority\n"): MongoDB then does the write but reports it as failed
        return v.strip()

    @field_validator("cors_origin_regex")
    @classmethod
    def _strip_regex(cls, v: str | None) -> str | None:
        # Dashboard text boxes can leave a trailing newline, which breaks Starlette's fullmatch
        v = v.strip() if v else v
        return v or None

    @cached_property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


settings = Settings()
