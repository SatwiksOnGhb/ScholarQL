import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { LoadingState } from "@/components/query-state";

import { PaperView } from "./paper-view";

export const metadata: Metadata = { title: "Paper" };

export default function PaperPage({ params }: PageProps<"/papers/[id]">) {
  return (
    <>
      <Link
        href="/papers"
        className="mb-6 inline-flex items-center gap-2 text-muted-foreground underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        All papers
      </Link>
      {/* params is only known at request time, so read it inside a Suspense boundary */}
      <Suspense fallback={<LoadingState />}>
        {params.then(({ id }) => (
          <PaperView id={decodeURIComponent(id)} />
        ))}
      </Suspense>
    </>
  );
}
