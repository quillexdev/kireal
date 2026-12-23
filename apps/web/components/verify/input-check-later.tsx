import { later } from "@/components/ui/later";

/** Reading the inputs again only makes sense after an answer, so its code comes after the answer too. */
export const InputCheck = later(
  () => import("./input-check").then((module) => module.InputCheck),
  <div className="min-h-64" />,
);
