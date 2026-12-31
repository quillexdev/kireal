import type { MetadataRoute } from "next";
import { GROUND } from "@/lib/theme";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kireal",
    short_name: "Kireal",
    description: "See what a token can actually be sold for.",
    start_url: "/",
    display: "minimal-ui",
    background_color: GROUND.light,
    theme_color: GROUND.light,
    icons: [
      { src: "/icons/192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
