import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { LoadingState } from "@/components/query-state";

import { AskWorkbench } from "./ask-workbench";

export const metadata: Metadata = { title: "Ask" };

export default function AskPage() {
  return (
    <>
      <PageHeader
        title="Ask"
        description="Ask about 49,000 AI and machine-learning papers in plain English, and inspect how each answer was produced."
      />
      {/* The question is in the URL, which is only known at request time */}
      <Suspense fallback={<LoadingState rows={1} />}>
        <AskWorkbench />
      </Suspense>
    </>
  );
}
