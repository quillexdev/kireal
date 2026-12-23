import { PICTURE, siteImage } from "@/components/share/picture";

export const alt = "Kireal. See what a token can actually be sold for.";
export const size = PICTURE.size;
export const contentType = PICTURE.contentType;

export default function Image() {
  return siteImage(86_400);
}
