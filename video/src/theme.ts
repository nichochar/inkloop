/**
 * Design tokens for the inkloop explainer: e-ink and paper.
 *
 * Fonts match the real typeset pages: the typesetter bundles Literata (serif)
 * and JetBrains Mono, so the video uses the same two, plus Caveat for pen notes.
 */
import { loadFont as loadLiterata } from "@remotion/google-fonts/Literata";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { loadFont as loadCaveat } from "@remotion/google-fonts/Caveat";

const literata = loadLiterata("normal", {
  weights: ["400", "500", "600", "700"],
  subsets: ["latin", "latin-ext"],
});
loadLiterata("italic", { weights: ["400"], subsets: ["latin"] });
const mono = loadMono("normal", {
  weights: ["400", "500", "700"],
  subsets: ["latin"],
});
const caveat = loadCaveat("normal", {
  weights: ["500", "700"],
  subsets: ["latin"],
});

export const VIDEO = { width: 1920, height: 1080, fps: 30 } as const;

export const fonts = {
  /** Literata: same family as the typeset pages. Headings, body, captions. */
  serif: literata.fontFamily,
  /** JetBrains Mono: code, file names, commands, small technical labels. */
  mono: mono.fontFamily,
  /** Caveat: handwriting / pen notes only. */
  hand: caveat.fontFamily,
} as const;

export const colors = {
  /** Warm off-white background paper. */
  paper: "#F3EFE6",
  /** Slightly darker paper for panels and wells. */
  paperDeep: "#E9E3D6",
  /** Card surface (lighter than paper). */
  card: "#FBF9F4",
  /** Near-black ink for text and outlines. */
  ink: "#1D1C1A",
  /** Secondary text. */
  inkSoft: "#57534B",
  /** Tertiary text, disabled stages, hairlines that should read. */
  inkFaint: "#8E887C",
  /** Hairline rules and borders on paper. */
  rule: "#D3CBBB",
  /** The pen-blue accent: handwriting, flows, highlights. */
  pen: "#1F4FC1",
  penSoft: "rgba(31, 79, 193, 0.10)",
  penMid: "rgba(31, 79, 193, 0.35)",
  /** Sparing red for labels and warnings (as in the analyser overview). */
  red: "#C4122F",
  redSoft: "rgba(196, 18, 47, 0.09)",
  /** A muted green, only for "verified" ticks if ever needed. */
  green: "#2F7A4B",
  /** Tablet bezel and screen. */
  bezel: "#2D2D2F",
  bezelEdge: "#454548",
  screen: "#EFEDE6",
} as const;

/** Type scale in px (1080p, watched on a laptop: nothing below 26). */
export const type = {
  display: 150,
  h1: 76,
  h2: 54,
  h3: 42,
  body: 36,
  label: 30,
  small: 26,
  caption: 42,
  chapter: 26,
} as const;

/**
 * Frame layout. Content goes in the content box; captions own the band at
 * the bottom; the chapter label and the optional pipeline strip own the top.
 */
export const layout = {
  marginX: 96,
  chapterLabelTop: 44,
  /** Pipeline strip ("you are here") vertical band. */
  stripTop: 40,
  stripHeight: 64,
  /** Top of the content box without / with the pipeline strip. */
  contentTop: 120,
  contentTopWithStrip: 150,
  /** Bottom edge of the content box. Captions start below it. */
  contentBottom: 840,
  /** Caption band. */
  captionTop: 868,
  captionBottom: 1040,
  captionMaxWidth: 1560,
  /** Global progress bar at the very bottom. */
  progressHeight: 6,
} as const;

/** Content box in frame px, depending on whether the pipeline strip is shown. */
export const contentBox = (withStrip: boolean) => {
  const top = withStrip ? layout.contentTopWithStrip : layout.contentTop;
  return {
    left: layout.marginX,
    top,
    width: VIDEO.width - layout.marginX * 2,
    height: layout.contentBottom - top,
  };
};

export const radius = { card: 14, chip: 8, node: 12 } as const;

/** Standard pen stroke widths in screen px. */
export const stroke = { pen: 4.5, line: 2.5, hair: 1.5 } as const;
