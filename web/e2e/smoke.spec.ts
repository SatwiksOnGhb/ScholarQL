import { expect, type Page, test } from "@playwright/test";

// Smoke tests: every page renders and each main flow gets an answer from the API.
// PostgreSQL holds B's 353-paper pilot (db/init); MongoDB starts empty, so semantic search
// and the reviewer finder show their empty or "unavailable" states, which still proves the
// web -> API -> database wiring works.

const PAGES = [
  { path: "/ask", heading: "Ask" },
  { path: "/search", heading: "Search" },
  { path: "/papers", heading: "Papers" },
  { path: "/reviewers", heading: "Reviewer finder" },
  { path: "/admin", heading: "Analytics" },
  { path: "/manage", heading: "Manage" },
];

/** Fail the test on uncaught browser errors (a crashed React tree, a bad import). */
function failOnPageErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  return () => expect(errors, "uncaught errors in the browser").toEqual([]);
}

test("home page shows the API and both databases as healthy", async ({ page }) => {
  const check = failOnPageErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Ask the research/ })).toBeVisible();
  const status = page.getByRole("list", { name: "System status" }).getByRole("listitem");
  await expect(status).toHaveText(["API working", "PostgreSQL working", "MongoDB working"]);
  check();
});

for (const { path, heading } of PAGES) {
  test(`${path} renders`, async ({ page }) => {
    const check = failOnPageErrors(page);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    check();
  });
}

test("navigation links reach every section", async ({ page }) => {
  await page.goto("/");
  for (const { path, heading } of PAGES) {
    await page.getByRole("navigation").first().getByRole("link", { name: heading.split(" ")[0] }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
});

test("home: a question typed there is answered on the Ask page", async ({ page }) => {
  const check = failOnPageErrors(page);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Question" }).fill("Find arXiv paper 2305.14314");
  await page.getByRole("textbox", { name: "Question" }).press("Enter");
  await expect(page).toHaveURL(/\/ask\?q=/);
  await expect(page.getByRole("table", { name: "Results" })).toContainText("QLoRA");
  await expect(page.getByRole("list", { name: "How this answer was produced" })).toBeVisible();
  check();
});

test("on a phone the menu names the current page and fits the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const { path } of [{ path: "/" }, ...PAGES]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${path} scrolls sideways`).toBe(0);
  }
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Papers" }).click();
  await expect(page.getByRole("button", { name: "Papers", exact: true })).toBeVisible();
});

test("ask: a SQL question gets an answer and feedback is saved", async ({ page }) => {
  const check = failOnPageErrors(page);
  await page.goto("/ask");
  await page.getByRole("textbox", { name: "Question" }).fill("Find arXiv paper 2305.14314");
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/ask") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Ask", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.route).toBe("sql");
  await expect(page.getByLabel("Generated SQL", { exact: true })).toContainText("2305.14314");
  await expect(page.getByRole("table", { name: "Results" })).toContainText("QLoRA");

  // query_id is set when the answer was logged to MongoDB
  if (body.query_id) {
    const [saved] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/feedback")),
      page.getByRole("button", { name: "Yes" }).click(),
    ]);
    expect(saved.status()).toBe(200);
    await expect(page.getByRole("status")).toContainText("saved as correct");
  }
  check();
});

test("search: a query returns results, an empty state or a handled error", async ({ page }) => {
  const check = failOnPageErrors(page);
  await page.goto("/search");
  await page.getByRole("textbox", { name: "Search papers" }).fill("graph neural networks for molecules");
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/search"),
    page.getByRole("button", { name: "Search", exact: true }).click(),
  ]);
  await expect(page).toHaveURL(/[?&]q=graph/);
  expect([200, 503]).toContain(response.status());
  // Scoped to <main>: Next.js adds its own role="alert" route announcer outside it, and
  // first() because an empty-state and a list can't both be required at once
  const main = page.getByRole("main");
  await expect(
    main
      .getByRole("list", { name: "Search results" })
      .or(main.getByText("No papers matched."))
      .or(main.getByRole("alert"))
      .first(),
  ).toBeVisible();
  check();
});

test("reviewers: an abstract returns suggestions, an empty state or a handled error", async ({
  page,
}) => {
  const check = failOnPageErrors(page);
  await page.goto("/reviewers");
  await page.getByRole("button", { name: "Use an example" }).click();
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/reviewers") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Find reviewers" }).click(),
  ]);
  expect([200, 503]).toContain(response.status());
  const results = page.getByRole("region", { name: "Suggested reviewers" });
  await expect(
    results
      .getByRole("listitem")
      .first()
      .or(results.getByText("No suitable reviewers found."))
      .or(results.getByRole("alert")),
  ).toBeVisible();
  check();
});

test("papers: the library lists pilot papers and opens a paper page", async ({ page }) => {
  const check = failOnPageErrors(page);
  await page.goto("/papers");
  const first = page.getByRole("list", { name: "Papers" }).getByRole("link").first();
  const title = await first.innerText();
  await first.click();
  await expect(page).toHaveURL(/\/papers\/W\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Citation explorer" })).toBeVisible();
  check();
});

test("analytics: stats load (dashboard or empty state)", async ({ page }) => {
  const check = failOnPageErrors(page);
  const statsResponse = page.waitForResponse((r) => r.url().includes("/admin/stats"));
  await page.goto("/admin");
  expect((await statsResponse).status()).toBe(200);
  await expect(
    page.getByText("Accuracy by route").or(page.getByText("No questions logged in this window yet.")),
  ).toBeVisible();
  check();
});

test("manage: add, edit, remove, restore a paper", async ({ page }) => {
  const check = failOnPageErrors(page);
  const title = `E2E paper ${Date.now()}`;
  await page.goto("/manage");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password").fill("wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Wrong username or password");
  await page.getByLabel("Password").fill(process.env.E2E_ADMIN_PASSWORD ?? "scholarql-admin");
  await page.getByRole("button", { name: "Sign in" }).click();

  // An existing name typed as a new author: the page asks who it is
  await page.getByLabel("Title").fill(title);
  await page.getByLabel(/^Authors/).fill("Tim Dettmers");
  await page.getByRole("button", { name: "as a new author" }).click();
  await page.getByRole("button", { name: "Add paper" }).click();
  await expect(page.getByText("Which Tim Dettmers is this?")).toBeVisible();
  await page.getByRole("button", { name: "This one" }).first().click();
  await page.getByRole("button", { name: "Add paper" }).click();
  await expect(page.getByRole("status")).toContainText(`Added ${title}`);

  await page.getByRole("button", { name: "Edit papers" }).click();
  await page.getByLabel("Find a paper").fill(title);
  const list = page.getByRole("list", { name: "Papers to manage" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await list.getByRole("button", { name: "Edit" }).click();
  const form = page.getByRole("main");
  await form.getByLabel("Year").fill("2019");
  // Authors, topics and citations are edited in the same save
  await form.getByLabel(/^Authors/).fill("Edith Q. Editor");
  await form.getByRole("button", { name: "as a new author" }).click();
  await form.getByRole("button", { name: "Move Edith Q. Editor up" }).click();
  await form.getByLabel("Topics", { exact: true }).fill("cs.LG");
  await form.getByRole("list", { name: "Matches for Topics" }).getByRole("button").first().click();
  await form.getByLabel("Papers it cites").fill("QLoRA");
  await form
    .getByRole("list", { name: "Matches for Papers it cites" })
    .getByRole("button")
    .first()
    .click();
  await expect(page.getByText("4 changes, not saved yet.")).toBeVisible();
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status")).toContainText("Saved");
  await expect(list).toContainText("2019");
  await expect(list).toContainText("Edith Q. Editor, Tim Dettmers");

  const edited = page.getByRole("list", { name: "Edited papers" }).getByRole("listitem");
  const edit = edited.filter({ has: page.getByRole("link", { name: title }) });
  await expect(edit).toContainText("→ 2019");
  await edit.getByRole("button", { name: "Undo" }).click();
  await expect(edit).toHaveCount(0);
  await expect(list).not.toContainText("Edith Q. Editor");

  const history = page.getByRole("group", { name: "Show in history" });
  const confirm = page.getByRole("alertdialog");
  const remove = async () => {
    await list.getByRole("button", { name: "Remove", exact: true }).click();
    await confirm.getByRole("button", { name: "Yes, remove it" }).click();
    await expect(page.getByText("No papers match.")).toBeVisible();
  };

  // Hidden: gone from the public list, then back
  await list.getByRole("button", { name: "Hide", exact: true }).click();
  await confirm.getByRole("button", { name: "Yes, hide it" }).click();
  await expect(page.getByText("No papers match.")).toBeVisible();
  await history.getByRole("button", { name: "Hidden" }).click();
  const hidden = page.getByRole("list", { name: "Hidden papers" }).getByRole("listitem");
  await hidden.filter({ hasText: title }).getByRole("button", { name: "Show" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);

  await remove();
  await history.getByRole("button", { name: "Removed" }).click();
  const removed = page.getByRole("list", { name: "Removed papers" });
  await removed.getByRole("listitem").filter({ hasText: title }).getByRole("button").click();
  await expect(page.getByRole("status")).toContainText("Restored");
  await expect(list.getByRole("listitem")).toHaveCount(1);

  // Leave the database as it was
  await remove();

  // The database logged it, with the person's name
  await page.getByRole("button", { name: "Activity log" }).click();
  const latest = page.getByRole("list", { name: /^Activity/ }).getByRole("listitem").first();
  await expect(latest).toContainText(title);
  await expect(latest).toContainText("Admin");
  check();
});

test("manage: an editor account sees less than an admin", async ({ page }) => {
  const check = failOnPageErrors(page);
  const username = `e2e-${Date.now()}`;
  const signIn = async (name: string, password: string) => {
    await page.getByLabel("Username").fill(name);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
  };
  const signOut = async () => {
    await page.getByRole("button", { name: /^Account:/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
  };
  await page.goto("/manage");
  await signIn("admin", process.env.E2E_ADMIN_PASSWORD ?? "scholarql-admin");
  await page.getByRole("button", { name: "Accounts" }).click();
  await page.getByRole("button", { name: "New account" }).click();
  await page.getByLabel("Name", { exact: true }).fill("E2E Editor");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel(/^First password/).fill("editor password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("status")).toContainText("Account created");
  await signOut();

  await signIn(username, "editor password");
  await expect(page.getByRole("button", { name: "Account: E2E Editor, Editor" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Accounts" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Duplicate authors" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit papers" }).click();
  const list = page.getByRole("list", { name: "Papers to manage" });
  await expect(list.getByRole("button", { name: "Edit" }).first()).toBeVisible();
  await expect(list.getByRole("button", { name: "Remove" })).toHaveCount(0);
  await expect(page.getByText("Nothing has been edited.")).toBeVisible();
  await signOut();

  // Switched off, so the test leaves no account anyone could use
  await signIn("admin", process.env.E2E_ADMIN_PASSWORD ?? "scholarql-admin");
  await page.getByRole("button", { name: "Accounts" }).click();
  const row = page.getByRole("list", { name: "Accounts" }).getByRole("listitem");
  await row.filter({ hasText: username }).getByRole("button", { name: "Switch off" }).click();
  await page.getByRole("button", { name: "Yes, switch it off" }).click();
  await expect(row.filter({ hasText: username })).toContainText("Switched off");
  await signOut();
  await signIn(username, "editor password");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Wrong username");
  check();
});

test("manage: a mistake is explained next to its field, and a copy is asked about", async ({
  page,
}) => {
  const check = failOnPageErrors(page);
  await page.goto("/manage");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password").fill(process.env.E2E_ADMIN_PASSWORD ?? "scholarql-admin");
  await page.getByRole("button", { name: "Sign in" }).click();
  const main = page.getByRole("main");
  const add = main.getByRole("button", { name: "Add paper" });

  await main.getByLabel("Title").fill("qlora: efficient finetuning of quantized llms");
  await main.getByLabel("Year").fill("2099");
  await main.getByLabel("arXiv ID").fill("hello");
  await main.getByLabel(/^Authors/).fill("Tim Dettmers");
  await main.getByRole("list", { name: "Matches for Authors" }).getByRole("button").first().click();
  await expect(main.getByLabel("Year")).toHaveAccessibleDescription(/must be between 1900 and/);
  await expect(main.getByLabel("arXiv ID")).toHaveAccessibleDescription(/looks like 2305\.14314/);
  await expect(add).toBeDisabled();

  // Putting the values right clears the messages at once
  await main.getByLabel("Year").fill("2023");
  await main.getByLabel("arXiv ID").fill("");
  await expect(main.getByRole("alert")).toHaveCount(0);
  await add.click();
  await expect(main.getByText("Is this paper already here?")).toBeVisible();
  await main.getByRole("button", { name: "Don't add it" }).click();
  await expect(main.getByText("Is this paper already here?")).toHaveCount(0);
  check();
});
