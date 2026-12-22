import type { Metadata } from "next";
import { getOfficeSnapshot } from "@/lib/office-data";
import { OfficeView } from "@/components/office/OfficeView";

export const metadata: Metadata = { title: "Escritório virtual" };
export const dynamic = "force-dynamic";

export default async function OfficePage() {
  const snapshot = await getOfficeSnapshot();
  return <OfficeView initial={snapshot} />;
}
