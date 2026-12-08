/**
 * Express ships no types of its own and the repo does not carry `@types/express`. The core
 * uses it for one thing: hosting the MCP SDK's OAuth router, which is an Express handler.
 */
declare module "express" {
  import type { IncomingMessage, ServerResponse } from "node:http";

  interface Response extends ServerResponse {
    req: IncomingMessage & { originalUrl: string };
    status(code: number): Response;
    set(headers: Record<string, string>): Response;
    send(body: string): Response;
  }

  interface Express {
    (req: IncomingMessage, res: ServerResponse): void;
    use(handler: unknown): Express;
  }

  function express(): Express;
  export default express;
  export type { Express, Response };
}
