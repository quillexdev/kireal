import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { DocPage, docMetadata } from "@/components/docs/doc-page";
import { DOCS } from "@/content/docs";

const find = (slug: string) => DOCS.find((doc) => doc.slug === slug);

export async function generateMetadata({ params }: PageProps<"/docs/[slug]">): Promise<Metadata> {
  const doc = find((await params).slug);
  return doc ? docMetadata(doc.slug) : {};
}

export default async function Page({ params }: PageProps<"/docs/[slug]">) {
  const doc = find((await params).slug);
  if (!doc) notFound();
  if (doc.slug === "overview") redirect("/docs");
  return <DocPage slug={doc.slug} />;
}
