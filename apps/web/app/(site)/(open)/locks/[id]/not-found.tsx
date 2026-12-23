import type { Metadata } from "next";
import { NotFoundText } from "@/components/site/not-found";

export const metadata: Metadata = { title: "Lock not found" };

export default function NotFound() {
  return <NotFoundText />;
}
