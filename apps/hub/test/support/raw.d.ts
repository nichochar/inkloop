/** Vite `?raw` imports (used to read wrangler.jsonc inside workerd). */
declare module "*?raw" {
  const text: string;
  export default text;
}
