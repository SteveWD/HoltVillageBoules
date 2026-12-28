import { DurableObject } from "cloudflare:workers";
import type { LiveWsMessage, PublicSnapshot } from "../../shared/types";
import type { WorkerEnv } from "../env";

type CachedSnapshotRow = {
  tournament_id: string;
  revision: number;
  snapshot_json: string;
  updated_at: string;
};

export interface StoredHubSnapshot {
  tournamentId: string;
  revision: number;
  snapshotJson: string;
  updatedAt: string;
}

export interface PublishSnapshotResult {
  published: boolean;
  revision: number;
  connectedClients: number;
}

/**
 * Strongly consistent live snapshot cache & Hibernatable WebSocket broadcaster.
 * - Persists the latest snapshot in DO SQLite so eviction/hibernation never loses state.
 * - Uses WebSocket Hibernation (`acceptWebSocket` + `setWebSocketAutoResponse("ping", "pong")`)
 *   so idle spectators consume zero DO requests and zero GB-s on Cloudflare Free Tier.
 */
export class TournamentHub extends DurableObject<WorkerEnv> {
  private cached: StoredHubSnapshot | null = null;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );

    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS hub_snapshot (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          tournament_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          snapshot_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      this.hydrateFromStorage();
    });
  }

  private hydrateFromStorage(): StoredHubSnapshot | null {
    const rows = this.ctx.storage.sql
      .exec<CachedSnapshotRow>(
        `SELECT tournament_id, revision, snapshot_json, updated_at
         FROM hub_snapshot
         WHERE id = 1
         LIMIT 1`,
      )
      .toArray();
    if (rows.length === 0) {
      this.cached = null;
      return null;
    }
    const row = rows[0];
    this.cached = {
      tournamentId: row.tournament_id,
      revision: row.revision,
      snapshotJson: row.snapshot_json,
      updatedAt: row.updated_at,
    };
    return this.cached;
  }

  private getOrHydrateCached(): StoredHubSnapshot | null {
    if (this.cached) {
      return this.cached;
    }
    return this.hydrateFromStorage();
  }

  async ping(): Promise<{
    ok: true;
    revision: number | null;
    connectedClients: number;
  }> {
    const current = this.getOrHydrateCached();
    return {
      ok: true,
      revision: current?.revision ?? null,
      connectedClients: this.ctx.getWebSockets().length,
    };
  }

  async getSnapshot(): Promise<StoredHubSnapshot | null> {
    return this.getOrHydrateCached();
  }

  async publishSnapshot(
    snapshot: PublicSnapshot,
    options?: { force?: boolean },
  ): Promise<PublishSnapshotResult> {
    const current = this.getOrHydrateCached();
    const sockets = this.ctx.getWebSockets();

    if (
      !options?.force &&
      current &&
      current.tournamentId === snapshot.tournament.id &&
      snapshot.revision < current.revision
    ) {
      return {
        published: false,
        revision: current.revision,
        connectedClients: sockets.length,
      };
    }

    const snapshotJson = JSON.stringify(snapshot);
    const updatedAt = snapshot.updatedAt;

    // Persist to SQLite BEFORE updating in-memory cache or broadcasting
    this.ctx.storage.sql.exec(
      `INSERT INTO hub_snapshot (id, tournament_id, revision, snapshot_json, updated_at)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         tournament_id = excluded.tournament_id,
         revision = excluded.revision,
         snapshot_json = excluded.snapshot_json,
         updated_at = excluded.updated_at`,
      snapshot.tournament.id,
      snapshot.revision,
      snapshotJson,
      updatedAt,
    );

    this.cached = {
      tournamentId: snapshot.tournament.id,
      revision: snapshot.revision,
      snapshotJson,
      updatedAt,
    };

    const frame = JSON.stringify({
      type: "snapshot",
      revision: snapshot.revision,
      data: snapshot,
    } satisfies LiveWsMessage);

    let activeCount = 0;
    for (const ws of sockets) {
      try {
        ws.send(frame);
        activeCount += 1;
      } catch {
        try {
          ws.close(1011, "Broadcast send failed");
        } catch {
          // Ignore already-closed socket
        }
      }
    }

    return {
      published: true,
      revision: snapshot.revision,
      connectedClients: activeCount,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      return new Response("Expected Upgrade: websocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);

    const current = this.getOrHydrateCached();
    if (current) {
      try {
        server.send(
          `{"type":"snapshot","revision":${current.revision},"data":${current.snapshotJson}}`,
        );
      } catch {
        // Ignore send errors on freshly opened socket
      }
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void {
    // Plain text "ping" -> "pong" is handled automatically by setWebSocketAutoResponse
    // without waking this Durable Object. Public viewers are read-only subscribers.
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already-closed socket
    }
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Ignore already-closed socket
    }
  }
}
