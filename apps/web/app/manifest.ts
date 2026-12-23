import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kireal",
    short_name: "Kireal",
    description: "See what a token can actually be sold for.",
    start_url: "/",
    display: "minimal-ui",
    background_color: "#f1f3f6",
    theme_color: "#f1f3f6",
    icons: [
      { src: "/icons/192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
