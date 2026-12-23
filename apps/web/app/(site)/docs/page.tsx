import { DocPage, docMetadata } from "@/components/docs/doc-page";

export const metadata = docMetadata("overview");

export default function Page() {
  return <DocPage slug="overview" />;
}
