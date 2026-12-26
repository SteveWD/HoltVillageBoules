import { DurableObject } from "cloudflare:workers";
import type { WorkerEnv } from "../env";

/**
 * Strongly consistent live snapshot cache & Hibernatable WebSocket broadcaster.
 * Full snapshot/WebSocket broadcasting is implemented in Phase 4.
 */
export class TournamentHub extends DurableObject<WorkerEnv> {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  async ping(): Promise<{ ok: true }> {
    return { ok: true };
  }
}
