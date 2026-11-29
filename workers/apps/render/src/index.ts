/**
 * inkloop-render — a thin Worker in front of one Cloudflare Container running
 * the existing Python package (`inkloop serve --port 8080`).
 *
 * Reached only from inkloop-sync (service binding). No route, no workers.dev.
 * The Container holds NO secrets and has outbound internet disabled: it gets
 * bytes in (markdown, PDF, .mark) and returns bytes out (PDF, review tar).
 */
import { Container, getContainer } from "@cloudflare/containers";

export class RenderContainer extends Container {
  override defaultPort = 8080;
  /** Short idle timeout: containers bill while awake. */
  override sleepAfter = "90s";
  /** Hostile markdown / .mark bytes are parsed here; nothing may phone home. */
  override enableInternet = false;
}

interface RenderEnv {
  RENDER_CONTAINER: DurableObjectNamespace<RenderContainer>;
}

const ROUTES = new Set(["POST /typeset", "POST /render", "GET /healthz"]);

export default {
  async fetch(req: Request, env: RenderEnv): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (!ROUTES.has(`${req.method} ${pathname}`)) return new Response("not found", { status: 404 });
    // One named instance: with max_instances = 1 there is exactly one renderer.
    return getContainer(env.RENDER_CONTAINER, "render").fetch(req);
  },
} satisfies ExportedHandler<RenderEnv>;
