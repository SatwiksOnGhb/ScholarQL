# Database features: ACID, indexes, B+ trees, adding/removing papers, author names, security

Measured on the full corpus (49,478 papers, 116,399 authors) on a local PostgreSQL 17.

## 1. Adding and removing papers

The **Manage** page (`/manage`) adds, edits, removes and restores papers. It needs an account
(section 7).

- Signing in returns a token that expires after 2 hours. The password is never stored in the
  browser. Sign-in is limited to 10 tries a minute.
- `add_paper()` and `remove_paper()` are single SQL functions, so a paper with its authors,
  affiliations, topics and citations is saved completely or not at all.
- `edit_paper()` changes any part of a paper in one transaction: title, year, venue, authors and
  their order, institutions, topics and citations. If one part is refused (an unknown author, a
  paper citing itself), nothing changes. The paper keeps its ID, and rows that stay are not
  touched. Papers edited by hand are listed in `edited_paper`, so loading the harvest file again
  doesn't overwrite them.
- Each edit is saved in `paper_edit` with the values before and after it, in the same transaction.
  **History** shows what changed, and `undo_paper_edit()` puts it back, including deleted
  authors and topic scores. Later edits of the same paper have to be undone first.
- A removed paper is kept as JSON in `removed_paper`, so `restore_paper()` can put it back with
  every citation. Authors with no other paper go and come back with it.
- **Two databases:** PostgreSQL commits first and is the source of truth; then MongoDB gets the
  new embedding and author profiles. There is no transaction across both. If MongoDB is down,
  the change stands, the page says so, and saving again repairs it.
- PageRank is not recalculated after each change (it depends on every paper). Citation counts
  and the trends chart are.

## 2. ACID

Run it: `uv run --project pipeline python db/demos/acid.py` (add `--crash` for the last test).

| Property | What the demo shows |
|---|---|
| Atomicity | An add that fails on its last step leaves nothing behind |
| Consistency | Bad years, empty titles and self-citations are refused; a trigger keeps citation counts right |
| Isolation | No dirty reads; two sessions citing one paper don't lose an update; write skew happens under REPEATABLE READ and is stopped under SERIALIZABLE |
| Durability | The write-ahead log is on disk before COMMIT returns; with `--crash` the server is killed and the committed paper is still there |

`--crash` kills the local Docker PostgreSQL and starts it again. Don't run it during a demo of
the website.

## 3. Index optimization

`uv run --project pipeline python db/bench/index_optimization.py` (locks the tables while it
runs, so local only). Median times; one page = 8 KB.

| Question | Before | After | Faster | Pages read |
|---|---:|---:|---:|---:|
| Find a paper by its title | 22.78 ms | 0.07 ms | 304x | 1,259 → 4 |
| Papers by an author's name | 21.20 ms | 0.30 ms | 70x | 1,560 → 443 |
| Co-authors of an author | 22.33 ms | 1.33 ms | 17x | 3,496 → 2,379 |
| Papers tagged with a topic | 15.96 ms | 1.13 ms | 14x | 3,551 → 1,489 |
| Authors at an institution | 15.77 ms | 1.08 ms | 15x | 3,590 → 2,049 |
| Authors sharing a name | 168.20 ms | 0.07 ms | 2,243x | 1,163 → 46 |
| Author by ORCID | 4.33 ms | 0.06 ms | 74x | 1,163 → 4 |

- **Expression indexes.** The Ask page writes `lower(title) = lower('...')`. An ordinary index
  on `title` can't answer that; an index on `lower(title)` can.
- **Foreign keys.** PostgreSQL does not index foreign keys by itself. Three had no index
  (`paper_topic.topic_id`, `author_affiliation.institution_id`, `topic.parent_topic_id`).
- **Two indexes removed** (10.7 MB): `citation_citing_idx` and `authorship_paper_order_idx`
  repeated what the primary key and a UNIQUE constraint already index.
- **The cost:** every index makes writes a little slower and takes space. A compact copy of the
  database went from 179 MB to 228 MB, including the ORCIDs and new tables.

## 4. B+ trees

PostgreSQL's default index is a B+ tree. `db/demos/bplus_tree.py` reads the real pages of one:

- `paper_title_lower_idx` has 3 levels: 1 root, 11 inner pages, 626 leaves, for 49,478 titles.
  A balanced binary tree would need about 16 steps.
- Every leaf links to the next. The demo follows all 626 links in key order. That is what makes
  range searches and sorted output cheap.
- An exact title takes 4 page reads: root, inner, leaf, then the row.

Run it: `uv run --project pipeline python db/demos/bplus_tree.py`

## 5. Author names

5,478 names are shared by more than one author record, 15,986 records in all. "Yang Liu" alone
has 43. A name can't identify a person, so:

- Authors are keyed by ID, and the site shows ORCID, institution, paper count and latest paper
  to tell them apart. The paper page says "1 of 43 authors with this name".
- `author_name_key()` ignores accents, case and punctuation, so "Wěi Zhāng" matches "Wei Zhang".
- Adding a paper with a name that exists asks **which person it is**, or whether it's a new one.
- **Duplicates:** 344 pairs of records share an ORCID, so they are probably one person. The
  Manage page merges them, and every merge can be undone.
- **Never merged automatically.** Where both records have an ORCID, the same name + a shared
  co-author + a shared institution was the same person only 5.4% of the time.
- The database refuses to merge two authors who wrote a paper together or have different ORCIDs.

## 6. Database security

Run it: `uv run --project pipeline python db/demos/security.py`. It attacks the database as each
role and shows PostgreSQL refusing. Everything is in `db/migrations/20261229000400_security.sql`.

| Topic | How |
|---|---|
| Authentication | Three logins with their own passwords. The website never uses the owner's |
| Authorization | `apply_role_grants()` is the one list of what each role may do |
| Views | `public_paper` leaves out internal columns; `recent_activity` summarises the audit log |
| Row-level security | A policy on 5 tables hides a paper from everyone but admins, whatever the query says |
| Auditing | Triggers on 9 tables write `audit_log`: person, login, time, action, old and new values |
| Integrity | Keys, `CHECK`s, triggers and transactions (section 2) |
| SQL injection | Values are parameters; generated SQL is parsed, then run by the read-only role |

| Role | Used by | May do |
|---|---|---|
| owner | migrations, data loading | everything |
| `scholarql_reader` | public pages, generated SQL | `SELECT` on 9 tables and 3 views, visible papers only |
| `scholarql_editor` | Manage page | reads everything it shows; writes only by calling functions, which check the account |

- **Changes only through functions.** The editor has no `INSERT`, `UPDATE` or `DELETE` on any
  table. The functions are `SECURITY DEFINER` with a fixed `search_path`, so they do the writing
  after their own checks, and the checks can't be skipped.
- **Two kinds of view.** `public_paper` is `security_invoker`, so row-level security still applies
  through it. `recent_activity` runs as its owner on purpose: the editor may read the summary but
  not `audit_log`.
- **The audit log is append-only.** Triggers refuse `UPDATE`, `DELETE` and `TRUNCATE`, for the owner
  too. The owner could still drop those triggers, which is why the website doesn't log in as one.
- **Bulk loads** are one entry, not a million. Only the owner can switch that on.
- **MongoDB has no row-level security**, so hiding a paper also takes its text and vector out of
  MongoDB. The text is kept in `hidden_paper` until the paper is shown again. Search also drops
  any result PostgreSQL doesn't return.

Limits, to be open about:

- **It costs some speed.** On 49,773 synthetic papers most public queries took 1 to 2 times as
  long. Finding a paper by title went from 0.4 to 49 ms, and by part of a title from 5 to 66 ms:
  PostgreSQL won't use an index on `lower(title)` or `ILIKE` before the policy has run, because
  those functions could leak hidden values. The timings in section 3 are for the owner, whom
  policies don't restrict.
- The reader can call `hidden_papers()`, which gives the IDs (not titles) of hidden papers. The
  policies need it, and the SQL checker doesn't allow it in generated SQL.
- Citation counts of visible papers still include citations from hidden ones.

## 7. Accounts

Everything is in `db/migrations/20261229000500_accounts.sql`. Visitors need no account.

| | Visitor | Editor | Admin |
|---|:-:|:-:|:-:|
| Ask, search, browse | yes | yes | yes |
| Add and edit papers | | yes | yes |
| Undo an edit | | their own | anyone's |
| Activity log | | their own | everyone's |
| Remove, restore, hide, merge | | | yes |
| See hidden papers, manage accounts | | | yes |

- **The database decides, not the website.** The API sends the session token with each transaction.
  `require_account()` looks it up before every change, and the row-level security policies use the
  same lookup. Without a valid token the Manage page's own login can't change anything, so a bug in
  the website can't give an editor an admin's rights.
- **Passwords** are stored as bcrypt hashes with a random salt (`pgcrypto`). Session tokens are 256
  random bits, and only their SHA-256 hash is stored. Neither is ever written to the audit log.
- **Guessing:** 10 wrong passwords lock an account for 5 minutes. A wrong name and a wrong password
  give the same answer.
- A new password, a new role or switching an account off ends its sessions at once.
- Accounts can't be deleted, only switched off, so the history stays complete. There is always at
  least one active admin.
- Edits made before accounts existed have no owner, so only admins see them.
- **Locked out?** `uv run --project pipeline python db/reset_password.py admin` (`--neon` for the
  live site) sets a new password, for somebody who has the `.env` file.

## 8. Validation in three layers

The form checks while the person types, the API checks every request, and PostgreSQL checks what is
stored, whatever writes it (migration `20261229000600_validation.sql`):

| Rule | Form (`web/lib/validate.ts`) | API (`api/app/models/fields.py`) | PostgreSQL |
|------|------|-----|------------|
| ORCID check digit (ISO 7064 MOD 11-2) | yes | yes | `CHECK (valid_orcid(orcid))` |
| Year from 1900 to next year | yes | yes | `CHECK`: not later than next year |
| Same title and year: ask first | question | `409 paper_exists` | `add_paper()`, error `SQ009` |
| arXiv ID and DOI | format | format | unique |
| No invisible control characters | | yes | |

A duplicate title is a question and not a `UNIQUE` constraint, because the corpus has one real pair
of papers with the same title and year. `add_paper()` takes an advisory lock on the title first, so
two people adding the same paper at once can't both get past the check.
