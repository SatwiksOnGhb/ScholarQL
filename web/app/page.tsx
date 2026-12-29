import Link from "next/link";

import { MANAGE, NAV_ITEMS } from "@/components/nav";
import { ExampleQuestions } from "@/components/question-composer";

import { ApiStatus } from "./api-status";
import { HomeComposer } from "./home-composer";
import { WorkedExample } from "./worked-example";

export default function Home() {
  return (
    <div className="space-y-16">
      <section className="mx-auto max-w-3xl space-y-6 pt-6 sm:pt-12">
        <div className="space-y-3">
          <h1 className="font-serif text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
            Ask the research. See the evidence.
          </h1>
          <p className="text-lg text-muted-foreground">
            ScholarQL answers plain-English questions about 49,000 AI and machine-learning papers
            from 2018 to 2024, and shows the SQL behind the answer.
          </p>
        </div>
        <HomeComposer />
        <ExampleQuestions count={3} />
      </section>

      <WorkedExample />

      <section aria-labelledby="more-heading">
        <h2 id="more-heading" className="mb-4 text-xl font-semibold">
          Other ways in
        </h2>
        <ul className="grid border-t sm:grid-cols-2 sm:gap-x-10">
          {NAV_ITEMS.filter((i) => i.href !== "/ask").map((item) => (
            <li key={item.href} className="border-b">
              <Link href={item.href} className="group block py-4">
                <span className="font-medium group-hover:underline group-hover:underline-offset-4">
                  {item.label}
                </span>
                <span className="block text-muted-foreground">{item.description}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-4 border-t pt-6">
        <ApiStatus />
        <Link
          href={MANAGE.href}
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          Project team: manage papers
        </Link>
      </footer>
    </div>
  );
}
