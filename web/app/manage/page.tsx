import type { Metadata } from "next";

import { ManageApp } from "./manage-app";

export const metadata: Metadata = { title: "Manage" };

export default function ManagePage() {
  return <ManageApp />;
}
