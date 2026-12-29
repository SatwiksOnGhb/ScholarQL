import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { LoadingState } from "@/components/query-state";

import { PaperBrowser } from "./paper-browser";
import { TrendsChart } from "./trends-chart";

export const metadata: Metadata = { title: "Papers" };

export default function PapersPage() {
  return (
    <>
      <PageHeader
        title="Papers"
        description="Browse the collection by influence or date, and see which topics grew from 2018 to 2024."
      />
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <Suspense fallback={<LoadingState />}>
          <PaperBrowser />
        </Suspense>
        <TrendsChart />
      </div>
    </>
  );
}
