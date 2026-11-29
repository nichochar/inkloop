/** R2 object keys. One private bucket; everything for an item lives under `items/<itemId>/`. */

const pad3 = (n: number): string => String(n).padStart(3, "0");

export const keys = {
  itemPrefix: (itemId: string) => `items/${itemId}/`,
  source: (itemId: string, ext: "md" | "html" | "txt" | "pdf") => `items/${itemId}/source.${ext}`,
  pdf: (itemId: string) => `items/${itemId}/doc.pdf`,
  layout: (itemId: string) => `items/${itemId}/layout.json`,
  /** Grayscale PNG of a typeset page at device resolution. `page` is 1-based. */
  pagePng: (itemId: string, page: number) => `items/${itemId}/pages/p${pad3(page)}.png`,
  mark: (itemId: string, sha256: string) => `items/${itemId}/ink/${sha256}.mark`,

  reviewPrefix: (itemId: string, reviewId: string) => `items/${itemId}/reviews/${reviewId}/`,
  regions: (itemId: string, reviewId: string) => `items/${itemId}/reviews/${reviewId}/regions.json`,
  /** Downscaled page with ink in colour and numbered clusters, for the structure pass. */
  overview: (itemId: string, reviewId: string, page: number) =>
    `items/${itemId}/reviews/${reviewId}/overview/p${pad3(page)}.png`,
  crop: (itemId: string, reviewId: string, name: string) => `items/${itemId}/reviews/${reviewId}/crops/${name}`,
  annotatedPdf: (itemId: string, reviewId: string) => `items/${itemId}/reviews/${reviewId}/annotated.pdf`,
  review: (itemId: string, reviewId: string) => `items/${itemId}/reviews/${reviewId}/review.json`,
  summary: (itemId: string, reviewId: string) => `items/${itemId}/reviews/${reviewId}/summary.md`,
  notes: (itemId: string, reviewId: string) => `items/${itemId}/reviews/${reviewId}/notes.md`,
} as const;
