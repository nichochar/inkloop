/**
 * Shared by the renderer and scripts/tts.mjs (plain TypeScript, no JSX).
 * A caption's audio is found by a hash of its on-screen text, so scenes need
 * no ids: any caption whose text has an entry in narration.durations.json is
 * spoken, and its on-screen time follows the audio.
 */

/** Stable 53-bit hash of a caption's text (cyrb53), as hex. */
export const captionKey = (text: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
};

/** What the voice should read for a caption: names and symbols spelled the way they are said. */
export const spoken = (text: string): string =>
  text
    .replace(/\binkloop\b/gi, "ink loop")
    .replace(/docs\/setup\.md/g, "the setup guide")
    .replace(/\b(\w+)\.md\b/g, "$1 dot M D")
    .replace(/\.pdf\.mark\b/g, " dot P D F dot mark")
    .replace(/(^|\s)\.mark\b/g, "$1dot mark")
    .replace(/\bPDFs\b/g, "P D Fs")
    .replace(/\bPDF\b/g, "P D F")
    .replace(/\bPRs\b/g, "P Rs")
    .replace(/\bPR\b/g, "P R")
    .replace(/\bURLs?\b/g, (m) => (m.endsWith("s") ? "U R Ls" : "U R L"))
    .replace(/\bCLI\b/g, "C L I")
    .replace(/\bAPI\b/g, "A P I")
    .replace(/\bHTTPS?\b/g, (m) => m.split("").join(" "))
    .replace(/\bids\b/g, "I Ds")
    .replace(/\bid\b/g, "I D")
    .replace(/\bD1\b/g, "D one")
    .replace(/\bR2\b/g, "R two")
    .replace(/\bTypst\b/g, "Tipst")
    .replace(/\b3:4\b/g, "three by four")
    .replace(/\$5\b/g, "five dollar")
    .replace(/\b5-dollar\b/g, "five dollar")
    .replace(/\b479\b/g, "four hundred and seventy-nine")
    .replace(/\b1920 by 2560\b/g, "nineteen twenty by twenty-five sixty")
    .replace(/(^|\s)['‘]([^'‘’]{3,60})['’](?=[\s.,:]|$)/g, "$1$2")
    .replace(/\bstdin\b/g, "standard in")
    .replace(/\bdedupe\b/g, "de-dupe")
    .replace(/\s+/g, " ")
    .trim();
