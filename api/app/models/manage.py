"""Shapes for the Manage page: signing in, adding, editing and removing papers, and sorting
out authors who share a name."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.models.fields import ArxivId, Doi, FilledText, Orcid, Text, Title, Year


class LoginRequest(BaseModel):
    username: Text = Field(min_length=1, max_length=60)
    password: Text = Field(min_length=1, max_length=200)


class LoginResponse(BaseModel):
    token: str = Field(description="Send as `Authorization: Bearer <token>`")
    expires_at: datetime
    username: str
    display_name: str
    role: Literal["editor", "admin"]


class AuthorMatch(BaseModel):
    """One author record, with what's needed to tell it from others with the same name."""

    author_id: str
    name: str
    orcid: str | None = None
    institution_name: str | None = Field(None, description="On their most recent paper")
    paper_count: int
    latest_paper: str | None = None


class AuthorMatches(BaseModel):
    authors: list[AuthorMatch]


class Option(BaseModel):
    id: str
    name: str
    paper_count: int


class Options(BaseModel):
    options: list[Option]


def _check_named(authors: list) -> list:
    for author in authors:
        if not author.author_id and not (author.name and author.name.strip()):
            raise ValueError("Every author needs an author_id or a name")
    return authors


class NewAuthor(BaseModel):
    """An existing author (author_id), or a new one (name)."""

    author_id: str | None = Field(None, max_length=64)
    name: FilledText | None = Field(None, min_length=2, max_length=200)
    orcid: Orcid | None = None
    institution_id: str | None = Field(None, max_length=64)
    confirm_new: bool = Field(
        False, description="This is a different person from the existing authors with this name"
    )


class PaperCreate(BaseModel):
    title: Title
    year: Year
    authors: list[NewAuthor] = Field(min_length=1, max_length=100, description="In byline order")
    venue_id: str | None = Field(None, max_length=64)
    topic_ids: list[str] = Field(default_factory=list, max_length=20)
    cites: list[str] = Field(
        default_factory=list, max_length=200, description="IDs of papers in the corpus it cites"
    )
    arxiv_id: ArxivId | None = None
    doi: Doi | None = None
    abstract: Text | None = Field(None, max_length=5000)
    confirm_duplicate: bool = Field(
        False, description="Add it even though a paper with this title and year is already here"
    )

    @field_validator("authors")
    @classmethod
    def _authors(cls, v: list[NewAuthor]) -> list[NewAuthor]:
        return _check_named(v)


class Ref(BaseModel):
    id: str
    name: str


class EditableAuthor(BaseModel):
    author: AuthorMatch
    institutions: list[Ref] = Field(description="On this paper")


class EditablePaper(BaseModel):
    """Everything about a paper that can be edited, complete, to fill the edit form."""

    paper_id: str
    title: str
    year: int | None = None
    venue: Ref | None = None
    abstract: str | None = None
    authors: list[EditableAuthor]
    topics: list[Ref]
    cites: list[Ref]


class BylineAuthor(BaseModel):
    """An author who exists (author_id), or a new one (name), in an edited byline."""

    author_id: str | None = Field(None, max_length=64)
    name: FilledText | None = Field(None, min_length=2, max_length=200)
    orcid: Orcid | None = None
    institution_ids: list[str] | None = Field(
        None, max_length=30, description="Leave out to keep the current ones"
    )
    confirm_new: bool = False


class PaperUpdate(BaseModel):
    """Only the fields that are sent are changed. A list replaces the old one."""

    title: Title | None = None
    year: Year | None = None
    venue_id: str | None = Field(None, max_length=64, description="null = no venue")
    abstract: Text | None = Field(None, max_length=5000)
    authors: list[BylineAuthor] | None = Field(None, min_length=1, max_length=200)
    topic_ids: list[str] | None = Field(None, max_length=50)
    cites: list[str] | None = Field(
        None, max_length=500, description="IDs of papers in the corpus it cites"
    )

    @field_validator("authors")
    @classmethod
    def _authors(cls, v: list[BylineAuthor] | None) -> list[BylineAuthor] | None:
        return _check_named(v) if v else v


class PaperChange(BaseModel):
    paper_id: str
    title: str
    search_updated: bool = Field(
        description="False if PostgreSQL was changed but MongoDB couldn't be reached"
    )
    authors_removed: int = Field(0, description="Authors who had no other papers")


class RemovedPaper(BaseModel):
    paper_id: str
    title: str
    removed_at: datetime


class RemovedPapers(BaseModel):
    papers: list[RemovedPaper]


class PaperEdit(BaseModel):
    edit_id: int
    paper_id: str
    title: str
    changes: list[str] = Field(description='What changed, e.g. "Year: 2023 → 2022"')
    edited_at: datetime
    can_undo: bool = Field(description="False if the paper was edited again later")
    made_by: str | None = Field(description="For admins; null before accounts existed")


class PaperEdits(BaseModel):
    edits: list[PaperEdit]


class DuplicatePair(BaseModel):
    a: AuthorMatch
    b: AuthorMatch
    same_orcid: bool = Field(description="Strong evidence; a shared name alone is weak")
    shared_coauthors: int
    shared_institutions: int


class DuplicatePairs(BaseModel):
    pairs: list[DuplicatePair]
    total: int


class Account(BaseModel):
    """Whoever is signed in."""

    account_id: int
    username: str
    display_name: str
    role: Literal["editor", "admin"]


class AccountRow(Account):
    is_active: bool
    created_at: datetime
    last_sign_in: datetime | None


class Accounts(BaseModel):
    accounts: list[AccountRow]


class AccountCreate(BaseModel):
    username: FilledText = Field(min_length=2, max_length=30)
    display_name: FilledText = Field(min_length=1, max_length=60)
    role: Literal["editor", "admin"] = "editor"
    password: Text = Field(min_length=10, max_length=72)


class AccountUpdate(BaseModel):
    """Only what should change."""

    role: Literal["editor", "admin"] | None = None
    is_active: bool | None = None
    password: Text | None = Field(None, min_length=10, max_length=72)


class PasswordChange(BaseModel):
    old_password: Text = Field(max_length=200)
    new_password: Text = Field(min_length=10, max_length=72)


class HiddenPaper(BaseModel):
    paper_id: str
    title: str
    hidden_at: datetime


class HiddenPapers(BaseModel):
    papers: list[HiddenPaper]


ActivityKind = Literal[
    "added",
    "changed",
    "removed",
    "hidden",
    "shown",
    "merged",
    "unmerged",
    "account",
    "signed_in",
    "sign_in_failed",
    "bulk_load",
]


class Activity(BaseModel):
    """One transaction in the audit log."""

    transaction_id: int
    changed_at: datetime
    db_role: str = Field(description="The PostgreSQL role that made the change")
    account_name: str | None = Field(description="Who was signed in; null before accounts existed")
    subject: str = Field(description="The paper, author or account it was about")
    kind: ActivityKind = Field(description="What happened, taken as a whole")
    changes: list[str] = Field(description='The kinds of rows touched, e.g. "topics"')
    row_count: int


class ActivityLog(BaseModel):
    activity: list[Activity]


class MergeRequest(BaseModel):
    keep_id: str = Field(max_length=64)
    remove_id: str = Field(max_length=64)
    reason: Text | None = Field(None, max_length=300)


class Merge(BaseModel):
    merge_id: int
    kept_id: str
    kept_name: str
    removed_id: str
    removed_name: str
    papers_moved: int
    merged_at: datetime


class Merges(BaseModel):
    merges: list[Merge]


class MergeChange(BaseModel):
    merge_id: int
    search_updated: bool
