"use client";

import { useRouter } from "next/navigation";

import { askUrl, QuestionComposer } from "@/components/question-composer";

export function HomeComposer() {
  const router = useRouter();
  return <QuestionComposer onAsk={(q) => router.push(askUrl(q))} />;
}
