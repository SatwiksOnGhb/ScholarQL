/**
 * Checks shown next to a field while the form is being filled in. Each returns what is wrong, in
 * words, or null. The API (api/app/models/fields.py) and PostgreSQL check again: these are here
 * to help the person, not to protect the data.
 */
export type Check = (value: string) => string | null;

export const FIRST_YEAR = 1900;
export const lastYear = () => new Date().getFullYear() + 1;

/** For optional fields: empty is fine. */
export const optional =
  (check: Check): Check =>
  (value) =>
    value.trim() ? check(value.trim()) : null;

export const checkTitle: Check = (v) =>
  v.trim().length < 3 ? "A title needs at least 3 characters" : null;

export const checkYear: Check = (v) => {
  const year = Number(v);
  return v.trim() && Number.isInteger(year) && year >= FIRST_YEAR && year <= lastYear()
    ? null
    : `The year must be between ${FIRST_YEAR} and ${lastYear()}`;
};

export const checkArxivId = optional((v) =>
  /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})$/.test(v)
    ? null
    : "An arXiv ID looks like 2305.14314",
);

/** People paste the whole link, so both forms are accepted. */
export const bareDoi = (v: string) => v.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
export const checkDoi = optional((v) =>
  /^10\.\d{4,9}\/\S+$/.test(bareDoi(v))
    ? null
    : "A DOI starts with 10. and has a slash, like 10.1000/xyz123",
);

/** The last character is a check digit over the other 15 (ISO 7064 MOD 11-2). */
export const checkOrcid = optional((v) => {
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(v)) return "An ORCID looks like 0000-0002-1825-0097";
  let total = 0;
  for (const digit of v.replaceAll("-", "").slice(0, -1)) total = (total + Number(digit)) * 2;
  const expected = (12 - (total % 11)) % 11;
  return v.endsWith(expected === 10 ? "X" : String(expected))
    ? null
    : "This ORCID has a typing mistake: its last digit doesn't fit the others";
});

export const checkUsername: Check = (v) =>
  /^[a-z0-9][a-z0-9._-]{1,29}$/i.test(v.trim())
    ? null
    : "Use 2 to 30 letters, numbers, dots, dashes or underscores";

export const checkFilled: Check = (v) => (v.trim() ? null : "This can't be blank");

export const MIN_PASSWORD = 10;
export const checkPassword: Check = (v) =>
  v.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters` : null;
