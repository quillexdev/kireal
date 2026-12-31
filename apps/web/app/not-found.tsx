import type { Metadata } from "next";
import { Frame } from "@/components/site/frame";
import { NotFoundText } from "@/components/site/not-found";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <Frame isLost>
      <NotFoundText />
    </Frame>
  );
}
