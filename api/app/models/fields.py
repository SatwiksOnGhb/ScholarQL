"""Input types shared by the request models, with messages a person can act on.

The same rules are in web/lib/validate.ts (checked while typing) and, where they are about the
data itself, in PostgreSQL (db/migrations/20261229000600_validation.sql).
"""

import re
from datetime import UTC, datetime
from typing import Annotated

from pydantic import AfterValidator, Field
from pydantic_core import PydanticCustomError

ORCID = re.compile(r"\d{4}-\d{4}-\d{4}-\d{3}[\dX]")
ARXIV_ID = re.compile(r"(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?/\d{7})")
DOI = re.compile(r"10\.\d{4,9}/\S+")
# Characters nobody can see and PostgreSQL may refuse. Tabs and line breaks are fine.
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
FIRST_YEAR = 1900


def _error(message: str) -> PydanticCustomError:
    return PydanticCustomError("invalid_value", message)  # type: ignore[arg-type]


def _clean(v: str) -> str:
    if _CONTROL.search(v):
        raise _error("This contains an invisible character. Type it again instead of pasting it")
    return v


def _not_blank(v: str) -> str:
    v = _clean(v).strip()
    if not v:
        raise _error("This can't be blank")
    return v


def _title(v: str) -> str:
    v = " ".join(_clean(v).split())
    if len(v) < 3:
        raise _error("A title needs at least 3 characters")
    return v


def orcid_is_valid(v: str) -> bool:
    """The last character is a check digit over the other 15 (ISO 7064 MOD 11-2)."""
    if not ORCID.fullmatch(v):
        return False
    total = 0
    for digit in v.replace("-", "")[:-1]:
        total = (total + int(digit)) * 2
    expected = (12 - total % 11) % 11
    return v[-1] == ("X" if expected == 10 else str(expected))


def _orcid(v: str) -> str:
    if not ORCID.fullmatch(v):
        raise _error("An ORCID looks like 0000-0002-1825-0097")
    if not orcid_is_valid(v):
        raise _error("This ORCID has a typing mistake: its last digit doesn't fit the others")
    return v


def _arxiv_id(v: str) -> str:
    if not ARXIV_ID.fullmatch(v):
        raise _error("An arXiv ID looks like 2305.14314")
    return v


def _doi(v: str) -> str:
    if not DOI.fullmatch(_clean(v)):
        raise _error("A DOI starts with 10. and has a slash, like 10.1000/xyz123")
    return v


def _year(v: int) -> int:
    last = datetime.now(UTC).year + 1
    if not FIRST_YEAR <= v <= last:
        raise _error(f"The year must be between {FIRST_YEAR} and {last}")
    return v


Text = Annotated[str, AfterValidator(_clean)]
FilledText = Annotated[str, AfterValidator(_not_blank)]
Title = Annotated[str, Field(max_length=500), AfterValidator(_title)]
Orcid = Annotated[str, AfterValidator(_orcid)]
ArxivId = Annotated[str, AfterValidator(_arxiv_id)]
Doi = Annotated[str, Field(max_length=200), AfterValidator(_doi)]
Year = Annotated[int, AfterValidator(_year)]
